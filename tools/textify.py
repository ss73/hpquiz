"""Turn a region of a test PDF page into HTML.

Plain lines become HTML text (with <b>, <i>, <sup>, <sub>, blanks and tabs).
Lines that need 2-D layout (fractions, roots, stretchy brackets, stacked text) and
figures (geometry, graphs) become small inline SVGs generated from the PDF's own
vector paths and character positions, so they stay sharp, tiny and themeable
(black is mapped to currentColor).
"""
from __future__ import annotations

import html
import math
import re
from dataclasses import dataclass, field

import pymupdf

# --------------------------------------------------------------------------- glyph mapping

# MathType fonts map ASCII codes to math symbols.
MMA_MAP = {
    ("MMaBinary", "$"): "·",
    ("MMaRelation", "#"): "≤",
    ("MMaRelation", "$"): "≥",
    ("MMaNegate", "!"): "≠",
    ("MMaGreek", "r"): "π",
    ("MMaEtc", "Z"): "◇",
}
STRETCH_LEFT = set("b^_`cd")
STRETCH_RIGHT = set("lhijmn")
UNKNOWN: set[tuple[str, str]] = set()


def font_family(font: str) -> str:
    return font.split("-")[0].split("+")[-1]


@dataclass
class Glyph:
    c: str
    x: float  # origin x
    y: float  # baseline
    bbox: tuple[float, float, float, float]
    size: float
    bold: bool
    italic: bool
    sup: bool
    stretch: str | None = None  # "(" or ")"
    rot: float = 0.0  # degrees


@dataclass
class Span:
    glyphs: list[Glyph]
    bbox: tuple[float, float, float, float]
    text: str
    font: str
    size: float

    @property
    def h(self):
        return self.bbox[3] - self.bbox[1]


def map_char(font: str, c: str) -> tuple[str, str | None]:
    fam = font_family(font)
    if fam.startswith("MMaVariable"):
        if c in STRETCH_LEFT:
            return "(", "("
        if c in STRETCH_RIGHT:
            return ")", ")"
    if fam.startswith("MMa"):
        if c == " ":
            return " ", None
        key = (fam.replace("-Bold", "").replace("-Regular", ""), c)
        if key in MMA_MAP:
            return MMA_MAP[key], None
        UNKNOWN.add((font, c))
        return c, None
    if fam.startswith("LucidaSans") or fam.startswith("MMTimes"):
        return {"-": "−"}.get(c, c), None
    if c == "\xad":
        return "\xad", None  # kept so line joining can tell a broken word
    return c, None


def _visual_order(glyphs: list[Glyph]) -> list[Glyph]:
    """MathType sometimes writes a span's characters out of order (",3 28" for "3,28", ":L" for
    "L:"), with a zero-width space stacked on the comma. Put them in left-to-right order."""
    if len(glyphs) < 2 or any(g.stretch or abs(g.rot) > 1 for g in glyphs):
        return glyphs
    ink = [g for g in glyphs if g.c.strip()]
    if all(b.x >= a.x - 0.5 for a, b in zip(ink, ink[1:])):
        return glyphs
    out: list[Glyph] = []
    for g in sorted(glyphs, key=lambda g: g.x):
        if not g.c.strip() and out and g.x < out[-1].bbox[2] - 0.5:
            continue  # space hidden under the previous character
        out.append(g)
    return out


def page_spans(page: pymupdf.Page) -> list[Span]:
    spans = []
    for b in page.get_text("rawdict")["blocks"]:
        if b["type"] != 0:
            continue
        for line in b["lines"]:
            dx, dy = line["dir"]
            rot = math.degrees(math.atan2(dy, dx))
            for s in line["spans"]:
                font = s["font"]
                bold = "Bold" in font or bool(s["flags"] & 16)
                italic = "Italic" in font or "Obl" in font or bool(s["flags"] & 2)
                glyphs = []
                for ch in s["chars"]:
                    c, stretch = map_char(font, ch["c"])
                    if c == "" or c == "\n":
                        continue
                    glyphs.append(
                        Glyph(c, ch["origin"][0], ch["origin"][1], tuple(ch["bbox"]), s["size"], bold, italic,
                              bool(s["flags"] & 1), stretch, rot)
                    )
                glyphs = _visual_order(glyphs)
                text = "".join(g.c for g in glyphs)
                if not text.strip():
                    if glyphs and "\t" in text:
                        pass
                    else:
                        continue
                spans.append(Span(glyphs, tuple(s["bbox"]), text, font, s["size"]))
    return _merge_interleaved(spans)


def _merge_interleaved(spans: list[Span]) -> list[Span]:
    """MathType can put a number's comma in its own span on top of the number ("2 3" + ","):
    merge overlapping same-style spans on one baseline into one span in visual order."""
    out: list[Span] = []
    for s in spans:
        g0 = s.glyphs[0] if s.glyphs else None
        host = None
        if g0 and abs(g0.rot) <= 1 and not any(g.stretch for g in s.glyphs):
            for o in out:
                h0 = o.glyphs[0]
                if (o.font == s.font and abs(o.size - s.size) < 0.1 and abs(h0.y - g0.y) < 0.5 and abs(h0.rot) <= 1
                        and not any(g.stretch for g in o.glyphs)
                        and s.bbox[0] < o.bbox[2] - 1 and o.bbox[0] < s.bbox[2] - 1):
                    host = o
                    break
        if host is None:
            out.append(s)
            continue
        gl = _visual_order(host.glyphs + s.glyphs)
        merged = Span(gl, union([host.bbox, s.bbox]), "".join(g.c for g in gl), host.font, host.size)
        out[out.index(host)] = merged
    return out


