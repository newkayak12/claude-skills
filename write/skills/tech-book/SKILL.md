---
name: tech-book
effort: high
description: >-
  Use when a technical book or multi-chapter guide is written in stages: approved TOC, per-chapter review loop, PDF.
  Triggers on: "기술서적 써줘", "책 집필", "개념부터 심화까지 책으로", "책 목차→검수→퇴고로 가자", "write a tech book".
scenarios:
  - "Write a Postgres book for non-majors, explained through MySQL"
  - "Draft a MongoDB guide chapter by chapter, with a review loop before anything is final"
  - "비전공자용으로 Postgres 개념부터 심화까지 책 써줘, MySQL에 빗대서"
  - "소프트웨어 공학 책 목차부터 잡아줘"
  - "한 번에 쓰지 말고 목차 → 개념 → 검수 → 퇴고로 가자"
compatibility:
  optional:
    - think-tool          # prerequisite order in the TOC, choosing which analogy fits a concept
    - sequential-thinking # clustering concepts into chapters
  remote_mcp_note: >-
    think-tool이 있으면 목차의 선행 순서와 개념마다 어떤 비유가 맞는지 고를 때 씁니다. sequential-thinking은 개념을
    장으로 묶을 때 씁니다. Claude 설정 → MCP Servers에서 remote SSE 엔드포인트를 추가하세요.
---
## Standing Mandates

- NEVER write the book, or any chapter, in one pass from the request, and NEVER start stage 2 before the user approves
  `toc.md`. Reader level, order, and scope are decided by the TOC; a one-pass draft hardens them before anyone chose.
- NEVER state a version, default value, config name, limit, or benchmark without a source. Write
  `[확인 필요: <fact>]` instead. One wrong default discredits a reference book, and a non-major cannot catch it.
- ALWAYS close every analogy to the anchor (e.g. "MySQL에서는…") with where it breaks. A non-major carries an analogy
  past the point it holds; the break line is what stops them.
- NEVER let the agent that drafted a chapter review it. Review is a separate agent; its findings are applied, not argued.
- ALWAYS stop the review↔revise loop on distinct 🔴🟡 = 0 or after three rounds, and say which — a fourth round is polishing.
- NEVER run `write:like-me` without ≥ 2 samples the user wrote alone. like-me is the user's voice, not "like other
  books"; the default copyedit is `references/house-style.md` with `references/practical-book-style.md`.
- ALWAYS invoke each routed skill by name, visibly (`references/skill-routing.md`): without its SME skill a chapter
  repeats what a general model guesses. Not installed → read its `SKILL.md` from the repo, follow it, and say so. A
  sub-agent without the Skill tool does the same and writes `skill: <name> — read from SKILL.md (no Skill tool)` as the
  first line of its reply or its review/resolution/status file — never in a manuscript file (draft/NN.md, final/NN.md),
  which starts with `# N장`.

Goal: a non-major reads chapter N knowing only chapters 1..N-1 and the anchor; every fact is sourced or marked; the
book moves them from the brief's starting performance to its terminal performance with observable practice evidence;
the closing status recounts to the files on disk.

# Tech Book

Writes a book as files under `tmp/books/<slug>/`, ending in `book.pdf`; outside this repo, if `tmp/` isn't gitignored,
tell the user before writing. Resume stages 0–2 from the highest on disk, a chapter from its latest file, a check or
stage-6 step only if its file lacks `counts:` (tear down its labs by name; same pinned inputs).

**Not for:** a single document, design doc, or blog post (`write:prd`, `write:adr`, `write:plans`); reviewing existing text
(`write:writer-verification`); a voice rewrite (`write:like-me`); a spec from a conversation (`write:spec`).

## Process

0. **brief.md.** Reader level, anchor (what the reader knows), scope in/out, register, sources; starting performance,
   one observable terminal performance, the book's throughline, and a capstone with success criteria. One `think:grill` round
   with a recommended answer per question; unanswered → `[확인 필요: … / 추천: …]` in the brief. The first turn ends here.
