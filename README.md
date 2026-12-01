# HP·kul – öva inför högskoleprovet

A mobile-first, fully self-contained web app for practising for Högskoleprovet using
real past tests published by UHR on [studera.nu](https://www.studera.nu/hogskoleprov/om/forbereda/tidigare/).
No backend: content is static files and all progress lives in the browser (localStorage),
with export/import for backups.

Live: https://ss73.github.io/hpquiz/ (deployed by `.github/workflows/pages.yml` on every push to `main`).

## Features

- **Practice (Öva)** – pick any mix of ORD, LÄS, MEK, XYZ, KVA, NOG and DTK, choose how many questions,
  optional *tidspress* (per-question countdown based on the official recommended section times).
  Questions you haven't seen or got wrong come first; LÄS/DTK questions sharing a text stay together.
- **Test simulation (Prov)** – a whole test (4 passes, with breaks) or a single pass under real time limits,
  answer sheet overview, flagging, the full booklet, auto-submit when time runs out, pause/resume (survives reload).
  Results are converted to the 0.0–2.0 scale with *that test's own* normering table, compared to the mean and
  shown as a percentile.
- **Gamification** – XP and levels with titles, combos (×1.5/×2/×3), daily goal ring, streaks with
  streak freezes, 26 achievements, daily challenge (same 10 questions for everyone that day),
  confetti/sounds/haptics, *Ordkamp* (60-second synonym game built from all ORD items).
- **Felbanken** – every miss goes into a Leitner spaced-repetition deck (1/3/7/14/30 days).
- **Profile** – activity heatmap, score trend, accuracy and pace per section vs. recommended pace.
- Dark mode, offline support (service worker), installable as a PWA (“Lägg till på hemskärmen”).

## Running

```bash
npm install
npm run dev        # http://localhost:5317
npm run build      # static site in dist/ – host anywhere (relative paths)
```

## Content pipeline

`public/content/` is generated from the official PDFs. To rebuild or add tests:

```bash
python3 -m venv tools/.venv && tools/.venv/bin/pip install -r tools/requirements.txt
python3 tools/download.py                      # PDFs -> tools/.cache/ (curl)
tools/.venv/bin/python tools/build_content.py  # all tests, or pass test ids to rebuild some
```

`tools/manifest.json` lists each test: pass PDFs (number + verbal/kvant), the answer key and the
three normering tables. The builder (`build_content.py` + `textify.py`):

1. finds every bold question number and the region each question occupies,
2. converts all questions (every section, DTK included) to **HTML text** (bold/italic, super-/subscripts,
   MEK blanks) split into stem and options. Lines that need 2-D layout (fractions, roots, stretchy brackets)
   and geometry figures/graphs (also DTK's small in-question charts, e.g. pie-chart options) become small **inline SVGs** generated from the PDF's own vector paths and
   character positions (MathType glyphs are mapped to Unicode; black is drawn with `currentColor`, so they
   follow dark mode),
3. turns LÄS texts into reflowable HTML (column-aware reading order, paragraphs, headings, de-hyphenation),
4. keeps only the **DTK diagram pages** as images (16-level grayscale, lossless WebP; landscape pages rotated). Question-only
   pages are not rendered; a question page is kept only if part of the diagram (e.g. a key) is printed above its questions.
   Renders are cached in `tools/.cache/<test>/render/`, so rebuilds after text-only changes take ~20 s instead of ~5 min,
5. parses the answer key and normering tables, and extracts ORD items for Ordkamp.

Output: `public/content/index.json` (structure, answers, normering), `public/content/<test>/text.json`
(question HTML) and DTK page images.

**LÄS is local only.** The reading passages are third-party copyrighted texts, so the LÄS passages and
questions are written to `public/content/<test>/las.json`, which is git-ignored. A local build (`npm run dev`,
or `npm run build` from a working copy that has run the pipeline) includes LÄS; the public site, built by CI
from git, does not. The app hides LÄS everywhere when `las.json` is missing, and verbal test passes then
consist of ORD + MEK only (20 questions, 11 minutes, verbal score scaled from 40 to 80). The build fails loudly if a question can't be located;
questions it can't split into stem/options fall back to one SVG of the whole region (currently none). A missing glyph in one booklet is patched via `MISSING_LETTERS` in `build_content.py`.

Currently covers the 11 tests from March 2022 to October 2026 (1 540 questions, all as text; 90 DTK diagram page images).
Older tests (2013–2021) use more varied file names and multiple versions per pass; add them to the
manifest one at a time and check the build output.

## Notes

- ELF (English reading) isn't published by UHR, so verbal passes have 30 questions/33 minutes and verbal
  scores are scaled from 60 to 80 raw points – an estimate.
- The test material is © its rights holders and published by UHR for practice. The reading texts (LÄS)
  are not published by this repo or its site; see *LÄS is local only* above.