@dataclass
class Drawing:
    rect: tuple[float, float, float, float]
    d: dict
    orig: tuple | None = None  # for pieces split from one PDF path: that path's bbox (used for grouping)

    anchor: tuple | None = None  # tiny mark (arrowhead, tick): bbox of the figure part it is attached to

    @property
    def crect(self):
        return self.orig or self.rect

    @property
    def mrect(self):
        """bbox deciding which region (stem/option) the drawing belongs to"""
        return self.anchor or self.rect


def page_drawings(page: pymupdf.Page) -> list[Drawing]:
    W, H = page.rect.width, page.rect.height
    out = []
    for d in page.get_drawings():
        r = d["rect"]
        if r.width > W * 0.9 or r.height > H * 0.5 or r.x1 < 0 or r.y1 < 0:
            continue  # page frames / crop marks
        if r.width < 2 and r.height > 180:
            continue  # column divider
        out += _split_stroke(d, r)
    return out


def _item_box(it):
    if it[0] in ("l", "c"):
        pts = it[1:]
    elif it[0] == "re":
        pts = [it[1].tl, it[1].br]
    elif it[0] == "qu":
        pts = [it[1].ul, it[1].ur, it[1].ll, it[1].lr]
    else:
        return None
    return (min(p.x for p in pts), min(p.y for p in pts), max(p.x for p in pts), max(p.y for p in pts))


def _split_stroke(d: dict, r) -> list[Drawing]:
    """A path can hold far-apart pieces (e.g. the plotted line of every option in one path);
    split it into spatially separate drawings so each piece lands in the right option."""
    whole = [Drawing((r.x0, r.y0, r.x1, r.y1), d)]
    if len(d["items"]) < 2:
        return whole
    groups: list[list] = []  # [box, items]
    for it in d["items"]:
        b = _item_box(it)
        if b is None:
            return whole
        hit = [g for g in groups if intersects(g[0], b, pad=6)]
        merged = [union([b] + [g[0] for g in hit]), [x for g in hit for x in g[1]] + [it]]
        groups = [g for g in groups if not any(g is h for h in hit)] + [merged]
    # merging can make earlier groups overlap; settle
    changed = True
    while changed and len(groups) > 1:
        changed = False
        for i in range(len(groups)):
            for j in range(i + 1, len(groups)):
                if intersects(groups[i][0], groups[j][0], pad=6):
                    groups[i] = [union([groups[i][0], groups[j][0]]), groups[i][1] + groups[j][1]]
                    del groups[j]
                    changed = True
                    break
            if changed:
                break
    if len(groups) == 1:
        return whole
    hw = (d.get("width") or 1) / 2
    out = []
    for b, items in groups:
        # closePath closes the final subpath only
        dd = dict(d, items=items, closePath=bool(d.get("closePath")) and any(x is d["items"][-1] for x in items))
        out.append(Drawing((b[0] - hw, b[1] - hw, b[2] + hw, b[3] + hw), dd, (r.x0, r.y0, r.x1, r.y1)))
    return out


# --------------------------------------------------------------------------- geometry helpers

def inside(b, r, tol=0.0):
    cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
    return r[0] - tol <= cx <= r[2] + tol and r[1] - tol <= cy <= r[3] + tol


def intersects(a, b, pad=0.0):
    return a[0] - pad < b[2] and b[0] - pad < a[2] and a[1] - pad < b[3] and b[1] - pad < a[3]


def union(boxes):
    boxes = list(boxes)
    return (min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))


def vover(a, b):
    """vertical overlap as a fraction of the smaller height"""
    ov = min(a[3], b[3]) - max(a[1], b[1])
    return ov / max(0.1, min(a[3] - a[1], b[3] - b[1]))


# --------------------------------------------------------------------------- SVG writer

def _col(rgb, alpha=1.0) -> str:
    if rgb is None:
        return "none"
    r, g, b = rgb
    if abs(r - g) < 0.04 and abs(g - b) < 0.04:  # grey: express relative to text colour
        ink = 1 - r
        if ink > 0.92:
            return "currentColor"
        if ink < 0.04:
            return "var(--paper-bg)"
        return f"color-mix(in srgb, currentColor {round(ink * 100)}%, transparent)"
    return f"rgb({round(r * 255)},{round(g * 255)},{round(b * 255)})"


def _path_d(d: dict) -> str:
    parts = []
    last = None
    for it in d["items"]:
        op = it[0]
        if op == "l":
            p1, p2 = it[1], it[2]
            if last is None or abs(last.x - p1.x) > 0.01 or abs(last.y - p1.y) > 0.01:
                parts.append(f"M{p1.x:.2f} {p1.y:.2f}")
            parts.append(f"L{p2.x:.2f} {p2.y:.2f}")
            last = p2
        elif op == "c":
            p1, c1, c2, p2 = it[1:5]
            if last is None or abs(last.x - p1.x) > 0.01 or abs(last.y - p1.y) > 0.01:
                parts.append(f"M{p1.x:.2f} {p1.y:.2f}")
            parts.append(f"C{c1.x:.2f} {c1.y:.2f} {c2.x:.2f} {c2.y:.2f} {p2.x:.2f} {p2.y:.2f}")
            last = p2
        elif op == "re":
            r = it[1]
            parts.append(f"M{r.x0:.2f} {r.y0:.2f}H{r.x1:.2f}V{r.y1:.2f}H{r.x0:.2f}Z")
            last = None
        elif op == "qu":
            q = it[1]
            parts.append(
                f"M{q.ul.x:.2f} {q.ul.y:.2f}L{q.ur.x:.2f} {q.ur.y:.2f}L{q.lr.x:.2f} {q.lr.y:.2f}L{q.ll.x:.2f} {q.ll.y:.2f}Z"
            )
            last = None
    if d.get("closePath") and parts:
        parts.append("Z")
    return "".join(parts)