1. **toc.md.** `think:untangle-thoughts` (Outline). One block per chapter in the `references/house-style.md` format:
   goal (naming 1–2 core concepts, what its `exit` tests; a third moves out — in chapter 1 the foundation structure's parts group into the 1–2 and only an application moves out), `requires:` (earlier chapters only, order checked with think-tool), `entry`, observable `exit`, plausible
   `misconception`, cumulative `example-step`, learning `evidence`, `length:` budget, anchor candidates and anchor code, and `sme:` (from
   `references/skill-routing.md`). Group chapters into parts only when each marks a capability threshold; trace every
   chapter exit to the terminal performance and capstone. Sweep it first: every unsourced version, default, limit gets
   `[확인 필요]`; list what you checked. Present it with one `think:grill` round. **Stop: no stage 2 until the user approves toc.md.**
2. **glossary.md + example-ledger.md + concepts/NN.md.** Once per book; sequential-thinking clusters within each chapter's approved 1–2 core concepts, think-tool picks
   analogies. Per concept: definition, prerequisite, analogy only where it carries the concept, with where it breaks, causal working model, misconception it
   corrects, one worked example, one boundary/counterexample, the transfer task and its expected evidence, `[확인 필요]`
   items. `knowledge:base-builder` / `knowledge:query` only when the user supplied sources.
3. **draft/NN.md.** `agents:dispatching-parallel-agents`, one agent per chapter, its `sme:` skill mounted. No worktree
   (`tmp/` is gitignored: a worktree strands the file); each writes only its own absolute path in `tmp/books/<slug>/`.
   The drafter reads `references/practical-book-style.md`.
   Follow the explanatory sequence in `references/learning-design.md`; every non-trivial chapter contains a reasoned
   worked example, the six elements of `references/teaching-elements.md` (counted there, readable,
   within `length:`), verification, and a compact answer key;
   `### 장 끝 상태` is the last `###` of the last `## N.M` section; order: `# N장` → one `> **실습 환경**` box → opening prose
   → `## N.M` topics → `## 직접 해보기` → `## 부록: 실습 준비` (before the cut) → `## 풀이와 정리` → `## 참고 자료`. Sources are
   footnotes `[^id]` defined under `## 참고 자료` (title + section only; URLs, capture dates and source-file paths go to `sources-NN.md` in the book dir, never rendered); versions live in the box, observation dates in `status-NN.md`,
   neither in body sentences or captions (house-style).
   Every concept gets a figure slot, ≥ 1 per 3 pages: an own-line image + one-line `그림 N-M` caption. A slot judged
   a table becomes a table in the `표 N-M` sequence, later `그림` numbers renumbered (house-style).
4. **review/NN-rK.md.** Four concurrent checks, never by the drafter, each to `review/NN-rK-<check>.md`, merged per
   house-style "Review file". Fact: official docs (or user sources) first, cited by URL in the review file, SME skill second — an
   SME-vs-docs conflict is 🔴, docs win; unreachable → web.archive.org copy (URL + capture date), else `[확인 필요]`; labs by
   the printed method from N-1's `rebuild-end-state.sh` in an empty dir (`references/lab-recipe.md`), printed ≠ observed
   is 🔴 — every printed value, compared one by one (house-style). Every setting the chapter mentions: this version's default, checked against that version's docs (the brief's
   version page, not current/latest), URL in the review file — e.g. MySQL 8.4 `innodb_adaptive_hash_index` default is OFF.
   `cognition:epistemic-reasoner`: analogies, absolute claims, 'why this number' explanations, and weak arguments — circular (the definition offered as its own evidence) or a structure claimed from size alone. It also asks whether each experiment is discriminating. `write:writer-verification` review mode,
   genre `doc`, its passes inline in the one check agent (required book structure is not a [shape] finding), plus a referent pass: each 표/그림/코드 number points at that actual thing. The same pass applies house-style's style list. `write:prd`'s `agents/reader-agent.md` (repo: `write/skills/prd/agents/reader-agent.md`; installed: `<write plugin>/skills/prd/agents/reader-agent.md`), blind (1..N-1 by grep, N cut before `풀이와 정리`): each learning goal at
   its highest claimed level, at most 5 tests per round picked by a separate test picker (house-style), taught, exercised, assessed; each teaching element present, and every concept its toc `exit:` needs (learning-design). The main
   session (stage-4 runner) spawns the blind transfer sub-agents; each writes its answer to `review/NN-rK-reader-answers/Tn.md`, which the reader-check writer reads; it starts only after every blind reader has reported complete (house-style); a
   sub-agent without the Skill tool follows the mandate above. Each check file pins N-1 by
   path + sha256; N's stopping round (zero or cap) counts only when pinned to `final/N-1.md` (learning-design). Chapter 1: `N-1: none (chapter 1)`.
   Cut, finding ids, reader-test carry, merge tie-break, process findings, routing back to fact: house-style "Review file".
5. **Revise draft/NN.md.** A fresh reviser closes every 🔴🟡, text first, then changed labs in one script, replacing
   before adding (≤ 15% growth per round, required elements exempt; house-style); the round-3 reviser closes by cutting. Back to 4; from round 2 only
   the checks that flagged 🔴🟡 re-run (🟢-only: no), except the reader check: it re-runs the tests whose region the cut diff touched, others carry with a one-line reason (house-style); reading the diff, but a lab, code, or output change re-runs the fact
   check's whole lab chain. Round 3 is the last full review round. After the round-3 reviser's cut, only if the round-3 review findings are still open, one closure pass applies
   one-sentence fixes or cuts (each known-false sentence fixed or cut), re-checked by a fresh agent in
   `review/NN-closure.md` (with no closure pass, it re-checks the round-3 reviser's hunks; house-style) — not a 4th round; open items go to `status-NN.md` `## 남은 항목`, never final/.
   `- ✔` lines are not counted in `counts:`; rebuild scripts run twice means two runs (learning-design). Growth counted in characters,
   what a lab change is, closure re-check scope, resume from a missing resolution: house-style "Review file".
6. **final/NN.md.** 6a per chapter: house-style copyedit, the editor also reading `references/practical-book-style.md` (the editor takes the register from brief.md; roles, which 🟡 the editor fixes, meaning hunks: house-style "Review file"), one `write:writer-verification` pass not by the editor,
   terms into `glossary-delta-NN.md`, `write:like-me` only with user samples, `write:diagram` draws every figure slot (SVG+PNG, IR `"lang":"ko"`, size check per house-style); no `[확인 필요]` and no production trace (teaching-elements "Length") reaches final/ (manuscript, image alt, `fig-*.json` IR incl. `note`) — each leftover `[확인 필요]` item moves to
   `status-NN.md` `## 남은 항목` (a trace is only recorded in `status-NN.md` / `sources-NN.md`, never as an open item) and its sentence is cut or rewritten from a source (a version goes to the 실습 환경 box with a
   footnote, or is dropped; captions stay one line, with only `코드 N-M의 관찰 결과` as marker; a block not run here keeps its caption '이 환경에서 실행하지 않음');
   an agent that neither drafted nor edited re-checks the draft→final diff, every `fig-N-M.json` IR and image alt included, and searches the whole `final/NN.md` for production traces, recording the hit count, itself classing hunks form or meaning
   (answer key, sources = meaning; a 🟡 the re-checker raises on a meaning hunk, or a rejected non-🔴 fix of one, goes to a new editor agent (fresh: not the 6a editor, a drafter or the re-checker), re-checked by another fresh agent; rejected again → `status-NN.md` `## 남은 항목` and a new editor agent restores the draft sentence (one holding a production trace is cut or replaced instead); the runner never reverts or edits directly). A 6a 🔴 is always fixed by the editor and
   re-checked in that diff, never deferred or parked in status: a rejected 🔴 fix is cut or replaced, not reverted to the false sentence; a known-false 🟡 likewise; the writer-verification pass's other 🟡 → `status-NN.md` (house-style "Review file"). At the end of 6a the status file records `docker ps -a --filter name=<slug>-` = 0. 6b, after every final: merge deltas, then the
   book-wide learning pass (`references/learning-design.md`), every `rebuild-end-state.sh` replayed in order.
7. **book.pdf.** `node scripts/render-pdf.mjs tmp/books/<slug>` — toc.md order, NanumGothic fonts of `assets/fonts/`
   (page, type, figures: `references/house-style.md`); a contents page lists chapters and N.M sections. Exit 1: no browser (`book.html` kept) — ask for `CHROME=<path>`.
   Exit 3 (code 3): PDF written but a chapter or image is missing, an image is not on its own line, a footnote ref has no definition or a definition is unreferenced, or a `[확인 필요]` is left in final/ — report them; a partial
   book, never done. Never swap in another font: the page is set to Nanum metrics, and only these ship licensed.

Done: render exit 0, then `completion:verification-before-completion` with an isolated verifier against the Goal line
and book.pdf (exists, ≥ 1 page, every toc chapter rendered). Parallelism: one agent per book for stages 0–1, stage 2
once per book, 3–6a per chapter, then 6b once per book; no two agents write the same file.

## Output Template

```
Next: <the one decision for the user — e.g. approve toc.md, answer grill items 2·4>
Book: <title> · tmp/books/<slug>/ · stage <n> of 0–7
Chapters <k>: final <a> · in loop <b> (round r/3) · stopped at cap <c>
Review open: 🔴 x · 🟡 y · 🟢 z | learning goals evidenced <e>/<g> · transfer tasks passed <p>/<t> | analogies tested <n>: hold <h> · break stated <b>
Unverified: <m> × [확인 필요] — <list>
Skills run: <plugin:skill × stage>
```

Before stage 3 the Chapters and Review lines read `—`. Counts are recounted from the files at report time; a count not
re-measured since the last change names its round, e.g. `(r3)`. Do NOT paste chapters into chat — they are in the files.

## What Claude Does / What You Do

| Claude | You |
|---|---|
| Drafts the brief and the TOC, routes each stage to its skill, runs the review loop | Approve toc.md; answer the grill items |
| Marks every unsourced fact `[확인 필요]` | Confirm those facts, or point to a source |
| Reports the stage it stopped at and why | Decide the leftover 🟢; give writing samples if you want like-me |

## Related Skills

- `references/learning-design.md` — book arc, chapter teaching sequence, examples, practice, and evidence;
  `references/teaching-elements.md` — the six required teaching elements and their shapes;
  `references/skill-routing.md` — which skill runs at which stage, with what input; `write:prd` / `write:adr` — a single document.
- `write:writer-verification` — review passes, stages 4 and 6; `write:like-me` — the user's voice, stage 6, with samples.
