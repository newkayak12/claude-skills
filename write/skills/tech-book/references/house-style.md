# House style — Korean technical book

The copyedit target at stage 6, and the formats every stage writes. Spelling and loanwords:
`../writer-verification/references/korean-spelling.md` (국립국어원 rules) — use it, don't restate it.
Prose style: `practical-book-style.md`, read at stages 3 and 6a; this file's caps and formats win over it.

## toc.md chapter block

```
## N장 <title>
goal: <one line — what the reader can do after this chapter, naming its 1–2 core concepts (what its exit tests; chapter 1: the subject's foundation structure)>
requires: <earlier chapter numbers, e.g. 1, 3 — or none>
entry: <what the reader can already explain or do>
exit: <one observable performance newly possible after this chapter, using only those core concepts>
misconception: <a plausible prior model or shortcut that this chapter corrects>
example-step: <the change to the running example and why it is needed>
evidence: <what the reader produces, predicts, diagnoses, or decides about those core concepts>
length: <character budget sized to the core concepts; at most 35000>
anchor: <analogy candidates to the anchor, e.g. "MySQL InnoDB 버퍼 풀 ↔ shared_buffers"; if the anchor is code, also the one piece of code every experiment runs, e.g. a JPA query method>
sme: <plugin:skill from skill-routing.md, or none — [확인 필요]>
```

`requires:` names only lower numbers. A chapter that needs a later one is out of order — move it; one with more than 2 core concepts is split, but chapter 1 groups the parts of the book subject's foundation structure (e.g. B+Tree and the clustered index on it) into its 1–2, and only an application on top (e.g. covering or composite index, selectivity) moves out. A surplus concept goes to the chapter that owns it; if none does, the toc gains a chapter or the concept goes to `이 장에서 다루지 않은 것`, a choice the user approves with the toc (a one-chapter toc too). Chapter 1 is its opening scene (e.g. a slow API → the anchor method → the SQL it issues) leading into that structure, with experiments that show it, at least one with its printed result (a non-code subject: a shown case outcome), never zero; the scene opens in prose, its code and logs printed under `## 1.1` after the first concept.

## Chapter skeleton

A chapter reads like a published book: topic headings, the learning sequence as an order and not as headings. In order:

1. `# N장 <title>`, then the **실습 환경** box (below).
2. Opening paragraphs, no heading, no code: a concrete situation the reader cannot yet handle and the cost of guessing; the 3–5 observable learning goals, all about the core concepts, and the prior model's failure are dissolved into this prose and the first section (each goal is still taught, exercised, and tested).
3. `## N.M <topic>` sections, one idea each, each a part of a core concept (another chapter's concept gets one sentence where the reader meets it, ending "N장에서"), with `### N.M <concept>` (or plain `###`) headings only when the idea has two or more concepts, each with its own definition and observation: the smallest causal model, then decision → observed result → interpretation (one meaningful variable at a time; code anchor: each experiment includes the SQL the chapter's one anchor method issues, and compares and interprets variations against it), then a counterexample or failure the reader explains; close every analogy and rule of thumb. Minimum per concept: a definition, an example, and one observation (printed output or sourced fact) — not a seventh teaching element; the chapter's core claim (about a core concept) also rests on at least one measured value from outside `EXPLAIN` / `EXPLAIN ANALYZE` output that would differ if the claim were false (e.g. buffer-pool read requests; code outside databases: a printed result; a non-code subject: a shown case outcome). No qualitative comparison dressed as a formula: an equation appears only when every term is defined with consistent units and the relation is sourced or observed; else prose. The first use of a term is `한글 용어(English)`, after that the `glossary.md` form only; each term also gets a one-line definition at its first use; a long referent (a call and its SQL) is spelled out in full once, then short-named; two sentences in a row neither spell it out in full again nor repeat the same sentence pattern (같은 문형), and a short name or a pronoun with one clear antecedent is allowed. A running-example chapter's `### 장 끝 상태` is the last `###` of the last `## N.M` section. In-section exercises are `### 직접 해보기 N-K: <what to do>`.
4. `## 직접 해보기` — a different case, success evidence, and verification method; do not reveal the solution path.
5. `## 이 장에서 다루지 않은 것` — the one place for limits and hedges. A chapter body has at most 4 references to later chapters, counted in the text before this heading, code blocks excluded: every form (`N장에서`, `N장 M절`, `N.M절`; `N장 N.M절` is one) and every repeat counts, earlier chapters are not capped. The rest go here, one line each with its chapter number, no preview of the content.
6. `## 부록: 실습 준비` — setup/fixture scripts over 5 lines (code 1-A, …) and the way back to `장 끝 상태`, all as commands the reader runs, with a reader-facing name wherever one is needed.
7. `## 풀이와 정리` (this heading, verbatim; the reader check cuts here) — compact decision rule and evidence for the exercises, then retrieval prompts that reconnect the learning goals and next chapter. Answers live only here.
8. `## 참고 자료` — the `[^id]: <document title, section>` footnote definitions (for source code the document alone; the file's path and function go to `sources-NN.md`), at most 2 distinct `[^id]` definitions per `## N.M` (the same id may be marked again; a repeat does not count; a definition may name several sections of one document; an id first marked in an earlier `## N.M` and marked again later does not count for the later section). URLs and capture dates go in `sources-NN.md` in the book dir (never rendered), header `| id | 제목 | URL | 수집일 |`.

Banned headings: 문제 장면, 학습 목표, 기존 모델과 실패, 작동 모델, 따라 하는 예제, 경계와 실패 진단, 스스로 적용하기, 답안과 정리 — no heading may read any of these.

Sources: no parenthetical source in body or caption (don't write `(OSTEP 4장)`). A sourced fact carries a footnote mark `[^id]`; the renderer prints numbered notes at the chapter end. An observed claim names its code in prose ("코드 1-4의 결과에서…"). No `(관찰: …)` / `(관찰일 …)` tag in a body sentence.

Body rules: no code before the first concept explanation; setup/fixture scripts over 5 lines go to `## 부록: 실습 준비`, the body keeps a pointer of at most 2 lines ("실습 데이터는 장 끝 부록: 실습 준비의 코드 1-A를 실행해 만듭니다"); code under a concept is at most 8 lines; a paragraph is at most 5 lines (about 200 characters at 39 characters per line; count the source paragraph's characters, Latin letters, digits and code spans 1 each, dropping footnote markers `[^id]`; a `>` box line is not a paragraph, each `>` item counts on its own against 5 lines); a hedge about the chapter's limits ("이 장이 재지 않습니다") stays out of the body — limits go in `## 이 장에서 다루지 않은 것` (hedge rate and nesting: practical-book-style "적용 규칙"). A fix that scopes a claim to what was observed ("이 데이터에서", "이 서버에서") is a scope, not a hedge and stays in the body; a vague hedge ("~일 수 있습니다" with no condition) goes to that section. A patch-version footnote's source is that patch's release notes page ("<product> Release Notes, Changes in <x.y.z>"), the observed `VERSION()` beside it in the box.

## 실습 환경 box

```
> **실습 환경**
> 엔진/런타임: <name version>[^id]
> 이미지/OS: <image or OS>
```

Once per chapter, directly after `# N장`, one item per line, versions sourced by footnote; this is the only place a version is stated. It is neither an anchor box nor a callout (counts against neither limit). The observation date goes to `status-NN.md`, capture dates to `sources-NN.md`.

## Anchor box

```
> **<anchor name>에서는** <how the reader already knows this>
> **<subject name>에서는** <the concept>
> **이 비유가 깨지는 지점:** <where the mapping stops holding>
```

≤ 2 per chapter (when an analogy is warranted: practical-book-style "적용 규칙"). The anchor name is the chapter's (`concepts/NN.md`), else brief.md's; the subject name is brief.md's — never copied
from an example. The break line is required; a box
without it fails review.

## Review file

Each stage-4 check has one writer for `review/NN-rK-<check>.md` (fact, epistemic, writer, reader; blind reader sub-agents
write `review/NN-rK-reader-answers/Tn.md`, the reader writer reads them); the runner merges them into `review/NN-rK.md`. `counts:` closes every check and closure file.

- 🔴 a wrong fact or behaviour; a default or version-dependent behaviour that differs from the brief's version docs; a lab that fails or prints other than observed; a required element missing; a learning
  goal not reachable from chapters 1..N; a teaching element (`teaching-elements.md`) missing without a `해당 없음`
  reason in `status-NN.md`.
- 🟡 a reader is misled, blocked, or must guess; an unsourced claim; an exercise whose answer the task text
  gives away; padding (`teaching-elements.md`); a concept with neither a figure nor a slot table (D5, 표 N-M); under 1 figure per 3,000 body characters;
  a figure that repeats the body text; figure smallest text under 9.0 pt by `diagram.mjs check fig.json --fit 414x359pt`;
  a third anchor box; a parenthetical source in body or caption; an observation tag, environment, version, or date in a body sentence or caption (belongs in the 실습 환경 box or `sources-NN.md`, an observation date in `status-NN.md`); a caption over one line; a banned heading; code before the first concept; setup over 5 lines in the body; a paragraph over 5 lines; a hedge outside `이 장에서 다루지 않은 것`; a draft over its `length:` budget; a reader stall.
- 🟡 rhythm, source and figure-grammar breaks: fewer than 1 of 3 code blocks with an in-block result; a result with under 3 sentences; a `## N.M` with no grounded recommendation (Rhythm); no non-code element in about 5,000 body characters; a shell wrapper in the body; more than 2 distinct `[^id]` definitions in one `## N.M` (a repeated mark of the same id does not count again); a URL or capture date in the body or a footnote (belongs in `sources-NN.md`); a footnote definition with more than title and section; no annotated figure in the chapter; box-only figures over half; an English figure title or label text; a diagram-judged-as-table slot not renumbered.
- 🟡 depth and referent breaks: a 'why this number' mechanism (what a count/estimate is made of) with no source and no printed observation — fix: remove it or move it to `## 이 장에서 다루지 않은 것`; a `표/그림/코드/예제 N-M` reference that points at another thing than the one labelled (a 표 reference to a list, a 코드 number of another block); a concept under the minimum; a formula with mixed or undefined units, or a qualitative comparison written as one; an `exit:`/`evidence:` concept from toc.md not taught in the chapter (`[exit] <concept> not taught`); alt text with tool jargon; a figure value absent from the body and the chapter's printed lab output (🔴 if it contradicts them).
- 🟡 style list (writer-verification's inline pass checks it; the Stage 5 revision check merges the one-sentence runs): (a) no paragraph opens with a parenthetical code reference `(코드 N-x)`: drop it when the code is just before, otherwise move the reference into the sentence; a repeat is 🟡. (b) No consecutive one-sentence paragraphs: merge claim, evidence and conclusion into one paragraph.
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
- Stage 4 rules. Files: the brief names the real file `review/NN-rK-<check>.md` of that round, never a placeholder.
  Chapter 1 has no N-1: labs start from an empty state, check files write `N-1: none (chapter 1)`, the stopping-round pin rule does not apply. Chapter 1 waits for no `final/` file and its stopping round counts at once; chapter N ≥ 2's stage 6a starts only after `final/N-1.md` exists.
  - Reader cut: N ends at the heading line `## 풀이와 정리` (not a body mention of those words); append the `## 참고 자료` footnote definitions so refs resolve.
  - Ids: each finding keeps its id (check letter + number, e.g. F3) from its first round. A later round writes `- ✔ F3 closed`,
    `- ✔ F3 closed wrongly-fixed → new 🟡 F3'` plus its own counted line `- 🟡 F3' …` (✔ lines are not counted, so the reopened finding must have its own severity line), `- ✔ F3 (checked, no finding)` for a verified changed sentence, or carries it open; an ignored 🟢 is carried.
    A merged finding (same location + cause from two checks) keeps the first check's id in `review/NN-rK.md` and lists the other check's id beside it.
  - Reader tests: in round 1 a separate test picker — neither the drafter, the reader-check writer, nor a blind reader — writes ≤ 5 tests (goal, claimed level, region = the cut's heading span it exercises) to `review/NN-r1-reader-tests.json`; blind readers see only the test text and the cut.
    Each blind reader writes its answer to `review/NN-rK-reader-answers/Tn.md` (n = test id); the reader-check writer reads those files, never a relayed summary. The runner checks one file per test exists before the reader check runs; a missing file is a process finding. The reader-check writer starts only after every blind reader has reported complete with its answer file present; an early start is a process finding.
  - Reader rerun, round ≥ 2: the reader check re-runs exactly the tests whose region the cut diff touched, whether or not it flagged 🔴🟡; every other test carries with a line in the reader file, `- ✔ T3 carried — region 4.2 unchanged in cut diff (diff <sha-a>..<sha-b>)` (✔ lines are not counted). The runner states the diff check. In a stopping-round re-check on `final/N-1.md`, "touched" = the upstream diff touches what a test relies on (1..N-1 by grep).
  - Printed values: the fact check lists every printed result value in the body (output blocks, in-block `-- 결과`, prose numbers citing a code) beside the same column's value in the lab rerun's full output (a column the body leaves out is not a difference); a difference is 🔴 (timing rule below still applies). Two different scenarios printing the same value are confirmed explicitly in the fact file (`- ✔ F? same value 822 in 코드 3-4 (6월) and 3-6 (12월) — rerun confirms`), else 🔴.
  - Discriminating: for each claim it checks, the fact or epistemic check asks whether the experiment would print something different if the claim were false. If it would not, the finding is 🔴 or 🟡 and its fix points to a discriminating observation (index order is not proven by `ORDER BY` output; use `EXPLAIN` `Extra`). A weak argument (circular, or from size alone) is 🟡, 🔴 if the claim is also false; its fix names evidence that would differ were the claim false, or cuts the claim.
  - Too-clean or outlier values (exactly half, round numbers, the same value across scenarios): the cause is confirmed by source or observation, or the example is replaced. '원인 불명' never passes, and no lesson is built on it.
  - Footnotes: the fact check quotes the sentence from the footnote's own page that states the claim, in the review file. A page that does not state it is 🟡; one that contradicts it is 🔴. A schema filter (`WHERE table_schema = …`) is required on every `information_schema` / `performance_schema` / system-table query, in the body and in labs.
  - Process: a reader test file or answer file missing, or the reader check not run for a touched region, is a process finding (below). The `[exit] <concept> not taught` finding: learning-design "Review evidence".
  - Timing: a run-varying timing whose sentence claims only the direction (which is faster) is not printed ≠ observed while the direction holds; digits from one run are allowed.
  - Merge tie-break for different fixes: (1) backed by an observation or official source, else (2) changes least text, else (3) the higher-severity check's; write the reason.
  - A process finding (rerun a check, a blind reader used tools) goes to the runner, not the reviser; the reviser skips it and the runner records the action in the next round's merged file.
  - A reviser or closure re-checker that cannot settle a fact from the draft and its own lab marks it back to the fact check of the next round (re-run even if fact flagged only 🟢); after the cap it goes to `status-NN.md` `## 남은 항목`.
- Stage 5 rules. Round 3 "closes by cutting" = the file's net character count does not grow; a hunk may add the words a required correction needs.
  The 15% cap counts characters (`wc -m` before/after), not bytes. An observation sentence added without a code/output change is not a lab change
  (no chain re-run); a changed code block, printed output, or lab script is. A pure rewording is labelled `reworded` (no new fact). A cause read off a log is
  `observed` only when the log line is printed in the chapter; else it needs a source or `[확인 필요]`.
  Closure re-check (`review/NN-closure.md`) covers the closure pass's hunks, or the round-3 reviser's hunks if no closure pass ran (then the file is still written, after round 3; with 0 open findings it is two lines: `없음`, then `counts: 🔴 0 🟡 0 🟢 0`); it re-runs labs whose code/output a hunk touched,
  and a hunk's dependency outside the draft (a figure still drawing removed content) is a finding on that file.
  Resume: a draft changed but no `review/NN-rK-resolution.md` → a fresh reviser writes it from the diff (labelled reconstructed), checks it against the merged findings, then continues;
  a lab dir with outputs but no `counts:` line in its check file → tear it down by name and re-run.
- Stage 6a roles. A second editor pass counts as edited: the diff re-checker neither drafted nor ran any edit pass. The editor checks and fixes, sentence by sentence, a sentence that does not parse (비문) or whose 이/그/해당 has no single antecedent (지시 불명), repeated sentence patterns and long referents spelled out in full, a lone concept `###`, section-end summaries (practical-book-style "적용 규칙"), every production trace (teaching-elements "Length"; 부록 and 참고 자료 included, never parked in status as open), a known-false 🟡 and a 🟡 whose fix is
  one local sentence (no structure, answer key, or tested-text change); other 🟡 → `status-NN.md`. The writer-verification pass runs inline in one agent (not the editor); the editor routes its 🟡
  by that rule (this route covers only the writer-verification pass's 🟡), the diff re-checker only reports, and the 6a runner writes `status-NN.md`. A 🟡 the diff re-checker raises on a meaning hunk (a rejected non-🔴 fix of one, and a rejected form fix, included) takes another route: a new editor agent (fresh: not the 6a editor, a drafter or the re-checker) fixes it and another fresh agent re-checks that hunk; rejected again → `status-NN.md` `## 남은 항목`, and a new editor agent restores the draft sentence (a known-false sentence or a production trace is cut or replaced, never restored or left open). The runner never reverts or edits directly. At the end of stage 6a, the status file records `docker ps -a --filter name=<slug>-` = 0 results; so does each review round's end (never prune). The diff re-checker covers every `fig-N-M.json` IR and image alt too, searches the whole `final/NN.md` for production traces (a diff hides unchanged lines), and records the hit count in its re-check file. A meaning hunk = answer key, sources, an IR hunk that changes a value, or any hunk outside the answer that narrows or broadens a claim.

## Callouts

`> **노트**` (use and length: practical-book-style "적용 규칙") · `> **주의**` a mistake readers make · `> **팁**` a shortcut. At most one per section; the anchor box is not a callout.
The renderer also styles `> **실습 환경**`, `> **정리**` / `> **정의**`, and the anchor box (first bold word `…에서는`); `lab` and `key` boxes follow the same first-bold-word rule. 실습 환경, 정리/정의 and anchor boxes are not callouts and do not count against the limit.

## Rhythm

- No code → result → two-sentence repetition in a row. Vary the unit: a table, a box, a figure, a counterexample.
- At least 1 of every 3 code blocks shows its result as an in-block comment (`// 결과` in code, `-- 결과` in SQL) instead of a separate output block. A separate output block keeps the `코드 N-M의 관찰 결과` caption; the in-block comment needs none.
- Each shown result in the body gets at least 3 of the sentences that follow code (practical-book-style "적용 규칙"): the observed value stated as fact first ("코드 1-4에서 3행이다", not "3행이어야 한다" or "~것 같다/~로 보인다"), why it came out so, and what it means for the reader; a result inside `## 풀이와 정리` needs 1, stated the same way.
- Each `## N.M` gives at least 1 working recommendation grounded in an observation (코드 N-M) or a source `[^id]` (rate: practical-book-style "적용 규칙"). A `> **정리**` / `> **정의**` box says only what the heading does not; a 정의 box holds a core definition (no section-end summary: practical-book-style "적용 규칙").
- At least 1 non-code element (table, box, figure) per about 4 pages — about 5,000 body characters.
- Shell wrappers appear only in `## 부록: 실습 준비`; the body prints the statement.

## Figures, tables, code

- Numbered per chapter: `그림 N-M`, `표 N-M`, `코드 N-M` — a caption is its own paragraph starting with that label
  (the PDF styles it as a caption); above a table or code block, below a figure.
- Slot: one `write:diagram` figure per concept (self-contained SVG + PNG, its `check` must pass). A figure must not repeat the body. Tables stay tables.
- Density: at least 1 figure per 3 pages — about 3,000 body characters.
  Estimate: B5 text, 10.5 pt, about 1,290 characters per full page, less with code and headings.
- Size: `diagram.mjs check fig.json --fit 414x359pt` must print smallest text at least 9.0 pt (`write:diagram`'s own 7.5 pt floor is unchanged). A chart still under 9.0 pt after diagram's own re-layout becomes a table (`표 N-M`, renumbered as for a slot judged a table) or gets a larger frame; it is never shipped under 9.0. A figure is at most 60% of a page tall; the canvas width equals the print width.
- Grammar: at least 1 annotated figure per chapter (a `layout` IR with a `pointers` or `marks` entry onto a cell holding code text or a memory/byte slot, or a `timeline` IR with a `waits` entry carrying `holder`/resume); box-only figures (`architecture`, `dataflow`, `workflow`, `lifecycle`, `er` without such an annotation) are at most half of the chapter's figures. An annotated figure reaches 9.0 pt only under `--fit 414x359pt` (without it the 640 px canvas prints 8.1 pt), so check it AND draw it with that same `--fit` frame (`diagram.mjs figure <ir> <out-base> --fit 414x359pt`), so the file is the layout the check measured.
- Alt text `![…]` is one reader sentence about what the figure shows, in the book's register — no tool jargon (IR, layout, pointers, marks, `--fit`, SVG, node/edge ids).
- Every value in a figure (labels, cells, axis, `note`) appears in the chapter body or a printed lab output of this chapter — no new number in a figure. A `[확인 필요]` in `note` is resolved in stage 6a like prose: sourced or dropped, the leftover to `status-NN.md`.
- `sequence` is neither annotated nor box-only: a temporal figure that counts toward density only.
- Figure density and the 5,000-character non-code rule count body characters = text before `## 부록: 실습 준비`, excluding code blocks (so the appendix, `## 풀이와 정리` and `## 참고 자료` are out).
- A concept whose diagram is judged a table takes a markdown table in the `표 N-M` sequence instead. It fills that slot and counts as a non-code element, not toward figure density. Renumber the later `그림` labels so they stay contiguous, and fix their in-text references.
- Figure text is Korean: title, labels, legend (identifiers such as `B+Tree` stay as written). The IR sets `"lang":"ko"`; the title is Korean, never English, and is the caption text after `그림 N-M` (the check refuses a `ko` title without Hangul).
- A figure image is a file in `final/` named `fig-N-M.svg` or `.png`, referenced `![설명](fig-N-M.svg)` on its own
  line, with the `그림 N-M …` caption paragraph below. A missing image, or one not on its own line,
  makes render exit 3.
- An expected-output block directly under its code takes the caption `코드 N-M의 관찰 결과` and no other text. Block or comment shows only the columns the judgment or final task needs (a diagnosis: also those the reader must rule out); a repeated comparison shows the changed columns plus any unchanged one the judgment rests on.
- A caption is one line: label + what it shows (`그림 1-2 버퍼 풀의 페이지 교체`), at most one footnote mark. No source text, version, date, or environment — the version lives in the 실습 환경 box. A block not run here keeps the suffix `— 이 환경에서 실행하지 않음`.
- `예제 N-M`: one claim, at most 8 lines, output as comments in the block, caption above; allowed alongside the larger labs.

## Page and type (book.pdf, `scripts/render-pdf.mjs`)

- Fonts: NanumGothic 400/700 for text, NanumGothicCoding for code — bundled in `../assets/fonts/` with their SIL OFL
  1.1 notices. Ship the TTFs unmodified (no subsetting or renaming; OFL reserves the Nanum names).
- Page B5 182×257mm, body 10.5pt, line-height 1.7, left-aligned (`word-break: keep-all`), page number bottom centre.
- Each chapter starts with a chapter cover page (`N장`, the title, its `N.M` list); the text begins on the next page. The book cover shows brief.md's first `#` heading; a contents page follows it, listing chapters and N.M sections.
- Running header on text pages: book title top left, chapter title top right; none on the book cover, contents, or chapter cover.
- Labels `그림|표|코드|예제 N-M` are coloured, one colour per kind. Boxes are styled by their first bold word (see Callouts).
- A code or output block whose longest line is wider than the page column (Hangul counts as 2 columns) prints as `wide`: smaller font, wraps at 7.5 pt (long lines break, `wide` keeps the page column). Keep output lines short anyway.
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
  drafts may write `[확인 필요: …]`, final/ never does (manuscript, image alt, `fig-*.json` IR incl. `note`).
