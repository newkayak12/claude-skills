---
name: manage
effort: high
description: >-
  Use when writing a developer portfolio: "포트폴리오 쓰자", "포트폴리오 작업하자", "피드백 돌려줘",
  "순서 바꾸자", "스냅샷 찍고". The whole writing flow — material, write, feedback, deck —
  keeping versions, corrections and settled decisions.
scenarios:
  - "Let's keep working on my portfolio deck — run feedback on the skeleton and fix what it finds."
  - "Swap the two pages of the search block and fix every page reference."
  - "That's wrong, the retry policy was theirs, not mine — record it."
  - "포트폴리오 작업 이어서 하자. 피드백 돌리고 고쳐줘"
  - "검색 블록 두 장 순서 바꾸고 쪽 번호 다 맞춰줘"
  - "스냅샷 찍고 portfolio-deck.mdx에 반영해서 check까지만 해줘"
compatibility:
  required:
    - node 18+ (stdlib only) for scripts/manage.mjs
  optional:
    - noah MCP (noah_collect) — the user's corrections are sent there too when it is connected
  remote_mcp_note: >-
    noah가 없으면 정정은 글감 파일과 docs/확정사실.md에만 남고, 그 사실을 한 번 알립니다.
---

# Portfolio Manage — the portfolio writing flow, material to a reviewed deck

The user's one entry for writing a portfolio, first draft to final deck; it runs the other portfolio
skills as its steps. **Not for** a one-off review of someone else's document (`feedback`) or a deck
that is not a portfolio (`deck-builder`).

Engine, run from the workspace root: `node ${CLAUDE_PLUGIN_ROOT}/skills/manage/scripts/manage.mjs <cmd>`
(`layout`, `scaffold`, `selection`, `snapshot` (`--stable`), `renumber`, `verify`, `sync`, `verify-build`, `compare`,
`claims`, `settle`, `intake`, `step`, `chapter-review`, `round`, `round-check`, `questions`, `keep-render`, `roles`; one JSON object each). A real run's mismatch becomes a fixture test.

## Workspace

```
CLAUDE.md               the guide every session loads: these names, `scaffold` first
portfolio-skeleton.md   the portfolio design: every wording change starts here (`version: vX.Y.Z` on top)
portfolio-deck.mdx      its build source (output: build/deck.pptx)
resume-skeleton.md      the resume design; resume-deck.mdx its build source
template/               template.pptx, resume template (.docx), NOTES.md, analysis.md (step 5), next-render.md (step 7)
deck.catalog.md         slot ids and character budgets — regenerated only
build/                  deck.pptx, deck.pdf, resume.docx, resume.pdf, pages/ — regenerated
snapshot/               skeleton-vX.Y.Z/, deck/deck-vX.Y.Z/, scores/, render/deck-vX.Y.Z/ (pages/, 검토.md), README.md;
                        rounds/round-NN/ = one round's record
stable/                 YYYY-MM-DD-skeleton-vX.Y.Z/ frozen baseline; never edited
style/                  문체.md 표기규칙.md 레이아웃.md 이력서-서식.md — fixed rules
consensus/ decisions/   debate transcripts kept unedited; decisions `NN-<topic>.md`
analysis/ feedback/     raw archive (read-only); `feedback` reviews
sources/                material/<id>/ items, or a ledger NN_프로젝트/A1….md; 선정.md (step 2 — the one place an exclusion lives)
docs/확정사실.md        settled facts, corrections; `## 서술 기준` and `## 구조` lines no check raises again — read before any work
docs/확인할-것.md       questions a round could not settle (`questions`)
_archive/               old plans and deck backups, moved here, never deleted
```

These names are the contract: a new file takes its name from this tree; older names are `legacy`,
renamed by `scaffold` (`references/workspace.md`). Page headings: `## N <title>` or `## N쪽 · <title>`, one per page
(appendix too). A `# ` heading bounds a block that moves with its pages. History lines stay as written.

## Process

