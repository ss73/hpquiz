"""Build the app's static content from the downloaded PDFs.

Input:  tools/manifest.json + tools/.cache/<test>/*.pdf   (run download.py first)
Output: public/content/index.json, public/content/words.json,
        public/content/<test>/p<pass>-<page>.webp

For every pass we render each booklet page to WebP (rotating landscape pages
upright), locate every question on its page (so the app can crop single
questions), group reading/diagram questions with the pages they refer to, and
attach the answer key. Normering tables are parsed so the app can convert raw
scores to the 0.0–2.0 scale.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import shutil

import pymupdf

sys.path.insert(0, str(Path(__file__).resolve().parent))
import textify  # noqa: E402
from PIL import Image

ROOT = Path(__file__).resolve().parent
CACHE = ROOT / ".cache"
OUT = ROOT.parent / "public" / "content"

TARGET_WIDTH = 1100  # px for the page's short side
# DTK pages are all grayscale line art/scans: 16 gray levels stored losslessly is ~35% smaller
# than lossy WebP and sharper (benchmarked on all pages: SSIM 0.9998 vs 0.9987).
GRAY_LEVELS = 16

SECTIONS = {
    "verbal": [("ORD", 1, 10), ("LÄS", 11, 20), ("MEK", 21, 30), ("ELF", 31, 40)],
    "kvant": [("XYZ", 1, 12), ("KVA", 13, 22), ("NOG", 23, 28), ("DTK", 29, 40)],
}
# Sections where the questions refer to a shared text / figure.
CONTEXT_SECTIONS = {"LÄS", "DTK", "ELF"}
LABEL_RE = re.compile(r"^(\d{1,2})\.$")
SPAN_LABEL_RE = re.compile(r"^\s*(\d{1,2})\.\s+\S")
HEADER_WORDS = {"ORD", "LÄS", "MEK", "ELF", "XYZ", "KVA", "NOG", "DTK"}
FOOTER_RE = re.compile(r"^[–-]\s*\d+\s*[–-]$")


def section_of(kind: str, q: int) -> str:
    for name, a, b in SECTIONS[kind]:
        if a <= q <= b:
            return name
    raise ValueError(f"question {q} outside {kind} ranges")


# --------------------------------------------------------------------------- #
# Page analysis
# --------------------------------------------------------------------------- #

def page_rotation(page: pymupdf.Page) -> int:
    """Return clockwise degrees to rotate the rendered page so text is upright."""
    counts = {0: 0, 90: 0, 270: 0}
    for b in page.get_text("dict")["blocks"]:
        for line in b.get("lines", []):
            n = sum(len(s["text"].strip()) for s in line["spans"])
            dx, dy = line["dir"]
            if abs(dx) > 0.9:
                counts[0] += n
            elif dy < -0.9:  # text runs bottom->top: page content rotated CCW
                counts[90] += n
            elif dy > 0.9:
                counts[270] += n
    best = max(counts, key=counts.get)
    return best if counts[best] > 1.5 * counts[0] else 0


def find_labels(page: pymupdf.Page, valid: set[int]) -> list[dict]:
    labels = []
    for b in page.get_text("dict")["blocks"]:
        for line in b.get("lines", []):
            for s in line["spans"]:
                # the label is either its own span ("12.") or starts a bold span ("12. Vilka …")
                m = LABEL_RE.match(s["text"].strip()) or SPAN_LABEL_RE.match(s["text"])
                if m and "Bold" in s["font"] and int(m.group(1)) in valid:
                    x0, y0, x1, y1 = s["bbox"]
                    x1 = min(x1, x0 + 16)
                    labels.append(dict(q=int(m.group(1)), x=x0, y=y0, bbox=(x0, y0, x1, y1)))
    # keep first occurrence of every number
    seen, out = set(), []
    for lab in sorted(labels, key=lambda l: (l["y"], l["x"])):
        if lab["q"] not in seen:
            seen.add(lab["q"])
            out.append(lab)
    return out


Box = tuple[float, float, float, float]


def to_upright(b: Box, rotation: int, W: float, H: float) -> Box:
    """Map a PDF-space box into the coordinate space of the upright (rotated) image."""
    x0, y0, x1, y1 = b
    if rotation == 90:  # image rotated clockwise: (x, y) -> (H - y, x)
        return (H - y1, x0, H - y0, x1)
    if rotation == 270:  # (x, y) -> (y, W - x)
        return (y0, W - x1, y1, W - x0)
    return b


def content_boxes(page: pymupdf.Page) -> list[Box]:
    W, H = page.rect.width, page.rect.height
    boxes = []
    for b in page.get_text("dict")["blocks"]:
        if b["type"] == 0:
            for line in b["lines"]:
                txt = "".join(s["text"] for s in line["spans"]).strip()
                if txt and not FOOTER_RE.match(txt) and txt not in HEADER_WORDS:
                    boxes.append(tuple(line["bbox"]))
        else:
            boxes.append(tuple(b["bbox"]))
    for d in page.get_drawings():
        r = d["rect"]
        # skip frame lines and long column dividers
        if r.width < W * 0.9 and r.height < H * 0.3 and not (r.width < 2 and r.height > H * 0.15):
            boxes.append((r.x0, r.y0, r.x1, r.y1))
    return boxes


def question_crops(page: pymupdf.Page, labels: list[dict], rotation: int) -> dict[int, list[float]]:
    """Crop rectangle (normalised 0..1, in upright image space) for every labelled question."""
    pw, ph = page.rect.width, page.rect.height
    W, H = (ph, pw) if rotation else (pw, ph)
    labels = [
        dict(lab, bbox=(bb := to_upright(lab["bbox"], rotation, pw, ph)), x=bb[0], y=bb[1])
        for lab in labels
    ]
    boxes = [to_upright(b, rotation, pw, ph) for b in content_boxes(page)]
    # cluster labels into columns by x
    cols: list[list[dict]] = []
    for lab in sorted(labels, key=lambda l: l["x"]):
        if cols and abs(cols[-1][0]["x"] - lab["x"]) < 40:
            cols[-1].append(lab)
        else:
            cols.append([lab])
    crops = {}
    for ci, col in enumerate(cols):
        left = min(l["x"] for l in col) - 8
        right = (min(l["x"] for l in cols[ci + 1]) - 8) if ci + 1 < len(cols) else W - 20
        col.sort(key=lambda l: l["y"])
        for i, lab in enumerate(col):
            top = lab["y"] - 8
            limit = col[i + 1]["y"] - 4 if i + 1 < len(col) else H - 40
            inside = [
                b for b in boxes
                if b[0] >= left - 4 and b[0] < right and b[1] >= lab["y"] - 2 and b[1] < limit
            ]
            bottom = max([b[3] for b in inside] + [lab["bbox"][3]]) + 8
            r = max([b[2] for b in inside] + [lab["bbox"][2]]) + 10
            bottom, r = min(bottom, limit + 4, H), min(r, right + 8, W)
            crops[lab["q"]] = [round(left / W, 4), round(top / H, 4), round(r / W, 4), round(bottom / H, 4)]
    return crops


def render_page(page: pymupdf.Page, rotation: int, dest: Path, cache: Path) -> tuple[int, int]:
    """Render a booklet page to dest. Lossless WebP encoding is slow, so renders are kept
    in tools/.cache (keyed by the render settings) and copied on later builds."""
    cached = cache / f"{dest.stem}-w{TARGET_WIDTH}-g{GRAY_LEVELS}{dest.suffix}"
    dest.parent.mkdir(parents=True, exist_ok=True)
    if cached.exists():
        shutil.copyfile(cached, dest)
        with Image.open(dest) as im:
            return im.size
    short = min(page.rect.width, page.rect.height)
    zoom = TARGET_WIDTH / short
    pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), colorspace=pymupdf.csGRAY, alpha=False)
    img = Image.frombytes("L", (pix.w, pix.h), pix.samples)
    if rotation:
        img = img.rotate(-rotation, expand=True, fillcolor=255)
    img = img.quantize(GRAY_LEVELS, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).convert("L")
    dest.parent.mkdir(parents=True, exist_ok=True)
    img.save(dest, "WEBP", lossless=True, quality=100, method=6)
    cache.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(dest, cached)
    return img.size


# --------------------------------------------------------------------------- #
# ORD text extraction (for the word game)
# --------------------------------------------------------------------------- #

def ord_item(page: pymupdf.Page, crop: list[float], q: int) -> dict | None:
    W, H = page.rect.width, page.rect.height
    rect = pymupdf.Rect(crop[0] * W, crop[1] * H, crop[2] * W, crop[3] * H)
    lines = [l.strip() for l in page.get_text("text", clip=rect).splitlines()]
    lines = [l for l in lines if l]
    if lines and LABEL_RE.match(lines[0]):
        lines = lines[1:]
    elif lines:
        lines[0] = re.sub(rf"^{q}\.\s*", "", lines[0])
    try:
        ia = lines.index("A")
    except ValueError:
        return None
    word = " ".join(lines[:ia]).strip()
    opts, cur = {}, None
    for l in lines[ia:]:
        if l in "ABCDE" and len(l) == 1:
            cur = l
            opts[cur] = ""
        elif cur:
            opts[cur] = (opts[cur] + " " + l).strip()
    if not word or sorted(opts) != list("ABCDE") or not all(opts.values()):
        return None
    return dict(word=word, options=[opts[k] for k in "ABCDE"])


# --------------------------------------------------------------------------- #
# Facit + normering
# --------------------------------------------------------------------------- #

def parse_facit(path: Path, pass_numbers: list[int]) -> dict[int, dict[int, str]]:
    page = pymupdf.open(path)[0]
    text = page.get_text()
    header = [int(n) for n in re.findall(r"Provpass\s+(\d)\s*\(=", text)]
    if sorted(header) != sorted(pass_numbers):
        raise ValueError(f"{path}: facit passes {header} != manifest {pass_numbers}")
    words = page.get_text("words")
    letters = [w for w in words if re.fullmatch("[A-E]", w[4])]
    nums = [w for w in words if re.fullmatch(r"\d{1,2}", w[4]) and w[1] > 110]
    col_x = sorted({round(w[0]) for w in letters})
    # merge near-equal x positions
    cols: list[float] = []
    for x in col_x:
        if not cols or x - cols[-1] > 20:
            cols.append(x)
    if len(cols) != len(header):
        raise ValueError(f"{path}: found {len(cols)} answer columns")
    out: dict[int, dict[int, str]] = {n: {} for n in header}
    for w in letters:
        ci = min(range(len(cols)), key=lambda i: abs(cols[i] - w[0]))
        # the question number is the closest number token to the left on the same row
        cands = [n for n in nums if abs(n[1] - w[1]) < 3 and n[0] < w[0] and w[0] - n[0] < 60]
        if not cands:
            continue
        qn = int(max(cands, key=lambda n: n[0])[4])
        out[header[ci]][qn] = w[4]
    for n, ans in out.items():
        if sorted(ans) != list(range(1, 41)):
            raise ValueError(f"{path}: pass {n} has {len(ans)} answers")
    return out


def parse_norm_part(path: Path) -> dict:
    text = pymupdf.open(path)[0].get_text()
    rows = re.findall(r"(\d+)\s*-\s*(\d+)\s*\n\s*(\d\.\d)\s*\n\s*[\d ]+\n\s*[\d.]+\s*\n\s*([\d.]+)", text)
    table = [[int(a), int(b), float(s), float(c)] for a, b, s, c in rows]
    if not table or table[0][0] != 0 or table[-1][2] != 2.0:
        raise ValueError(f"{path}: could not parse normering ({len(table)} rows)")
    return dict(table=table, **_mean_sd(text))


def parse_norm_total(path: Path) -> dict:
    text = pymupdf.open(path)[0].get_text()
    rows = re.findall(r"(?m)^\s*([0-2]\.\d\d)\s*\n\s*[\d ]+\n\s*[\d.]+\s*\n\s*([\d.]+)", text)
    table = [[float(s), float(c)] for s, c in rows]
    if len(table) < 30:
        raise ValueError(f"{path}: could not parse total normering ({len(table)} rows)")
    return dict(table=table, **_mean_sd(text))


def _mean_sd(text: str) -> dict:
    m = re.search(r"Medelvärde\s*=\s*([\d.,]+)", text)
    s = re.search(r"Standardavvikelse\s*=\s*([\d.,]+)", text)
    return dict(
        mean=float(m.group(1).replace(",", ".")) if m else None,
        sd=float(s.group(1).replace(",", ".")) if s else None,
    )


# --------------------------------------------------------------------------- #
# Main
# --------------------------------------------------------------------------- #

N_OPTIONS = {"ORD": 5, "NOG": 5}


# Option letters that are printed but missing from the PDF's text layer:
# (test, pass, page) -> [(letter, x, baseline)] in upright page coordinates.
MISSING_LETTERS = {
    ("2022-05-07", 4, 16): [("C", 222.5, 174.55)],  # q29, third pie chart
}


def upright_page(doc: pymupdf.Document, i: int, rotation: int) -> pymupdf.Page:
    """The page with its text upright. Landscape DTK pages are stored rotated; re-place
    them on an upright page so text extraction sees horizontal lines."""
    if not rotation:
        return doc[i]
    src = doc[i]
    tmp = pymupdf.open()
    page = tmp.new_page(width=src.rect.height, height=src.rect.width)
    page.show_pdf_page(page.rect, doc, i, rotate=-rotation)
    page._keepalive = tmp  # the page dies with its document
    return page


def diagram_above_questions(page: pymupdf.Page, labels: list[dict]) -> bool:
    """True if a question page also carries diagram content above its "Uppgifter" heading."""
    top = min(l["y"] for l in labels) - 30
    W = page.rect.width
    for info in page.get_image_info():
        b = pymupdf.Rect(info["bbox"]) & pymupdf.Rect(60, 0, W - 60, top)
        if b.width * b.height > 1500:
            return True
    for d in textify.page_drawings(page):
        r = d.rect
        if r[3] < top and r[1] > 40 and max(r[2] - r[0], r[3] - r[1]) > 20:
            return True
    for s in textify.page_spans(page):
        t = s.text.strip()
        if s.bbox[3] < top and s.bbox[1] > 40 and t and t not in ("DTK", "Uppgifter") and not re.fullmatch(r"[–-]\s*\d+\s*[–-]", t):
            return True
    return False


def build_pass(test_id: str, p: dict, answers: dict[int, str], words: list[dict], text: dict, stats: dict) -> dict:
    kind = p["kind"]
    doc = pymupdf.open(CACHE / test_id / f"pass{p['n']}.pdf")
    expected = set(range(1, 31 if kind == "verbal" else 41))  # ELF is not published
    qinfo: dict[int, dict] = {}
    labels_by_page: dict[int, list[dict]] = {}
    rotations: dict[int, int] = {}
    prev_group: list[int] = []
    pending: list[int] = []
    current_section = None
    # ---- pass 1: locate questions and the pages they refer to
    for i, page in enumerate(doc):
        rot = rotations[i] = page_rotation(page)
        if i == 0:
            continue  # cover page
        labels = find_labels(page, expected - set(qinfo))
        if not labels:
            pending.append(i)
            continue
        labels_by_page[i] = labels
        crops = question_crops(page, labels, rot)
        secs = {section_of(kind, l["q"]) for l in labels}
        sec = section_of(kind, min(l["q"] for l in labels))
        if sec != current_section:
            prev_group = []
            current_section = sec
        first_y = min(l["y"] for l in labels) / page.rect.height
        if pending:
            group = pending + [i]
        elif prev_group and (rot or first_y < 0.17):
            group = prev_group + [i]  # questions continue from the previous page
        else:
            group = [i]
        pending, prev_group = [], group
        for lab in labels:
            q = lab["q"]
            s = section_of(kind, q)
            qinfo[q] = dict(
                q=q,
                section=s,
                answer=answers[q],
                page=i,
                crop=crops.get(q),
                ctx=group if s in CONTEXT_SECTIONS else None,
                _label=lab["bbox"],
            )
            if s == "ORD" and crops.get(q) and not rot:
                item = ord_item(page, crops[q], q)
                if item:
                    words.append(dict(id=f"{test_id}/{p['n']}/{q}", answer="ABCDE".index(answers[q]), **item))
        if len(secs) > 1:
            current_section = section_of(kind, max(l["q"] for l in labels))
    missing = sorted(expected - set(qinfo))
    if missing:
        raise ValueError(f"{test_id} pass {p['n']}: questions not found: {missing}")

    # ---- pass 2: DTK keeps its diagram pages as images; questions themselves become text.
    # A question page is only shown as an image when it also holds part of the diagram
    # (e.g. a key printed above the "Uppgifter" heading).
    upright_cache: dict[int, pymupdf.Page] = {}

    def upright(i):
        if i not in upright_cache:
            upright_cache[i] = upright_page(doc, i, rotations[i])
        return upright_cache[i]

    image_pages = set()
    for q in qinfo.values():
        if q["section"] != "DTK":
            continue
        diagram = []
        for i in q["ctx"]:
            if i not in labels_by_page or diagram_above_questions(upright(i), find_labels(upright(i), expected)):
                diagram.append(i)
        if not diagram:
            raise ValueError(f"{test_id} pass {p['n']} q{q['q']}: no diagram page found")
        q["ctx"] = diagram
        image_pages.update(diagram)
    pages = []
    for i, page in enumerate(doc):
        W, H = page.rect.width, page.rect.height
        size = (H, W) if rotations[i] else (W, H)
        if i in image_pages:
            name = f"p{p['n']}-{i:02d}.webp"
            w, h = render_page(page, rotations[i], OUT / test_id / name, CACHE / test_id / "render")
            pages.append(dict(src=f"{test_id}/{name}", w=w, h=h))
        else:
            pages.append(dict(src=None, w=round(size[0]), h=round(size[1])))

    span_cache: dict[int, tuple] = {}

    def page_data(i):
        if i not in span_cache:
            spans = textify.page_spans(upright(i))
            for c, x, y in MISSING_LETTERS.get((test_id, p["n"], i), []):
                g = textify.Glyph(c, x, y, (x, y - 11.2, x + 6.4, y + 3.4), 11.0, False, False, False)
                spans.append(textify.Span([g], g.bbox, c, "Calibri", 11.0))
            span_cache[i] = (spans, textify.page_drawings(upright(i)))
        return span_cache[i]

    for q in qinfo.values():
        label = q.pop("_label")
        page = upright(q["page"])
        W, H = page.rect.width, page.rect.height
        if rotations[q["page"]]:
            if q["section"] != "DTK":
                raise ValueError(f"{test_id} pass {p['n']} q{q['q']}: rotated non-DTK page")
            label = next(l["bbox"] for l in find_labels(page, {q["q"]}))
        if not q["crop"]:
            raise ValueError(f"{test_id} pass {p['n']} q{q['q']}: no question region")
        x0, y0, x1, y1 = q["crop"]
        # bottom pulled up: the next question's numerators/superscripts sit above its number
        region = (x0 * W - 2, y0 * H - 2, x1 * W + 2, y1 * H - 8)
        spans, drawings = page_data(q["page"])
        res = textify.question_html(spans, drawings, label, region, N_OPTIONS.get(q["section"], 4))
        key = f"{p['n']}/{q['q']}"
        if res:
            stem, opts = res
            text["questions"][key] = dict(stem=stem, opts=opts)
            stats["text"] += 1
        else:
            text["questions"][key] = dict(stem=f'<div class="fig">{textify.region_svg(spans, drawings, region)}</div>', opts=None)
            stats["fallback"] += 1
            print(f"   fallback: pass {p['n']} q{q['q']} ({q['section']})")
        q["crop"] = None  # no image crop for text questions
    # reading passages
    for q in qinfo.values():
        if q["section"] != "LÄS":
            continue
        pkey = f"{p['n']}/" + ",".join(map(str, q["ctx"]))
        q["passage"] = pkey
        if pkey not in text["passages"]:
            ctx_pages = [doc[i] for i in q["ctx"]]
            exclude = {}
            # question regions on these pages: from labels to the bottom of the column
            for k, i in enumerate(q["ctx"]):
                pg = doc[i]
                W, H = pg.rect.width, pg.rect.height
                labs = labels_by_page.get(i, [])
                if labs:
                    top = min(l["y"] for l in labs) - 30  # include the "Uppgifter" heading
                    exclude[k] = [(0, top, W, H)]
            text["passages"][pkey] = textify.passage_html(ctx_pages, exclude)
    return dict(n=p["n"], kind=kind, pages=pages, questions=[qinfo[q] for q in sorted(qinfo)])


def main(only: list[str]) -> int:
    manifest = json.loads((ROOT / "manifest.json").read_text())
    OUT.mkdir(parents=True, exist_ok=True)
    index_path = OUT / "index.json"
    words_path = OUT / "words.json"
    old = json.loads(index_path.read_text())["tests"] if index_path.exists() and only else []
    old_words = json.loads(words_path.read_text()) if words_path.exists() and only else []
    tests, words = [], []
    for t in manifest["tests"]:
        if only and t["id"] not in only:
            prev = next((x for x in old if x["id"] == t["id"]), None)
            if prev:
                tests.append(prev)
                words += [w for w in old_words if w["id"].startswith(t["id"] + "/")]
            continue
        print(f"{t['id']} …", flush=True)
        d = CACHE / t["id"]
        facit = parse_facit(d / "facit.pdf", [p["n"] for p in t["passes"]])
        text = dict(questions={}, passages={})
        stats = dict(text=0, fallback=0)
        out_dir = OUT / t["id"]
        if out_dir.exists():
            shutil.rmtree(out_dir)
        passes = [build_pass(t["id"], p, facit[p["n"]], words, text, stats) for p in t["passes"]]
        out_dir.mkdir(parents=True, exist_ok=True)
        # LÄS (third-party reading texts + their questions) goes to las.json, which is
        # git-ignored: local builds have it, the public site (built from git) does not
        las_keys = {f"{p['n']}/{q['q']}" for p in passes for q in p["questions"] if q["section"] == "LÄS"}
        las = dict(
            questions={k: v for k, v in text["questions"].items() if k in las_keys},
            passages=text["passages"],
        )
        public = dict(questions={k: v for k, v in text["questions"].items() if k not in las_keys}, passages={})
        (out_dir / "text.json").write_text(json.dumps(public, ensure_ascii=False))
        (out_dir / "las.json").write_text(json.dumps(las, ensure_ascii=False))
        norm = dict(
            verbal=parse_norm_part(d / "norm_verbal.pdf"),
            kvant=parse_norm_part(d / "norm_kvant.pdf"),
            total=parse_norm_total(d / "norm_total.pdf"),
        )
        tests.append(dict(id=t["id"], date=t["date"], label=t["label"], passes=passes, norm=norm))
        nq = sum(len(p["questions"]) for p in passes)
        nimg = sum(1 for p in passes for pg in p["pages"] if pg["src"])
        print(f"   {nq} questions: {stats['text']} as text, {stats['fallback']} fallback SVG, {nimg} DTK page images")
    tests.sort(key=lambda x: x["date"], reverse=True)
    index_path.write_text(json.dumps(dict(source=manifest["source"], tests=tests), ensure_ascii=False))
    words_path.write_text(json.dumps(words, ensure_ascii=False))
    print(f"wrote {len(tests)} tests, {len(words)} ORD items")
    if textify.UNKNOWN:
        print("unmapped math glyphs:", sorted(textify.UNKNOWN))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