def _drawing_svg(dr: Drawing) -> str:
    d = dr.d
    path = _path_d(d)
    if not path:
        return ""
    typ = d.get("type", "f")
    style = []
    if "f" in typ:
        style.append(f"fill:{_col(d.get('fill'))}")
        if d.get("even_odd"):
            style.append("fill-rule:evenodd")
    else:
        style.append("fill:none")
    if "s" in typ:
        style.append(f"stroke:{_col(d.get('color'))}")
        style.append(f"stroke-width:{max(0.3, d.get('width') or 1):.2f}")
        if d.get("dashes") and d["dashes"] not in ("[] 0", "[] 0.0"):
            m = re.match(r"\[([^\]]*)\]", d["dashes"])
            if m and m.group(1).strip():
                style.append(f"stroke-dasharray:{m.group(1).strip().replace(' ', ',')}")
        if d.get("lineCap"):
            caps = d["lineCap"]
            cap = caps[0] if isinstance(caps, (list, tuple)) else caps
            style.append(f"stroke-linecap:{['butt', 'round', 'square'][int(cap) if cap in (0, 1, 2) else 0]}")
    op = d.get("fill_opacity")
    if op is not None and op < 1:
        style.append(f"fill-opacity:{op:.2f}")
    return f'<path d="{path}" style="{";".join(style)}"/>'


def _paren_path(g: Glyph) -> str:
    x0, y0, x1, y1 = g.bbox
    w = x1 - x0
    y0 += 0.6
    y1 -= 0.6
    sw = max(0.5, g.size * 0.06)
    if g.stretch == "(":
        a, c = x0 + w * 0.85, x0 + w * 0.05
    else:
        a, c = x0 + w * 0.15, x0 + w * 0.95
    return (
        f'<path d="M{a:.2f} {y0:.2f}Q{c:.2f} {(y0 + y1) / 2:.2f} {a:.2f} {y1:.2f}" '
        f'style="fill:none;stroke:currentColor;stroke-width:{sw:.2f};stroke-linecap:round"/>'
    )


def make_svg(spans: list[Span], drawings: list[Drawing], box, base_size=11.0, cls="m") -> str:
    pad = 1.5
    x0, y0, x1, y1 = box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad
    w, h = x1 - x0, y1 - y0
    parts = []
    for dr in drawings:
        parts.append(_drawing_svg(dr))
    for s in spans:
        gl = [g for g in s.glyphs if g.c.strip()]
        if not gl:
            continue
        plain = [g for g in gl if not g.stretch]
        for g in gl:
            if g.stretch:
                parts.append(_paren_path(g))
        if not plain:
            continue
        g0 = plain[0]
        attrs = f'font-size="{s.size:.1f}"'
        if g0.bold:
            attrs += ' font-weight="700"'
        if g0.italic:
            attrs += ' font-style="italic"'
        if abs(g0.rot) > 1:
            txt = html.escape("".join(g.c for g in plain))
            parts.append(
                f'<text x="{g0.x:.2f}" y="{g0.y:.2f}" {attrs} transform="rotate({g0.rot:.1f} {g0.x:.2f} {g0.y:.2f})">{txt}</text>'
            )
            continue
        # one <text> per run on a baseline; textLength pins it to the original width
        rows: dict[float, list[Glyph]] = {}
        for g in [x for x in s.glyphs if not x.stretch]:
            rows.setdefault(round(g.y, 1), []).append(g)
        for y, gs in rows.items():
            while gs and not gs[0].c.strip():
                gs = gs[1:]
            while gs and not gs[-1].c.strip():
                gs = gs[:-1]
            if not gs:
                continue
            txt = html.escape("".join(g.c for g in gs).replace("\t", " ").replace("\xad", ""))
            length = max(g.bbox[2] for g in gs) - gs[0].x
            fit = f' textLength="{length:.2f}" lengthAdjust="spacingAndGlyphs"' if len(gs) > 1 and length > 1 else ""
            parts.append(f'<text x="{gs[0].x:.2f}" y="{y:.2f}" {attrs}{fit}>{txt}</text>')
    return (
        f'<svg class="{cls}" xmlns="http://www.w3.org/2000/svg" viewBox="{x0:.1f} {y0:.1f} {w:.1f} {h:.1f}" '
        f'width="{w / base_size:.2f}em" height="{h / base_size:.2f}em" fill="currentColor" role="img" '
        f'aria-label="{html.escape(svg_label(spans))}">{"".join(parts)}</svg>'
    )


def svg_label(spans: list[Span]) -> str:
    txt = " ".join(s.text.strip() for s in sorted(spans, key=lambda s: (s.bbox[1], s.bbox[0])) if s.text.strip())
    return re.sub(r"\s+", " ", txt.replace("\xad", ""))[:200]


# --------------------------------------------------------------------------- lines -> HTML