Nine steps, in order; a round may start again at 2 or 4; 9 once the deck is done.
Steps 1-7 run as one harness-shaped pass, n times (n from the user, default 2): plan the round
→ criteria per step (`step`) → do → check (a command, else a judge that is not the actor) → gate
(`step`) → `round`, over the whole deck. `feedback` runs every round after step 7 from the main
context, `intake` takes its findings; the loop stops at `round`'s `continue: false`.
A step that could not run is `skipped` with its reason, never pass (`rounds.md`).

**The round's record** (`round` writes `snapshot/rounds/round-NN/`; `references/workspace.md`): noah gives its verdict every round in `noah.md`, apart from the panel.
Every edit in `report.md` carries its source (feedback priority | panel | noah), the evidence file and the reason; a
finding not used says why; "사용자가 정할 구조" lists what only the user decides. Run `round-check --round N` before
reporting. Each unsettled question goes to `questions --add --text … --page N`; `questions --read`
returns the answered ones: do not ask again. A baseline is frozen with `snapshot --stable --note …`.

**Which gates block.** Structure only: the order of pages and what goes in or out (step 2's table, step 3's
blocks, a step 4 order or page-count change). It is asked, answered by the user, else noah, else the
proposal (`answered_by`), and is the only wait. Everything else (wording, fixes from feedback, the deck
source, the snapshot) goes ahead on the proposal, reported under "기본값으로 정한 것". A round always builds:
`sync`, `deck-builder build`, `verify-build`; render only when the user says.

