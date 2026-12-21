---
name: diagram
effort: medium
description: >-
  Use when something must be drawn as a checked figure, not Mermaid: page layout, B-tree, lock
  timeline, ER, benchmark chart, architecture, sequence. SVG + PNG. Triggers: "도식화해줘",
  "그림으로 그려줘", "책에 넣을 그림", "시퀀스 다이어그램", "draw this as a figure".
license: MIT
metadata:
  version: "1.0.0"
scenarios:
  - "draw the InnoDB 16KB page layout for chapter 9 as a figure"
  - "diagram a web request: browser, API, Redis cache, Postgres on a miss"
  - "plot the five before/after runs of this query as a figure for the book"
  - "두 세션이 같은 행을 갱신할 때 잠금 대기를 그림으로 그려줘"
  - "클러스터드 인덱스와 보조 인덱스 구조 도식화해줘, 머메이드 말고"
  - "이 결제 흐름을 시퀀스 다이어그램으로 그려서 공유할 수 있게 해줘"
compatibility:
  optional:
    - think-tool
  remote_mcp_note: >-
    think-tool이 있으면 그림으로 그릴지 표로 둘지, 어떤 유형이 그 한 가지 주장을 보여주는지 판단할 때 씁니다.
---

## Standing Mandates

- ALWAYS decide figure or table first. A figure only when the point is spatial (where bytes sit, what points to what), hierarchical, temporal across two or more actors, or a quantitative comparison; parallel attributes (options, pros/cons, conditions) go in a markdown table; the one exception is a picture slot (e.g. a deck's) where a table cannot go.
- NEVER join options, pros/cons or a set of conditions/attributes with arrows: an arrow means order or cause.
- ALWAYS place everything yourself: the IR names every cell, row and column. Layout is the argument - entry at the left or top, the thing to notice where the eye lands. The checker refuses; it never moves anything.
- ALWAYS run `check`, apply every repair line it prints, then `figure`. A refused figure writes nothing and leaves the last good pair as it was.
- ALWAYS Read the PNG that `figure` wrote and judge it: overlap, legibility, does it show the one thing the caption claims. At most 3 rounds, then report what is still wrong.
- ALWAYS give every fact drawn (a size, an offset, a default, a lock behaviour) a source, or `[확인 필요]`, in the IR's `note`.
- ALWAYS take the colours from the document the figure goes into, before choosing any: pass its theme (step 2); NEVER write a fixed hex for a figure role when a theme exists.
- NEVER hand over Mermaid or ASCII art as a book or document figure, or a figure whose PNG you did not view - the Postgres book shipped hand-drawn SVGs nobody checked, and the MySQL drafts 01-09 shipped with zero figures. (Mermaid inline in a design doc or PR stays fine.)
- Goal: a figure a reader understands at book width in one look, with its `.json` source next to it and nothing in it the check or your eyes found wrong.

# Diagram

Turns a typed JSON IR into a checked, self-contained SVG (NanumGothic subset embedded, no script,
no external reference) plus a 2x PNG, sized for a 146 mm book page.

**Not for** system design or ADRs (`develop:architecture-designer` decides; this skill draws);
parallel attributes (a markdown table, unless it must fill a picture slot where a table cannot go); join
pictures (a table of rows, not a Venn diagram).

## Process

1. **Figure or table** - per the first mandate. Write the one sentence the figure must show; it becomes the caption.
   **Gate:** if the point is parallel attributes (the same fields compared across items), stop here. End the run by recommending a markdown table and name its columns; write no IR and no figure, and skip the remaining steps. Use the `Table:` line of the Output Template. One exception: the figure must fill a picture slot (e.g. a deck's) where a table cannot go - then go on to step 2, comparison row.
2. **Pick the type** and write the reason it fits the one sentence from step 1 (`Type: <type> because <reason>`)

   | The point | type | IR reference |
   |-----------|------|--------------|
   | components, data paths, steps, states | `architecture` `dataflow` `workflow` `lifecycle` | `references/diagram-ir.md` |
   | one request over time | `sequence` | `references/diagram-ir.md` |
   | where bytes sit: page layout, row + undo record, version chain | `layout` | `references/figures.md` |
   | index pages, B-tree, clustered + secondary index, execution plan | `tree` | `references/figures.md` |
   | two or more sessions: locks, waits, deadlock | `timeline` | `references/figures.md` |
   | tables and their relations | `er` | `references/figures.md` |
   | measured numbers: repeated runs, before/after | `chart` | `references/figures.md` |
   | comparison in a picture slot only (step 1): 2-4 options, pros/cons, conditions | `layout` (`schematic`, one strip per option, cells are attributes, no `pointers`/`marks`) | `references/figures.md` |

   There is no table or comparison type, and `layout` is a partial fit: no header row, columns do not line up, and the unclaimed strips take a gradient that reads as a rank, so `claim` the chosen option and make it the caption. Over the strip limit, or in a frame narrower than about 384 pt or too short for the strips (`--fit` with the real frame), there is no comparison figure: `check`'s "use fewer cells / split the figure" lines are not repairs to apply. Do not split the options; end with the `Table:` line and say why no figure was drawn (also when the host cannot take a table). Other limits: `references/figures.md` § layout.

   ```json
   {"type": "layout", "title": "캐시 쓰기 방식 비교", "scale": "schematic", "lang": "ko", "claim": ["wb"],
    "strips": [
     {"id": "wt", "label": "라이트스루", "cells": [{"id": "wt1", "label": "쓰기 지연 높음"}, {"id": "wt2", "label": "일관성 강함"}, {"id": "wt3", "label": "유실 없음"}]},
     {"id": "wb", "label": "라이트백", "cells": [{"id": "wb1", "label": "쓰기 지연 낮음"}, {"id": "wb2", "label": "일관성 약함"}, {"id": "wb3", "label": "장애 시 유실"}]},
     {"id": "wa", "label": "어라운드", "cells": [{"id": "wa1", "label": "쓰기 지연 높음"}, {"id": "wa2", "label": "일관성 강함"}, {"id": "wa3", "label": "첫 읽기 미스"}]}
    ],
    "note": "caption: 쓰기 지연이 낮은 쪽은 라이트백뿐이다 - illustrative [확인 필요]"}
   ```

   **Colour - the document's tone first.** Before any colour, read the stylesheet or theme of the book, deck or page the figure goes into and name its tone (paper, ink, accent); with no values to read, ask for them or mark them `[확인 필요]` in `note` and point `--theme` at the document's file or CSS; never write a stand-in hex of your own, for a token or a role. Pass the document's values as a theme by one route; the meaning roles (lanes, cause, wait, release, ramp, claim) are then mapped onto it:
   - the IR's `"theme"` field: an inline object `{"light": {ink, paper, muted, accent, hues: [...]}, "dark": {...}}`, `dark` optional
   - `--theme <file>` on `check`, `figure` and `render`: that JSON, or a `.css` file whose `:root{--bg --fg --muted --box --line --accent --hue-1..n}` is read (dark half from `@media (prefers-color-scheme: dark)` or `[data-theme=dark]`); it wins over the IR field

   A theme that fails the contrast guard is refused, the failing pair named (`ink #8a867f on paper #f4f1ea is 3.21:1, needs 4.5:1`, a fictional example); fix the token, nothing is written. With no theme the colours are today's default, byte for byte. Detail: `references/figures.md`.

3. **Write the IR** as `fig-N-M.json`. Korean labels are fine; keep labels short and put detail and sources in `note`.
   IR option `"lang": "ko"` drops the English halves of the layout and chart stamps and uses the Korean default legend names (동기, 비동기, 데이터, 실패); static figure only, the interactive HTML `render` keeps English legend names; default unchanged.
   Book figures set `"lang":"ko"`: title, labels and legend in Korean (identifiers as written); the title is the caption text after 그림 N-M, and a `ko` title with no Hangul is refused.
4. **Check** - `node scripts/diagram.mjs check fig-N-M.json`. It measures every label with the embedded font and refuses overflow, overlap, a line through a box or over a label, clipping, a label that would be cut, text under 7.5 pt at book width, a character the font lacks, and each type's own misleading cases (sizes that do not add up, keys out of order, a wait no lock explains, a bar axis not from 0, a value missing from its source). Apply every repair; re-check until `ok`. `--fit WxH[pt|in]` (default pt, `check` and `figure` only, not `render`) checks and reports the smallest text pt in that frame instead of book width; under 7.5 pt is an error, except that a grid type that misses 7.5 pt in the frame is re-laid out once on a compact grid (same text size, labels wrapped), and that result is used only if it then passes; otherwise the check fails as before. A `layout`, `timeline` or `chart` under 9.0 pt in the frame is likewise re-laid out once at the frame's width (the canvas is 640 px, 600 px for a chart, otherwise) and drawn that way by `figure --fit`. `check --fit` also prints how much of the frame the figure fills; under 50% is a warning, not a failure: change the figure's shape (a wider or taller type) or put the page on another archetype.
5. **Draw** - `node scripts/diagram.mjs figure fig-N-M.json fig-N-M` writes `fig-N-M.svg` and `fig-N-M.png` (`--theme <file>` here and on `check` when the document gave a file). Exit 3 means no Chrome-family browser was found: the SVG is written, set `CHROME=<path>` for the PNG.
6. **View** - Read `fig-N-M.png`. Fix the IR and repeat 4-6, at most 3 rounds; after that, report what is still wrong instead of calling it done.
7. **Ship** `.json` + `.svg` + `.png` together; the `.json` is what the next edit starts from.

For a system someone will explore on screen (hover, light/dark), `render fig.json fig.html` writes interactive HTML for the grid and sequence types.

Known limit: the font is an embedded `@font-face`. Browsers and the book's PDF render use it; non-browser SVG renderers (librsvg, Inkscape, macOS QuickLook) may ignore it - the PNG is the copy for those.

## Output Template

```
Figure: fig-9-2 - <the one claim it shows, used as the caption>
Type: <type> because <reason>, e.g. layout because the point is where bytes sit (schematic, stamped 축척 아님)
Files: fig-9-2.json · fig-9-2.svg (NN KB) · fig-9-2.png (W x H, 2x)
Check: ok in round N of 3 - repairs applied: <list, or none>
Viewed: <what the PNG shows; anything still wrong>
Sources: <URL per fact> · [확인 필요]: <items, or none>
Markdown: ![<caption>](fig-9-2.svg)
```

Parallel attributes (step 1 gate) - the run ends with this line instead:

```
Table: recommended - columns <col, col, ...> (no figure, no IR)
```

## What Claude Does / What You Do

| Claude | You |
|--------|-----|
| Decides figure or table, picks the type, writes and places the IR | Say what the figure must show and where it goes |
| Takes the document's colours as a theme (IR field, `--theme`) before any role colour | Point to the stylesheet or theme file the figure belongs to |
| Runs check and figure, reads the PNG, fixes it in up to 3 rounds | Judge whether the claim is the one you meant |
| Cites a source or marks `[확인 필요]` for every fact drawn | Settle the `[확인 필요]` items |

## Related Skills

- `develop:architecture-designer` - decides the system design and writes the ADRs; its opened, shared or printed figures are drawn here
- `write:tech-book` - the first consumer: chapter figures as `fig-N-M.svg` / `.png` embedded in the PDF