def _style_runs(glyphs: list[Glyph], main_base: float, main_size: float) -> str:
    out = []
    cur_key = None
    buf = ""

    def flush():
        nonlocal buf
        if not buf:
            return
        b, i, v = cur_key
        s = buf
        if i:
            s = f"<i>{s}</i>"
        if b:
            s = f"<b>{s}</b>"
        if v:
            s = f"<{v}>{s}</{v}>"
        out.append(s)
        buf = ""

    for g in glyphs:
        vert = None
        if g.sup or (g.size < main_size * 0.85 and g.y < main_base - 1.5):
            vert = "sup"
        elif g.size < main_size * 0.85 and g.y > main_base + 1.0:
            vert = "sub"
        if g.c == "\t":
            flush()
            out.append('<span class="tab"></span>')
            continue
        key = (g.bold, g.italic and g.c.strip() != "", vert)
        if g.c == " " and cur_key is not None:
            key = cur_key  # spaces join the current run
        if key != cur_key:
            flush()
            cur_key = key
        buf += html.escape(g.c)
    flush()
    s = "".join(out)
    s = re.sub(r"_{3,}", '<span class="blank"></span>', s)
    s = re.sub(r"(<[bi]>)(\s+)", r"\2\1", s)
    s = re.sub(r"(\s+)(</[bi]>)", r"\2\1", s)
    s = re.sub(r"</b><b>|</i><i>", "", s)
    return re.sub(r"[   ]{2,}", " ", s).strip()


@dataclass
class Group:
    spans: list[Span] = field(default_factory=list)
    drawings: list[Drawing] = field(default_factory=list)

    @property
    def bbox(self):
        return union([s.bbox for s in self.spans] + [d.rect for d in self.drawings])


def _complex(g: Group) -> bool:
    if g.drawings:
        return True
    glyphs = [x for s in g.spans for x in s.glyphs if x.c.strip()]
    if any(x.stretch for x in glyphs):
        return True
    # stacked text: glyphs overlapping horizontally on different baselines (not sup/sub)
    main = [x for x in glyphs if not x.sup]
    for i, a in enumerate(main):
        for b in main[i + 1:]:
            if abs(a.y - b.y) > a.size * 0.45 and min(a.bbox[2], b.bbox[2]) - max(a.bbox[0], b.bbox[0]) > 1.0:
                return True
    return False


def group_lines(spans: list[Span]) -> list[Group]:
    groups: list[Group] = []
    for s in sorted(spans, key=lambda s: s.bbox[1]):
        hit = [g for g in groups if any(vover(s.bbox, t.bbox) > 0.4 for t in g.spans)]
        if not hit:
            groups.append(Group([s]))
        else:
            first = hit[0]
            first.spans.append(s)
            for other in hit[1:]:
                first.spans += other.spans
                groups.remove(other)
    return groups


