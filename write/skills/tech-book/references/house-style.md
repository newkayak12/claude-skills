# House style — Korean technical book

The copyedit target at stage 6, and the formats every stage writes. Spelling and loanwords:
`../writer-verification/references/korean-spelling.md` (국립국어원 rules) — use it, don't restate it.

## toc.md chapter block

```
## N장 <title>
goal: <one line — what the reader can do after this chapter>
requires: <earlier chapter numbers, e.g. 1, 3 — or none>
entry: <what the reader can already explain or do>
exit: <one observable performance newly possible after this chapter>
misconception: <a plausible prior model or shortcut that this chapter corrects>
example-step: <the change to the running example and why it is needed>
evidence: <what the reader produces, predicts, diagnoses, or decides>
length: <character budget; default 25000–35000>
anchor: <analogy candidates to the anchor, e.g. "MySQL InnoDB 버퍼 풀 ↔ shared_buffers">
sme: <plugin:skill from skill-routing.md, or none — [확인 필요]>
```

`requires:` names only lower numbers. A chapter that needs a later one is out of order — move it.

## Chapter skeleton

A chapter reads like a published book: topic headings, the learning sequence as an order and not as headings. In order:

1. `# N장 <title>`, then the **실습 환경** box (below).
2. Opening paragraphs, no heading, no code: a concrete situation the reader cannot yet handle and the cost of guessing; the 3–5 observable learning goals and the prior model's failure are dissolved into this prose and the first section (each goal is still taught, exercised, and tested).
3. `## N.M <topic>` sections, one idea each, with `### N.M <concept>` (or plain `###`) concepts: the smallest causal model, then decision → expected result → observed result → interpretation (one meaningful variable at a time), then a counterexample or failure the reader explains; close every analogy and rule of thumb. The first use of a term is `한글 용어(English)`, after that the `glossary.md` form only. A running-example chapter's `### 장 끝 상태` is the last `###` of the last `## N.M` section. In-section exercises are `### 직접 해보기 N-K: <what to do>`.
4. `## 직접 해보기` — a different case, success evidence, and verification method; do not reveal the solution path.
5. `## 이 장에서 다루지 않은 것` — the one place for limits and hedges.
6. `## 부록: 실습 준비` — setup/fixture scripts over 5 lines (code 1-A, …).
7. `## 풀이와 정리` (this heading, verbatim; the reader check cuts here) — compact decision rule and evidence for the exercises, then retrieval prompts that reconnect the learning goals and next chapter. Answers live only here.
8. `## 참고 자료` — the `[^id]: <document title, section>` footnote definitions, at most 2 distinct `[^id]` definitions per `## N.M` (the same id may be marked again; a repeat does not count). URLs and capture dates go in `sources-NN.md` in the book dir (never rendered), header `| id | 제목 | URL | 수집일 |`.

Banned headings: 문제 장면, 학습 목표, 기존 모델과 실패, 작동 모델, 따라 하는 예제, 경계와 실패 진단, 스스로 적용하기, 답안과 정리 — no heading may read any of these.