0. **Open, every session, unasked.** `scaffold` (renames old names, creates what is missing, never overwrites), then `layout` (its `warnings` and `scripts`: propose each post-build script's `deck.mdx`/resume line),
   `docs/확정사실.md`, `questions --read`, the "맞춰야 할 것" table. A stray root file is moved to `_archive/` once the user agrees.
1. **Collect.** New material → run `material` from the workspace root. Evidence order: `sources/` → the
   user's analysis notes they point to → the user. Search before asking; ask only what only the user can
   answer; everything else stays `[확인 필요: …]`.
2. **Select.** Before any page is written, one row per **grade-A** item in `sources/선정.md`: 글감 · 쓰임
   (`본문` | `부록` | `제외`) · 쪽 · 이유 · 대표 (the item's `> 장면:` line, in the material's words; the 이유
   says first what it shows about how the person judges). B and C items are not rows: they support the page
   their A item leads (`selection` flags one). An A item still in `noScene` goes back to material 1b first.
   Read the user's values (noah, else `확정사실.md`) before scoring. **Chapters first, then leads**
   (`references/principles.md` § Chapters). A weak scene goes to 부록, never 제외 (`selection` flags it). The
   surplus of a chapter goes to 부록, never 제외 by the writer; which ones lead is one question (`questions --add`).
   Picked by signal (§ Composition), each item scored on four questions in its 이유 (§ Select detail). A
   number that reads badly is written `안 씀: <figure>` and shown nowhere (`claims` flags it). An item that
   answers none is `제외`; 부록 items pass the same bar. A held-back number never moves an item out of the
   body by itself; a scene that is an open question is selected on its latest 정정. The body is for chapters
   with a measured result (`selection` flags a project with none: it goes to 부록); a project with no result
   yet, design documents, scope analyses and systems built without use go to 부록, never dropped; keep the 부록
   at least as many pages as the last deck's. Propose the table (structure: asked). Mark each item `material log
   --id <id> --note "선정: <쓰임>" --status selected|excluded --later-step manage`. An exclusion lives only
   here, not in `확정사실.md`. `selection` reads the table back; its `fact_only` results are carried into
   their item first (`material update`). Where 확정사실 lines differ, the later date wins, never asked.
3. **Draft.** A new skeleton or a new project's chapters → write from the `본문`/`부록` items only: one
   project as why → the user's role and decision → result; strengths chosen from the evidence.
   **Roles first:** `roles` checks `template/roles.md` (page kind → `@sK`; from `history` (earlier decks' use), else catalog and notes in `basis`, reason where it differs; `references/principles.md` § Draft detail "Roles"); only `over` and `unmatched` go to the user once, answer in `확정사실.md`; every page heading then names its archetype, `## N쪽 · @sK · 제목` (without it `sync` and `verify-build` match nothing).
   **The session only coordinates; one chapter at a time, closed before the next.** A new writing subagent (Read/Edit/Write only) gets that chapter's items, `확정사실.md` and the roles table and writes its cover, pages and results page; `claims` runs on it; a new reviewer subagent gets only that chapter, its cited items, `확정사실.md` and
   the rubric (`판정기준.md`, else § Composition) and returns findings, one per line starting with an ID (R1…), or `없음`.
   Record each review: `chapter-review --round N --chapter K [--pages A-B] --mode subagent|single-context --findings <file>` (`--pages` on the first review only; refuses chapter K+1 before K closes and a fourth review; self-review is `single-context`).
   A fix goes to a new writing subagent with the findings, never a continued one. A chapter closes with no findings or after three reviews; the
   first review walks every rubric rule against every page; later ones check the edits only. A whole-review finding on a closed chapter: edit it, then `chapter-review … --reopen` (one re-review of the edits, once per chapter per round).
   Third-review findings are listed, not edited, under `## 남은 검수`; `docs/확인할-것.md` holds only facts the user alone knows; a grade, title or placement the material settles is decided and written, never asked
   (`references/principles.md` § Chapters, § Draft detail). Assemble after the last chapter, then a separate agent reviews the
   whole once for what spans chapters; `step` refuses step 3 after a failed step 2 and until every page is in a closed chapter unchanged since its review. Each page that carries a figure or a reason cites its items on one line under its heading, `글감: <id>, <id>`; a reason the item does not give is written `[확인 필요: …]`, never filled in, and the marker stays in the skeleton only (the deck source drops the unconfirmed part, footnote or cell).
   The draft ends with `claims`: each problem fixed (a `제외` item's lines go) or left `[확인 필요]`; a `no_figure`
   page gets the result the reader needs. Every project cover uses the same cover archetype, carries period, role and team (covers, `no_figure`: § Draft detail), and cites its chapter's items. A written
   item is marked `material log --id <id> --note "skeleton <N>쪽" --status written --later-step manage`
   (ledger: `material ledger-log --item <NN_프로젝트/A1>`; the ledger is never moved or rewritten).
4. **Revise, from several viewpoints.** `claims` first (each problem is an edit; `본인 확인` stays),
   then recruiter/engineer (`feedback`, `pattern`) → interviewer (`mock-interview` question-list
   mode) → the user's own bar (noah), each viewpoint's findings through `settle`. `snapshot` before
   the round's first edit (`--kind skeleton|deck|resume`); carried wording passes `확정사실.md`, `선정.md`;
   an order change is one `renumber`; the align table stays at the end of portfolio-skeleton.
   Rules and the order of each: `references/revise.md`.
5. **Template.** Once per template (again when it changes): `deck-builder catalog`, then
   `scaffold` copies its Palette, Type and Voice into `template/analysis.md`; add the style rules the
   pages must keep (spacing, alignment, emphasis — only what the template shows), the safe area (the margins nothing crosses) and the figure colours. Every figure is
   drawn with `write:diagram`, never hand-written SVG, in the `## 그림 색` colours.
6. **Deck.** Carry portfolio-skeleton into portfolio-deck.mdx: `sync` lists each skeleton slot missing or
   different and each slot dropped (`deck_only`: `!drop` or delete it), `sync --write` carries them; against `deck.catalog.md` budgets and
   `template/analysis.md` (the deck source is written by one agent, checked by another), then `deck-builder` `check`
   and `claims --file portfolio-deck.mdx` (each slide cites in its comment: `## @s3 2쪽 · 글감: <id>`). Fine style changes go through the template's run formats, never by hand in the pptx.
   `snapshot --kind deck` only when asked (the note names its skeleton). A deck fix that changes a fact or sentence goes to the skeleton first, then `sync`.
7. **Build, render, review.** Build, then `verify-build`. `render` only when the user says; a render that
   lists `overlap`, `edge` or `clip` is not a finished round — fix the layout, render again. After a render run
   `render-review` (deck, resume) in an agent other than the deck source's writer (`keep-render`). A problem seen there or in PowerPoint goes into `template/next-render.md` (쪽 · 칸 · 증상 · 확인 · 적용), all applied before
   the next render; fixed at once only when the user says. A frame the deck cannot
   move is fixed in the template only on the user's word (`template-edit.md`).
8. **Feedback on the deck.** `feedback` on the rendered PDF with the material and 확정사실 in reach, saved to `feedback/YYYY-MM-DD.md` with its fix table. Each finding goes back to material: a claim
   the deck cannot defend → its item's `gaps.md`; a result the user restores → `result.md` (`본인 확인`).
   The next round starts at 2 (selection changed) or 4 (wording).
9. **Resume.** `resume-skeleton.md` (the template's section order, facts from portfolio-skeleton
   only; items picked per `references/principles.md` § Resume) → `resume-deck.mdx` → `claims --file resume-deck.mdx` → `resume-builder` (into the user's
   template, render when told, fit by `over_lines`) → `render-review` (step 7).
   The user's material never goes to git: the engine refuses a workspace git would carry.

Always, portfolio and resume alike:
- **Safe area, readable.** Nothing crosses the margins (`layout`'s `safe_area`) or touches another box; type and
  spacing stay the template's, one idea per line, no lone last word; cut text, never shrink type.
- **In the user's voice.** Read `style/문체.md` and `style/표기규칙.md` before any rewrite; every sentence written into a
  skeleton or deck source goes through `write:like-me` (samples: `style/문체.md`'s paragraphs and what the user wrote
  alone, never AI-edited text); then `claims`. A resume follows `style/이력서-서식.md`.
- **No traces.** Deliverables carry no AI or tool trace.
- **Corrections.** When the user corrects a fact, in the same turn: append to the material file
  `## 정정 — 본인 확인 YYYY-MM-DD` with their words verbatim; add one line to `확정사실.md`;
  `noah_collect` the words when noah is connected. The user's word beats the record.
- **Did it read better.** After a round's edits, score the snapshot and the new skeleton with the same rubric, then
  `compare` (`lost_ground` = worse). **A vague answer** ("바꾸고"): do the shared part, hold the rest, say so.

## Output Template

```
[결론 한 줄 — 무엇을 바꿨고 무엇이 남았나] (단계 N · skeleton vA → vB)

바꾼 것
- N쪽 칸: "현재 문구" → "바뀐 문구" (한 줄씩)

기본값으로 정한 것 (다르면 말씀해 주세요)
- …

정하실 것
1. 본인만 답할 수 있는 것만

이번 라운드 <나아짐 | 나빠짐 | 섞임 | 그대로> — 항목: 이전 → 지금 (떨어진 항목은 이전 문구도)
확인한 것 (템플릿·원재료를 고쳤으면: 백업 위치, check 결과)

claims: 문제 <n> (종류별 n) · 본인 확인 <n> · 덱에 없는 성과 <n>
renumber/verify: <changes, warnings, problems | 안 함> · sync: <빠진 n · 다른 n> · deck check: <warnings | 안 함> · build: <함> · verify-build: <빠진 문구·각주·그림 파일 n> · render: <함 | 안 함>
라운드: <n>회 중 <k>회 · 종료 <stop_reason> · 게이트 gap <n> (건너뛴 단계: 이유) · 패널 <4인 | 단일> · 심사 <subagent | in-context>
기록: round-NN/ · round-check 문제 <n> · noah 판정 <값> · 열린 질문 <n> · 기준본 <stable 폴더 | 없음>
```

Korean, conclusion first, plain headings, no bold runs, no invented names or labels; a number says what it counts.
Not built → the built files are older. A remark read one way → say the reading, ask. Held is said as held.

## What Claude Does / What You Do

| Claude | You |
|---|---|
| Runs the other portfolio skills as steps | Hand over material; answer what only you know |
| Proposes the selection table | Approve what goes in and what each item leads with |
| Snapshots, renumbers in one pass | Approve structure changes |
| Runs a whole round | Correct facts; say when to render |

## Related Skills

- `material` — step 1; `feedback`, `pattern`, `rewrite`, `mock-interview` — steps 4, 8; `write:like-me`
- `deck-builder` — steps 5-7; `resume-builder` — step 9; `render-review` — step 7, resume render;
  `write:diagram`; `job-application-workflow`; `references/principles.md`
