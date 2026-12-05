# Generating the art a deck needs

A picture slot with no source is where the pipeline breaks. Everything else in a deck is
text a model can write, and then someone still has to go make a diagram by hand. Write
the art as an `.svg` and it becomes source like the rest of the deck — diffable,
regenerable, reviewable.

```markdown
pic1: assets/latency.svg
```

**The pptx never carries the SVG — only a PNG.** A deck has to look the same in
PowerPoint, Keynote, Google Slides and a PDF export, and SVG does not: older PowerPoint
renders nothing for it. So the vector file stays in your source tree and the package gets
raster. The build asserts this, and `.emf`, `.wmf`, `.pdf` and friends are refused outright
with a note to export them to PNG first — `.svg` is the one vector format converted on the
way in.

At build the SVG is rasterized to a PNG sized for its frame and embedded. It is cached by
content hash in `.deckcache/`, so the same SVG always yields the same bytes and repeated
builds do not re-render. This is the one step that needs the renderer at **build** time;
`check` reports an error if an SVG is used and nothing can rasterize it.

## Two rules make it merge with the reference

`check` enforces both: it names any hex in the SVG that is far from every color the
template uses, and warns when the art's aspect would make the build crop it.

**Write it in the template's colors.** `catalog` prints a Palette section — the theme
slots and the colors the slides actually use. Use those hexes, not ones that merely look
close. The reference supplies the design; the generated source supplies only the content.
A filled box — panel, bar, tag, table cell — takes one of the tints the Palette lists (lighter
60% or 80%). Emphasis — a risk, a failure, a key number — takes the slides' own most-used accent or
bold, never a loud colour the slides use once or not at all: a template that uses `#FF0000` once
does not want red bars or red labels (blind bench 2026-11-19: red and yellow fills read harsh;
user 2026-11-20: "도식내 빨간글자 존나 조화롭지 못하네"). `check` warns on loud text, lines or boxes.

**Author it at the frame's exact pt size.** `catalog` gives it per picture slot
(`author at 441×248 pt`). Use those numbers as the SVG's `width`, `height` and `viewBox`,
and then `font-size="16"` in the art is the same 16pt as the body text beside it — the
catalog's Type section lists the sizes and families the template really uses. Matching the
frame also means nothing is cropped; miss the aspect ratio and `check` warns before you
see a trimmed diagram in the PDF. A figure whose smallest text is under 7.5pt at its frame fails
`check`; `check` is the gate. write:diagram will also refuse it at draw time once its `--fit WxH`
(the slot's w/h in pt, e.g. `--fit 441x248`) and `"lang": "ko"` IR field (no English stamps or legend
words on a Korean deck) are available; until then draw at the frame's size by hand and let `check` decide.

```svg
<svg xmlns="http://www.w3.org/2000/svg" width="441" height="248" viewBox="0 0 441 248">
  <rect width="441" height="248" fill="#FBFAF7"/>
  <rect x="24" y="40" width="300" height="26" fill="#10243F"/>
  <text x="332" y="60" font-family="Verdana" font-size="16" fill="#10243F">42분</text>
  <text x="24" y="200" font-family="Verdana" font-size="13" fill="#6B7785">배포 1건 소요 시간</text>
</svg>
```

## Why not a chart slot

A chart's series values live in an embedded xlsx plus a cached copy in the chart XML, and
writing both consistently is a larger job than this engine does. `catalog` lists chart
slots and `build` leaves them at the template's numbers. Generating an SVG into a picture
slot is the way to put new numbers on a slide.

## Choosing a form

| What the figure shows | Form |
|---|---|
| before / after | paired bars, or a two-column contrast |
| a sequence over time | a timeline or a sequence diagram |
| a distribution or a count | a chart |
| a choice among options | a comparison table, the chosen row marked |
| a structure | boxes and arrows |

List every figure's form by page before drawing. When more than half of a deck's figures are
box-and-arrow, redraw the ones another form says better (user, 2026-11-22: "도식화가 천편일률적이다
(다른 방향으로 표현할 수 있었을텐데)"). Pages of the same role — each chapter's results page — never
share one layout of forms: bench17 opened all four results pages with the same single stat card and
judges read them as one template. Each results page takes its form from that chapter's own result:
a before/after, a ratio, a timeline of what was caught, a count against its total.

## Redrawing a figure (SKILL.md step 3b)

Then run `check` and read every `figure text ~Npt` warning: generated art is this skill's own
output, so that warning is not a judgment call. Redraw the figure until `check` shows it no more
— fewer words per label, wider boxes, or the figure split in two (user, 2026-11-19:
"스킬을 갈고 닦는 건데"). Shorten words, never facts: before redrawing, list what the figure says —
each step, number, name, lane, column, warning and its marks (①②③) — and after, tick each one off
in the new figure; a fact with no room moves into the slide's text or `notes:`, it is not dropped.
A new figure has no old copy to compare: in a `manage` workspace run `manage.mjs claims --file
portfolio-deck.mdx` after drawing — it reads each slide's .svg text with its cited items, and every
`not_in_material` figure is fixed to the material's number or taken out (a sandbox build drew Jira 14
for 15 and 3 tables for 11, 2026-11-22).
Keep a copy of each figure before redrawing it, and after, run `deck.py facts --deck deck.mdx
--before <copy> --after <assets/x.svg>`: it lists every word of the old figure found nowhere in the
new one or its slide's text and notes. Put each back, or move it to text or `notes:`, until it
prints none, or report why a listed word was no fact (blind bench 2026-11-20: a merged bullet lost
"콜백·재시도" though the redraw's own list called it kept).
`notes:` never reach the page. A fact a reader of the PDF needs — a step's sub-line, a metric to
watch, a state the figure shows ("송신·수신 모두 운영 중") — stays on the slide: in the figure at a
smaller weight, its own title inside the figure (caption slots are dropped, except an attachment's `[ 내용 ]` and the template's own pictures), or the panel's text. `notes:` take only what a presenter would say
aloud on top (blind bench 2026-11-20: page 7's step sub-lines and metric line moved to notes read
as dropped to both judges).
Then look at the rendered page: no label may touch or cross its box's edge (`check` warns on one
within 1pt of it) (blind bench 2026-11-19:
the first redraw read better on 32 of 36 judgments but every loss was a dropped step, lane or
warning, and one label clipped). `render` does not raise text: its `!` lines (`figure text …pt at the
built frame`) send the figure back here.