Sources: no parenthetical source in body or caption (don't write `(OSTEP 4장)`). A sourced fact carries a footnote mark `[^id]`; the renderer prints numbered notes at the chapter end. An observed claim names its code in prose ("코드 1-4의 결과에서…"). No `(관찰: …)` / `(관찰일 …)` tag in a body sentence.

Body rules: no code before the first concept explanation; setup/fixture scripts over 5 lines go to `## 부록: 실습 준비`, the body keeps a pointer of at most 2 lines ("실습 데이터는 장 끝 부록: 실습 준비의 코드 1-A를 실행해 만듭니다"); code under a concept is at most 8 lines; a paragraph is at most 5 lines (about 200 characters at 39 characters per line); no hedging in body ("이 장이 재지 않습니다") — limits go in `## 이 장에서 다루지 않은 것`.

## 실습 환경 box

```
> **실습 환경**
> 엔진/런타임: <name version>[^id]
> 이미지/OS: <image or OS>
> 관찰일: <date>
```

Once per chapter, directly after `# N장`, one item per line, versions sourced by footnote; this is the only place a version is stated. It is neither an anchor box nor a callout (counts against neither limit). Version, date, and environment appear nowhere else in body sentences or captions; capture dates live in `sources-NN.md`.

## Anchor box

```
> **<anchor name>에서는** <how the reader already knows this>
> **<subject name>에서는** <the concept>
> **이 비유가 깨지는 지점:** <where the mapping stops holding>
```

≤ 2 per chapter, only where the analogy carries the concept. The anchor name is the chapter's (`concepts/NN.md`), else brief.md's; the subject name is brief.md's — never copied
from an example. The break line is required; a box
without it fails review.

## Review file

Each stage-4 check has one writer for `review/NN-rK-<check>.md` (fact, epistemic, writer, reader; reader sub-agents
return text to it); the runner merges them into `review/NN-rK.md`. `counts:` closes every check and closure file.

- 🔴 a wrong fact or behaviour; a default or version-dependent behaviour that differs from the brief's version docs; a lab that fails or prints other than observed; a required element missing; a learning
  goal not reachable from chapters 1..N; a teaching element (`teaching-elements.md`) missing without a `해당 없음`
  reason.
- 🟡 a reader is misled, blocked, or must guess; an unsourced claim; an exercise whose answer the task text
  gives away; padding (`teaching-elements.md`); a `###` concept with neither a figure nor a slot table (D5, 표 N-M); under 1 figure per 3,000 body characters;
  a figure that repeats the body text; figure smallest text under 9.0 pt by `diagram.mjs check fig.json --fit 414x359pt`;
  a third anchor box; a parenthetical source in body or caption; an observation tag, environment, version, or date in a body sentence or caption (belongs in the 실습 환경 box or `sources-NN.md`); a caption over one line; a banned heading; code before the first concept; setup over 5 lines in the body; a paragraph over 5 lines; a hedge outside `이 장에서 다루지 않은 것`; a draft over its `length:` budget; a reader stall.
- 🟡 rhythm, source and figure-grammar breaks: fewer than 1 of 3 code blocks with an in-block result; a result with under 3 sentences; a `## N.M` with no closing conclusion or box; no non-code element in about 5,000 body characters; a shell wrapper in the body; more than 2 distinct `[^id]` definitions in one `## N.M` (a repeated mark of the same id does not count again); a URL or capture date in the body or a footnote (belongs in `sources-NN.md`); a footnote definition with more than title and section; no annotated figure in the chapter; box-only figures over half; an English figure title or label text; a diagram-judged-as-table slot not renumbered.
- 🟢 polish — style without a reader cost is 🟢, including concept code over 8 lines.
- One line per finding: `- 🔴 [section/code id] original → fix — evidence`. A finding offers ONE fix. Closure and
  confirmation lines start `- ✔` and carry no severity mark; `- ✔` lines are not counted in `counts:` (only distinct severity lines after merge). The last line is `counts: 🔴 a 🟡 b 🟢 c`.
- Merge: same location + same cause = one finding at the highest severity. When merged findings carry different fixes,
  the runner picks one in the merged file and writes why, before the reviser starts. Merged counts are distinct.
- Round ≥ 2: each re-run check reads the diff since its last round, its own open findings, and — in a stopping round —
  the upstream diff (pinned sha → `final/N-1.md`). The diff scopes reading only.
- `review/NN-rK-resolution.md` quotes the new text per finding. A sentence the reviser adds or takes from a reviewer is
  labelled observed / sourced / `[확인 필요]`, as drafter text is, in the body form above (observed sentences point to their code in prose, sourced ones carry a `[^id]` footnote with its `참고 자료` definition). Growth is capped at 15% per round, not counting
  lines that add a missing required element (each listed by finding); over the cap the reviser cuts before handing back.
- `review/NN-closure.md` (cap only; closure is not a 4th round, it is re-checked in this file): the closure pass applies each open finding whose fix is one sourced or observed
  sentence; a known-false sentence (🔴, or 🟡 the fact check marked wrong) is fixed or cut. The pass lists its hunks in
  the last resolution file; a fresh re-checker alone writes this file, covers every closure hunk, cuts included, ends
  with `counts:`, adds no finding outside its hunks; a rejected fix is reverted and its sentence cut or replaced by
  `[확인 필요: …]` (never in final/).

## Callouts

`> **노트**` extra detail · `> **주의**` a mistake readers make · `> **팁**` a shortcut. At most one per section; the anchor box is not a callout.
The renderer also styles `> **실습 환경**`, `> **정리**` / `> **정의**`, and the anchor box (first bold word `…에서는`); `lab` and `key` boxes follow the same first-bold-word rule. 실습 환경, 정리/정의 and anchor boxes are not callouts and do not count against the limit.

## Rhythm

- No code → result → two-sentence repetition in a row. Vary the unit: a table, a box, a figure, a counterexample.
- At least 1 of every 3 code blocks shows its result as an in-block comment (`// 결과` in code, `-- 결과` in SQL) instead of a separate output block. A separate output block keeps the `코드 N-M의 관찰 결과` caption; the in-block comment needs none.
- Each shown result gets at least 3 sentences: why it came out so, and what it means for the reader.
- Each `## N.M` ends with a bold one-line conclusion or a `> **정리**` / `> **정의**` box (not a callout).
- At least 1 non-code element (table, box, figure) per about 4 pages — about 5,000 body characters.
- Shell wrappers (`docker exec … mysql -e`) appear only in `## 부록: 실습 준비`; the body prints the statement itself.

## Figures, tables, code

- Numbered per chapter: `그림 N-M`, `표 N-M`, `코드 N-M` — a caption is its own paragraph starting with that label
  (the PDF styles it as a caption); above a table or code block, below a figure.
- Slot: one `write:diagram` figure per `###` concept (self-contained SVG + PNG, its `check` must pass). A figure must not repeat the body. Tables stay tables.
- Density: at least 1 figure per 3 pages — about 3,000 body characters.
  Estimate: B5 text, 10.5 pt, about 1,290 characters per full page, less with code and headings.
- Size: `diagram.mjs check fig.json --fit 414x359pt` must print smallest text at least 9.0 pt (`write:diagram`'s own 7.5 pt floor is unchanged). A figure is at most 60% of a page tall; the canvas width equals the print width.
- Grammar: at least 1 annotated figure per chapter (an IR with a `pointers`/`marks` entry onto a cell holding code text or a memory/byte slot: `layout`, `tree`, `timeline`); box-only figures (`architecture`, `dataflow`, `workflow`, `lifecycle`, `er` without such an annotation) are at most half of the chapter's figures.
- A concept whose diagram is judged a table takes a markdown table in the `표 N-M` sequence instead. It fills that slot and counts as a non-code element, not toward figure density. Renumber the later `그림` labels so they stay contiguous, and fix their in-text references.
- Figure text is Korean: title, labels, legend (identifiers such as `B+Tree` stay as written). The IR sets `"lang":"ko"`; the title is Korean, never English, and is the caption text after `그림 N-M` (the check refuses a `ko` title without Hangul).
- A figure image is a file in `final/` named `fig-N-M.svg` or `.png`, referenced `![설명](fig-N-M.svg)` on its own
  line, with the `그림 N-M …` caption paragraph below. A missing image, or one not on its own line,
  makes render exit 3.
- An expected-output block directly under its code takes the caption `코드 N-M의 관찰 결과` and no other text. A result shown as an in-block `// 결과` comment needs no such block (see Rhythm).
- A caption is one line: label + what it shows (`그림 1-2 버퍼 풀의 페이지 교체`), at most one footnote mark. No source text, version, date, or environment — the version lives in the 실습 환경 box. A block not run here keeps the suffix `— 이 환경에서 실행하지 않음`.
- `예제 N-M`: one claim, at most 8 lines, output as comments in the block, caption above; allowed alongside the larger labs.

## Page and type (book.pdf, `scripts/render-pdf.mjs`)

- Fonts: NanumGothic 400/700 for text, NanumGothicCoding for code — bundled in `../assets/fonts/` with their SIL OFL
  1.1 notices. Ship the TTFs unmodified (no subsetting or renaming; OFL reserves the Nanum names).
- Page B5 182×257mm, body 10.5pt, line-height 1.7, left-aligned (`word-break: keep-all`), page number bottom centre.
- Each chapter starts with a chapter cover page (`N장`, the title, its `N.M` list); the text begins on the next page. The book cover shows brief.md's first `#` heading; a contents page follows it, listing chapters and N.M sections.
- Running header on text pages: book title top left, chapter title top right; none on the book cover, contents, or chapter cover.
- Labels `그림|표|코드|예제 N-M` are coloured, one colour per kind. Boxes are styled by their first bold word (see Callouts).
- A code or output block whose longest line is wider than the page column (Hangul counts as 2 columns) prints as `wide`: smaller font (floor 7.5 pt), no wrapping. Keep output lines short anyway.
- An image is capped at 126 mm tall (60% of the text height); the canvas width equals the print width (146 mm).
- The converter reads only what this file defines: headings, paragraphs, lists (one nesting level), pipe tables,
  `>` boxes (one item per line), fenced code (``` or ~~~), inline code/bold/italic/links, images on their own line,
  footnotes (`[^id]` refs numbered by first reference; `[^id]: text` definitions printed as a numbered list at the chapter end). Anything else renders as plain text.
- Render exits 3 on a missing image, a footnote ref without a definition, or a definition never referenced.

## Register and terms

- One register per book, set in brief.md (합니다체 or 해요체) — never mixed within a book.
- `glossary.md`: `한글 | English | 첫 등장 장 | 한 줄 정의`. Stage 6a writes `glossary-delta-NN.md` per chapter; 6b merges
  them once — the lowest real first use wins.
- Numbers, versions, defaults: sourced by a `[^id]` footnote whose `참고 자료` definition names document title and section only (URL and capture date go to `sources-NN.md`);
  drafts may write `[확인 필요: …]`, final/ never does.