def line_html(g: Group) -> str:
    spans = sorted(g.spans, key=lambda s: s.bbox[0])
    glyphs = [x for s in spans for x in s.glyphs]
    sized = [x for x in glyphs if x.c.strip()]
    main_size = max((x.size for x in sized), default=11)
    base = [x.y for x in sized if x.size >= main_size * 0.95]
    main_base = sorted(base)[len(base) // 2] if base else 0
    # insert spaces where the PDF positions words apart without a space glyph
    out: list[Glyph] = []
    for s in spans:
        first = next((x for x in s.glyphs if x.c.strip()), None)
        if out and first and out[-1].c.strip() and first.bbox[0] - out[-1].bbox[2] > first.size * 0.18:
            out.append(Glyph(" ", first.x, first.y, first.bbox, first.size, first.bold, False, False))
        out.extend(s.glyphs)
    return _break_ops(_style_runs(out, main_base, main_size))


def _break_ops(h: str) -> str:
    """Let long unspaced expressions ("ace+acf+ade+…") wrap after a binary operator: one
    directly preceded by a letter, digit or closing bracket and directly followed by text."""
    parts = re.split(r"(<[^>]+>)", h)
    vis = [(pi, ci, c) for pi, p in enumerate(parts) if pi % 2 == 0 for ci, c in enumerate(p)]
    marks = set()
    for k in range(1, len(vis) - 1):
        pi, ci, c = vis[k]
        if c in "+−=" and (vis[k - 1][2].isalnum() or vis[k - 1][2] in ")]") and not vis[k + 1][2].isspace():
            marks.add((pi, ci))
    for pi in range(0, len(parts), 2):
        parts[pi] = "".join(ch + ("<wbr>" if (pi, ci) in marks else "") for ci, ch in enumerate(parts[pi]))
    return "".join(parts)


# --------------------------------------------------------------------------- region -> blocks

FORCED_BREAK = re.compile(r"^(<[bi]>)*(Kvantitet I|Kvantitet II|\(1\)|\(2\)|Tillräcklig information)")


def cluster_drawings(drs: list[Drawing], pad=4.0) -> list[list[Drawing]]:
    clusters: list[list[Drawing]] = []
    for d in drs:
        hit = [c for c in clusters if any(intersects(d.crect, o.crect, pad) for o in c)]
        if not hit:
            clusters.append([d])
        else:
            hit[0].append(d)
            for o in hit[1:]:
                hit[0] += o
                clusters.remove(o)
    return clusters


def _beside(s: Span, bb) -> bool:
    """span lies left or right of the figure box rather than above/below it"""
    return s.bbox[0] >= bb[2] - 4 or s.bbox[2] <= bb[0] + 4


def region_blocks(spans: list[Span], drawings: list[Drawing], region, protect: list[Span] = (), text_right: float | None = None) -> list[dict]:
    """text_right: right edge of the text column when the region is wider (used for line wrapping)."""
    """Convert spans/drawings inside `region` into ordered blocks."""
    sp = [s for s in spans if inside(s.bbox, region) and s not in protect]
    dr = [d for d in drawings if intersects(d.mrect, region) and inside(d.mrect, region, tol=2)]
    blocks = []
    # figures: big drawing clusters + the labels around them (labels may be text or outlined glyphs)
    clusters = cluster_drawings(dr)
    big = lambda bb: (bb[3] - bb[1]) >= 26 and (bb[2] - bb[0]) >= 18
    # a flat but wide figure made of many parts (a road with dots and outlined labels)
    flat = lambda c, bb: len(c) >= 6 and (bb[2] - bb[0]) >= 100 and (bb[3] - bb[1]) >= 12
    isfig = lambda c: big(union(d.rect for d in c)) or flat(c, union(d.rect for d in c))
    figs = [c for c in clusters if isfig(c)]
    small = [c for c in clusters if not isfig(c)]
    grow = lambda bb: (bb[0] - 16, bb[1] - 12, bb[2] + 16, bb[3] + 12)
    changed = True
    while changed and figs:
        changed = False
        for c in list(small):
            cb = union(d.rect for d in c)
            for f in figs:
                if intersects(cb, grow(union(d.rect for d in f))):
                    f += c
                    small.remove(c)
                    changed = True
                    break
    rest_dr = [d for c in small for d in c]
    for c in figs:
        bb = union(d.rect for d in c)
        labels = [
            s for s in sp
            if inside(s.bbox, bb, tol=1) or (inside(s.bbox, grow(bb)) and len(s.text.strip()) <= 6)
        ]
        # a short span above/below the figure that continues a text line is not a label
        # ("Vad är riktnings-koefficienten k för linjen?" just above a graph)
        def in_text_line(s):
            if inside(s.bbox, bb, tol=1) or _beside(s, bb):
                return False
            return any(o is not s and o not in labels and vover(s.bbox, o.bbox) > 0.6
                       and s.bbox[0] - o.bbox[2] < 8 and o.bbox[0] - s.bbox[2] < 8 for o in sp)
        labels = [s for s in labels if not in_text_line(s)]
        # text beside the figure on its rows (e.g. the equations a step diagram's arrows point at),
        # extended along each baseline so a whole expression comes along
        gb = grow(bb)
        for s in sp:
            cy = (s.bbox[1] + s.bbox[3]) / 2
            if s not in labels and gb[1] < cy < gb[3] and intersects(s.bbox, gb) and _beside(s, bb):
                labels.append(s)
        changed = True
        while changed:
            changed = False
            for s in sp:
                if s in labels:
                    continue
                if s.text.strip() and any(vover(s.bbox, l.bbox) > 0.6 and (s.bbox[0] - l.bbox[2] < 8 and l.bbox[0] - s.bbox[2] < 8) for l in labels):
                    labels.append(s)
                    changed = True
        for s in labels:
            sp.remove(s)
        box = union([bb] + [s.bbox for s in labels])
        blocks.append(dict(t="fig", y0=box[1], y1=box[3], x0=box[0], svg=make_svg(labels, c, box, cls="fig")))
    groups = group_lines(sp)
    for d in rest_dr:
        near = [g for g in groups if intersects(d.rect, g.bbox, 2.5)]
        if near:
            first = near[0]
            first.drawings.append(d)
            for other in near[1:]:  # e.g. a fraction bar joins numerator and denominator
                first.spans += other.spans
                first.drawings += other.drawings
                groups.remove(other)
        else:
            groups.append(Group([], [d]))
    rr = region[2] if text_right is None else min(region[2], text_right)
    for g in groups:
        bb = g.bbox
        if _complex(g):
            blocks.append(dict(t="svg", y0=bb[1], y1=bb[3], x0=bb[0], svg=make_svg(g.spans, g.drawings, bb)))
        else:
            h = line_html(g)
            if h:
                size = max(s.size for s in g.spans)
                blocks.append(dict(t="line", y0=bb[1], y1=bb[3], x0=bb[0], x1=bb[2], html=h, size=size, rr=rr, fw=_first_word_width(g)))
    blocks.sort(key=lambda b: (round(b["y0"]), b["x0"]))
    return blocks


def _first_word_width(g) -> float:
    glyphs = sorted((gl for sp in g.spans for gl in sp.glyphs), key=lambda gl: gl.bbox[0])
    if not glyphs:
        return 0.0
    end = glyphs[0].bbox[2]
    for gl in glyphs:
        if gl.c.isspace():
            break
        end = gl.bbox[2]
    return end - glyphs[0].bbox[0]


def join_lines(a: str, b: str) -> str:
    # a word broken over two lines: "skolor-" / "na" -> "skolorna" (closing tags may follow the hyphen)
    a = a.replace("\xad-", "-")
    m = re.search(r"([a-zåäöé])(-|\u2010|\u2011|\xad)((?:</[bi]>)*)$", a)
    if m and (m.group(2) == "\xad" or re.match(r"^(<[bi]>)*[a-zåäö]", b)):
        return a[: m.start(2)] + m.group(3) + b
    if a.endswith("\xad"):
        return a[:-1] + b
    # "EU-" / "vännerna", "1900-" / "talets": keep the hyphen, no space
    if re.search(r"[A-ZÅÄÖ0-9]-((?:</[bi]>)*)$", a) and re.match(r"^(<[bi]>)*[a-zåäö]", b) and not re.match(r"^(<[bi]>)*(och|eller|till)\b", b):
        return a + b
    return a + " " + b


def blocks_html(blocks: list[dict]) -> str:
    out = []
    para = None
    prev = None
    for b in blocks:
        if b["t"] == "line":
            close = para is not None and prev is not None and prev["t"] == "line" and b["y0"] - prev["y1"] < b["size"] * 0.45
            forced = bool(FORCED_BREAK.match(b["html"]))
            cont = close and not forced and (
                # ordinary wrapped line: same left edge, previous line ran to the right edge
                # (or the next line's first word would not have fitted after it)
                (abs(b["x0"] - para["x0"]) < 6 and (prev["x1"] > prev["rr"] - 45 or prev["x1"] + b["fw"] + b["size"] * 0.3 > min(prev["rr"], para["xmax"] or prev["rr"])))
                # hanging indent under "(1)", "Kvantitet I:" etc. belongs to that statement
                or (para["hang"] and b["x0"] > para["x0"] + 8)
            )
            if cont:
                para["html"] = join_lines(para["html"], b["html"])
                para["xmax"] = max(para["xmax"], prev["x1"])
            else:
                if para:
                    out.append(f"<p>{para['html']}</p>")
                # xmax: right edge of the paragraph's earlier lines (the column width seen so far)
                para = dict(html=b["html"], x0=b["x0"], hang=forced, xmax=0.0)
        else:
            if para:
                out.append(f"<p>{para['html']}</p>")
                para = None
            out.append(f'<div class="{"fig" if b["t"] == "fig" else "mline"}">{b["svg"]}</div>')
        prev = b
    if para:
        out.append(f"<p>{para['html']}</p>")
    html_out = re.sub(r"</b><b>|</i><i>", "", "".join(out).replace("\xad", ""))
    return re.sub(r"</i>(\s+)<i>", r"\1", re.sub(r"</b>(\s+)<b>", r"\1", html_out))


# --------------------------------------------------------------------------- question

OPT_RE = re.compile(r"^\s*([A-E])[\t ]")  # option letter span: "A\t" (newer) or "A " (older)


def _option_letters(cands: list[Span], want: str) -> dict | None:
    """Pick option letters that line up: one per letter, in a column (same x, increasing y)
    or a grid of rows. Rejects stray capital letters such as vertex labels in figures."""
    # column layout: same x for every letter, increasing y
    by_x: dict[int, list[Span]] = {}
    for c in cands:
        key = next((k for k in by_x if abs(k - c.bbox[0]) < 3), round(c.bbox[0]))
        by_x.setdefault(key, []).append(c)
    for col in sorted(by_x.values(), key=lambda c: c[0].bbox[0]):
        col = sorted(col, key=lambda s: s.bbox[1])
        seq, i = {}, 0
        for c in col:
            if i < len(want) and c.text.strip() == want[i]:
                seq[want[i]] = c
                i += 1
        if len(seq) == len(want):
            return seq
    # grid layout: A B / C D on rows
    rows: dict[int, list[Span]] = {}
    for c in cands:
        key = next((k for k in rows if abs(k - c.bbox[1]) < 3), round(c.bbox[1]))
        rows.setdefault(key, []).append(c)
    order = [c for _, r in sorted(rows.items()) for c in sorted(r, key=lambda s: s.bbox[0])]
    seq = {}
    for c in order:
        L = c.text.strip()
        if len(seq) < len(want) and L == want[len(seq)]:
            seq[L] = c
    return seq if len(seq) == len(want) else None


def _split_option_spans(spans: list[Span], want: str) -> list[Span]:
    """Some booklets put the option letter and its text in one span ("A\\t  45 minuter", "A 4 460").
    Split those into a letter span and a text span so options can be found."""
    out = []
    for s in spans:
        m = re.match(r"^([A-E])\s+", s.text)
        if not m or m.group(1) not in want or len(s.text) <= m.end() or len(s.glyphs) != len(s.text):
            out.append(s)
            continue
        n = m.end()
        g0, g1 = s.glyphs[:n], s.glyphs[n:]
        if "\t" not in m.group(0) and g1[0].bbox[0] - g0[0].bbox[2] < 4:
            out.append(s)  # an ordinary word space ("A och B"), not an option tab
            continue
        out.append(Span(g0, (s.bbox[0], s.bbox[1], g0[0].bbox[2], s.bbox[3]), s.text[:n], s.font, s.size))
        out.append(Span(g1, (g1[0].bbox[0], s.bbox[1], s.bbox[2], s.bbox[3]), s.text[n:], s.font, s.size))
    return out


def _anchor_marks(drs: list[Drawing]) -> None:
    """A tiny mark that touches a larger drawing (an axis arrowhead poking up past the option
    letter, the hook of a root sign dipping below its line) follows that drawing into its
    stem/option region."""
    for d in drs:
        w, h = d.rect[2] - d.rect[0], d.rect[3] - d.rect[1]
        if max(w, h) >= 10:
            continue
        area = (w + 1) * (h + 1)
        big = [o for o in drs if o is not d and intersects(d.rect, o.rect, pad=0.5)
               and max(o.rect[2] - o.rect[0], o.rect[3] - o.rect[1]) >= 10
               and (o.rect[2] - o.rect[0] + 1) * (o.rect[3] - o.rect[1] + 1) > area]
        if big:
            b = max(big, key=lambda o: (o.rect[2] - o.rect[0] + 1) * (o.rect[3] - o.rect[1] + 1))
            d.anchor = b.rect


def question_html(spans: list[Span], drawings: list[Drawing], label_bbox, crop_rect, n_options: int):
    """Split a question region into stem + options. Returns (stem_html, [option_html]) or None."""
    region = crop_rect
    want = "ABCDE"[:n_options]
    spans = _split_option_spans(spans, want)
    cands = [
        s for s in spans
        if inside(s.bbox, region) and s.text.strip() in want and len(s.text.strip()) == 1
        and not s.glyphs[0].bold and not s.glyphs[0].italic and font_family(s.font) == "Calibri"
    ]
    def tab_gap(c: Span) -> bool:
        # a real option letter is followed by a tab stop, not by adjacent text ("A = (0, 0)")
        if "\t" in c.text:
            return True
        nxt = [o for o in spans if o is not c and abs(o.bbox[1] - c.bbox[1]) < 3 and o.bbox[0] > c.bbox[0] and o.text.strip()]
        if not nxt:
            return True
        return min(o.bbox[0] for o in nxt) - c.bbox[2] >= 4

    cands = [c for c in cands if tab_gap(c)]
    found = _option_letters(cands, want)
    if not found:
        return None
    opts = [found[L] for L in want]
    _anchor_marks([d for d in drawings if intersects(d.rect, region)])
    # stem: everything above the first option row (excluding the question number)
    # an option's band starts half a line above its letter: superscripts and numerators
    # of an option sit slightly higher than the letter itself
    lift = lambda o: o.bbox[1] - 0.5 * (o.bbox[3] - o.bbox[1])
    top_opt = min(lift(o) for o in opts)
    label = None
    for s in spans:
        if inside(s.bbox, region) and abs(s.bbox[0] - label_bbox[0]) < 2 and abs(s.bbox[1] - label_bbox[1]) < 2:
            label = s
    stem_spans = []
    for s in spans:
        if not inside(s.bbox, region) or s in opts:
            continue
        if s is label:
            rest = re.sub(r"^\s*\d{1,2}\.\s*", "", s.text)
            if not rest.strip():
                continue
            # label merged with text: drop the leading "N." glyphs
            n = len(s.text) - len(s.text.lstrip()) + len(re.match(r"\s*\d{1,2}\.\s*", s.text.lstrip()).group(0))
            s = Span(s.glyphs[n:], (s.glyphs[n].bbox[0], s.bbox[1], s.bbox[2], s.bbox[3]), s.text[n:], s.font, s.size)
        stem_spans.append(s)
    stem_region = (region[0], region[1], region[2], top_opt - 1)
    single_row = len(opts) > 1 and max(o.bbox[1] for o in opts) - min(o.bbox[1] for o in opts) < 4
    stem_in = [s for s in stem_spans if inside(s.bbox, stem_region)]
    # figure options in one row are often wider than the stem text (legend at the side)
    text_right = max((s.bbox[2] for s in stem_in), default=None) if single_row else None
    stem_blocks = region_blocks(stem_in, drawings, stem_region, text_right=text_right)
    stem = blocks_html(stem_blocks)
    rest = [s for s in spans if s not in opts and s is not label]
    option_html = []
    if single_row:
        # all options on one row with a figure under each letter (e.g. four pie charts):
        # each option is the column from its letter to the next one; whatever lies below the
        # figures or right of the last column (a shared legend) goes with the stem
        xs = [o.bbox[0] - 3 for o in opts]
        step = (xs[-1] - xs[0]) / (len(xs) - 1)
        cols = list(zip(xs, xs[1:] + [xs[-1] + step]))
        row_y1 = max(o.bbox[3] for o in opts)
        figs = [d for d in drawings if inside(d.rect, region) and top_opt <= d.rect[1] < row_y1 + 20 and d.rect[0] < cols[-1][1]]
        bottom = max([d.rect[3] for d in figs], default=region[3]) + 2
        for o, (c0, c1) in zip(opts, cols):
            ob = region_blocks(rest, drawings, (c0, lift(o), c1, bottom))
            # the letter itself is shown by the app
            option_html.append(blocks_html(ob))
        in_legend = lambda b: inside(b, (region[0], top_opt, region[2], region[3])) and (
            (b[1] + b[3]) / 2 > bottom or (b[0] + b[2]) / 2 > cols[-1][1]
        )
        lsp = [s for s in rest if in_legend(s.bbox)]
        ldr = [d for d in drawings if in_legend(d.rect)]
        if lsp or ldr:
            box = union([s.bbox for s in lsp] + [d.rect for d in ldr])
            stem += f'<div class="fig legend">{make_svg(lsp, ldr, box, cls="fig")}</div>'
    else:
        for o in opts:
            same_row = [p for p in opts if p is not o and abs(p.bbox[1] - o.bbox[1]) < 4 and p.bbox[0] > o.bbox[0]]
            below = [lift(p) for p in opts if p.bbox[1] > o.bbox[1] + 4 and p.bbox[0] < o.bbox[2] + 40 and p.bbox[0] > o.bbox[0] - 40]
            right = min([p.bbox[0] for p in same_row], default=region[2]) - 1
            bottom = min(below, default=region[3])
            r = (o.bbox[2] - 1, lift(o), right, bottom)
            # each drawing belongs to one option only (region_blocks allows a little overlap)
            cy = lambda d: (d.mrect[1] + d.mrect[3]) / 2
            own = [d for d in drawings if not (r[0] - 2 <= (d.mrect[0] + d.mrect[2]) / 2 <= r[2] + 2) or r[1] <= cy(d) < r[3]]
            ob = region_blocks(rest, own, r)
            option_html.append(blocks_html(ob))
    if not stem or not all(option_html):
        return None
    return stem, option_html


def region_svg(spans, drawings, region) -> str:
    sp = [s for s in spans if inside(s.bbox, region)]
    dr = [d for d in drawings if intersects(d.rect, region) and inside(d.rect, region, tol=2)]
    if not sp and not dr:
        return ""
    return make_svg(sp, dr, union([s.bbox for s in sp] + [d.rect for d in dr]), cls="fig")


# --------------------------------------------------------------------------- reading passages

HEADER_TEXTS = {"LÄS", "Uppgifter", "Svensk läsförståelse – LÄS", "Svensk läsförståelse - LÄS"}


def _reading_order(page: pymupdf.Page, lines: list[dict]) -> list[list[dict]]:
    """Order lines as a reader would: full-width lines split the page into bands;
    inside a band read the left column top-down, then the right column.
    Returns a list of 'columns' (each a list of lines) in reading order."""
    W = page.rect.width
    mid = W / 2
    full = lambda l: l["bbox"][0] < mid - 20 and l["bbox"][2] > mid + 20
    base = lambda l: l["spans"][0]["origin"][1]  # line bboxes can be far too tall; baselines aren't
    lines = sorted(lines, key=base)
    out: list[list[dict]] = []
    band_left: list[dict] = []
    band_right: list[dict] = []

    def flush():
        if band_left:
            out.append(sorted(band_left, key=base))
        if band_right:
            out.append(sorted(band_right, key=base))
        band_left.clear()
        band_right.clear()

    for l in lines:
        if full(l):
            flush()
            out.append([l])
        elif l["bbox"][0] < mid - 10:
            band_left.append(l)
        else:
            band_right.append(l)
    flush()
    return out


def passage_html(pages: list[pymupdf.Page], exclude: dict[int, list[tuple]]) -> str:
    """Reflowable HTML for a reading text spread over `pages`, skipping question regions
    in `exclude[page_index_in_list]`."""
    body_fam = _body_family(pages)
    paras: list[dict] = []
    for pi, page in enumerate(pages):
        H = page.rect.height
        lines = []
        for b in page.get_text("dict")["blocks"]:
            if b["type"] != 0:
                continue
            for line in b["lines"]:
                bb = line["bbox"]
                txt = "".join(s["text"] for s in line["spans"]).strip()
                if not txt or txt in HEADER_TEXTS or bb[1] > H - 45:
                    continue
                if re.fullmatch(r"[–-]\s*\d+\s*[–-]", txt):
                    continue
                if any(inside(bb, r) for r in exclude.get(pi, [])):
                    continue
                lines.append(line)
        for col in _reading_order(page, lines):
            left = min(l["bbox"][0] for l in col)
            right = max(l["bbox"][2] for l in col)
            for line in col:
                spans = [s for s in line["spans"] if s["text"]]
                size = max(s["size"] for s in spans)
                fam = font_family(max(spans, key=lambda s: len(s["text"]))["font"])
                h = ""
                all_bold = True
                for s in spans:
                    t = html.escape(s["text"])
                    if not t:
                        continue
                    bold = "Bold" in s["font"] or bool(s["flags"] & 16)
                    if t.strip() and not bold:
                        all_bold = False
                    if ("Italic" in s["font"] or s["flags"] & 2) and t.strip():
                        t = f"<i>{t}</i>"
                    if bold and t.strip():
                        t = f"<b>{t}</b>"
                    h += t
                h = re.sub(r"</i><i>|</b><b>", "", h).strip()
                plain = re.sub(r"<[^>]+>", "", h)
                x0, x1 = line["bbox"][0], line["bbox"][2]
                if size >= 13:
                    kind = "h"
                elif all_bold and len(plain) < 60:
                    kind = "h4"
                    h = plain
                elif size < 9.6 or fam != body_fam:
                    kind = "note"
                else:
                    kind = "p"
                prev = paras[-1] if paras else None
                indent = 4 < x0 - left < 40
                right_aligned = x0 - left > 40 and right - x1 < 8 and len(plain) < 70
                new = (
                    prev is None
                    or prev["kind"] != kind
                    or kind in ("h", "h4")
                    or indent
                    or right_aligned
                    or prev.get("author")
                    or (prev["short"] and re.search(r"[.:?!”\"]$", prev["html"]))
                )
                short = right - x1 > 25
                if new:
                    paras.append(dict(kind=kind, html=h, short=short, author=right_aligned))
                else:
                    prev["html"] = join_lines(prev["html"], h)
                    prev["short"] = short
    out = []
    for p in paras:
        if p["kind"] == "h":
            out.append(f"<h3>{p['html']}</h3>")
        elif p["kind"] == "h4":
            out.append(f"<h4>{p['html']}</h4>")
        elif p.get("author"):
            out.append(f'<p class="author">{p["html"]}</p>')
        elif p["kind"] == "note":
            out.append(f'<p class="note">{p["html"]}</p>')
        else:
            out.append(f"<p>{p['html']}</p>")
    return "".join(out).replace("\xad", "")


def _body_family(pages: list[pymupdf.Page]) -> str:
    from collections import Counter

    c = Counter()
    for p in pages:
        for b in p.get_text("dict")["blocks"]:
            for l in b.get("lines", []):
                for s in l["spans"]:
                    c[font_family(s["font"])] += len(s["text"])
    return c.most_common(1)[0][0]
