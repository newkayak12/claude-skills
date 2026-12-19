---
name: clean-code
description: >-
  Use when a diff, branch or PR needs review or a gate verdict, code needs refactoring, or a
  requirement needs implementing cleanly. Triggers: "코드 리뷰", "이 브랜치 리뷰해줘", "PR 리뷰",
  "리팩토링", "어떻게 구현해?", "review this branch", "code review".
license: MIT
metadata:
  version: "2.1.0"
scenarios:
  - "quality gate: does this diff meet the acceptance criteria?"
  - "refactor this function — it's too long"
  - "how should I implement this requirement cleanly?"
  - "이 PR 품질 게이트 통과 가능한지 봐줘"
  - "이 코드 리팩토링해줘"
  - "이 요구사항 어떻게 구현하면 깔끔할까?"
compatibility:
  recommended:
    - think-tool
  optional:
    - sequential-thinking
  remote_mcp_note: >-
    think-tool이 있으면 코드 스멜 탐지와 리팩토링 우선순위 판단이 더 정확해집니다.
    Claude 설정 → MCP Servers에서 remote SSE 엔드포인트를 추가하세요.
---

# Clean Code

Code that communicates intent, minimizes surprises, and welcomes change — judged in gate mode, written in implement mode.

## Mode Map

| Mode | Chosen when | Interactive | Headless (teams / harness stage) |
|------|-------------|-------------|----------------------------------|
| **Gate / review** | stage is `gate`, `review` or `critique`; asked to judge or review a diff; or the required output asks for a verdict (`accept`, `pass`, `verified`) | Findings table + verdict, before/after snippets for each fix | Judge only; fill the caller's verdict fields per Process G5; edit nothing; ask nothing |
| **Implement** | stage is `implement`; asked how to build a stated requirement; or the required output asks for `changed_files` | Present the ordered steps, then write the code if asked | Follow the steps and edit the files; return what the caller asks (e.g. `changed_files`, `checks`); ask nothing |

Refactor = implement mode, behaviour unchanged. The caller's output overrides the Output
Template; open points become recorded assumptions, never questions (references/process-notes.md).
Not for: architectural layers (clean-architecture), domain modeling (domain-driven-design), performance work, infra config.

## Process

### Gate / review mode

1. **G1 Fix the bar.** List the acceptance items you judge against (caller, PR, request); none → blocking only for
   correctness defects, say so. Interactive: look up the claimed spec, never ask; headless: read only the diff (references/process-notes.md).
2. **G2 Read the diff, dimension by dimension.** Check changed lines and what they call; a comment stating behaviour the code lacks is a finding; run and keep checks (process-notes.md).
3. **G3 Record findings.** One row per defect (`file:line`, dimension, severity blocking/major/minor, `fail`, threatened
   acceptance, fix); clean dimension → one `pass` row; unclear intent or out-of-scope change → finding (process-notes.md).
   Origin: label each finding `introduced` (lines the diff adds/changes or makes reachable) or `pre-existing` (at base,
   checked by `git blame` / `git show <base>:<file>`); a label only, G4 unchanged. Guard drop: a candidate an existing
   guard already blocks (type/schema, upstream validation, failing test, lint/hook, DB constraint) is dropped with
   `dropped: <defect> — guarded by <file:line>`; a guard you cannot cite is not a guard.
4. **G4 Verdict.** FAIL iff any blocking finding; else PASS. A 0–10 score is never the verdict.
5. **G5 Map onto the caller's contract** (teams `gate`: `accept`, `match_pct`, `checks`, `gaps`, `observations`, `reason`):
   blocking → `gaps[]` `"<id> <file>:<line> — <severity> — <origin> — threatens <acceptance> — <fix>"`;
   major/minor → `observations[]` same shape; `accept: false` iff any blocking; fill every
   other field as the caller defines (`match_pct` 0–100, `checks`, `reason`, `evidence`).
6. **G6 Interactive only:** before/after snippets per fix; 0–10 score only if asked.

### Implement mode

Each step leaves an artifact. Full G4-G6, I7-I8 text: references/process-notes.md; example: references/modes.md.

1. **I1 Pin the requirement.** Behaviours, acceptance, error cases; assumptions into the handoff. *Leaves:* case list + assumptions.
2. **I2 Cases first.** Write the test file FIRST, before any implementation; watch RED (process-notes.md). *Leaves:* test file path + test names, RED output (or "not run").
3. **I3 Structure.** File/module and minimal public surface. *Leaves:* paths + exported symbols.
4. **I4 Names.** Domain words, named constants (full text: references/process-notes.md). *Leaves:* symbol names.
5. **I5 Function boundaries.** Small single-purpose functions (process-notes.md). *Leaves:* function list.
6. **I6 Error handling.** Typed errors with context (process-notes.md). *Leaves:* error type(s) + a test asserting each.
7. **I7 GREEN, then tidy.** Make tests pass; remove duplication. *Leaves:* passing test output.
8. **I8 Self-gate.** Run G2–G4 over your own diff; fix blocking and major. *Leaves:* no blocking findings.

In an implement **stage** edit the files, then return the caller's shape (`changed_files` =
files you actually changed, `checks` = test output). Returning the steps instead is a failed stage.

## Output Template

Used when no caller fixes the output shape. Gate: findings table + `Verdict: PASS | FAIL`:

| ID | file:line | Dimension | Severity | Origin | Verdict | Threatens | Fix |
|----|-----------|-----------|----------|--------|---------|-----------|-----|

Implement: step table + files changed, test command → output. Templates: [references/process-notes.md](references/process-notes.md).

## What Claude Does / What You Do

| Claude | You |
|--------|-----|
| **Gate, headless:** judges the diff, records findings with file:line, fills the caller's verdict fields; asks nothing | — |
| **Gate, interactive:** same findings + verdict, before/after snippets, a score only if asked | Share the diff and acceptance; confirm business intent behind code flagged `assumption` |
| **Implement, headless:** follows I1–I8, edits files, returns `changed_files` + checks; asks nothing | — |
| **Implement, interactive:** presents the steps, then writes the code and tests | State the requirement; approve the steps; merge after review |

## Reference Files

Six dimensions: names, functions, comments & formatting, error handling, unit tests, smells.
[review-framework](references/review-framework.md), [modes](references/modes.md), per-dimension
files and the rest: [process-notes](references/process-notes.md).

## Related Skills

- `develop:test-master` — case lists with expected results (reference mode) for step I2
- `develop:test-driven-development` — the RED proof for step I2
- Also clean-architecture, domain-driven-design: [references/process-notes.md](references/process-notes.md)
