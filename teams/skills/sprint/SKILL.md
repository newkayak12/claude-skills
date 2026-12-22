---
name: sprint
description: >-
  Use when running a backlog as one boxed Sprint (budget, timebox, board, report, retro).
  Triggers: "스프린트 돌려줘", "run this as a sprint", "sprint this backlog", "다음 스프린트로
  이어가줘". Not for one request with no backlog/budget/timebox — use `orchestrate`.
scenarios:
  - "Open this backlog as a two-week sprint with a $40 budget"
  - "Show me where today's sprint stands"
  - "Close this sprint and start the next one with what's left over"
  - "이 백로그를 이번 스프린트로 열어줘, 예산은 40달러, 타임박스는 2주야"
  - "오늘 스프린트 현황 보여줘"
  - "이번 스프린트 마무리하고 남은 걸로 다음 스프린트 열어줘"
compatibility:
  required:
    - teams
related:
  - orchestrate
  - board
  - inbox
  - plan
---

# sprint — one Sprint of the task manager, start to close

A Sprint is `tm_open` plus a bounded backlog (`requests`), a box (`budget_usd` /
`timebox_minutes`), a daily look (`tm_board`), the report, and a retro (`retro.json`) the next
Sprint reads back. This skill is thin on purpose: every one of those five pieces already
exists as its own tool or field — nothing here is new mechanism, only the order to call it in.

## Process

0. **Brainstorm (optional) → `decisions`.** Before `tm_open`, ask one question at a time, only
   what the user alone can answer, each with your recommendation, and pass the result as
   `tm_open({decisions: [{question, chose, because?}]})`; skipped, the engine brainstorms.
   Detail: [references/close.md](references/close.md).
1. **Sprint Planning → `tm_open`.** Collect the Sprint's backlog as `requests: [...]` (priority =
   array order, item 0 highest; a single-item Sprint is `requests: ["..."]`; `request` is not sent
   beside it, bar an optional one-line Sprint title). Set `budget_usd` and/or `timebox_minutes` to the Sprint's own box —
   neither is required, but a Sprint with no box is not really timeboxed. Pass `size: "L"`: without it, two or more
   items fan out into separate size-S tasks, not one boxed Sprint; `interactive: true` only if a person is around to answer `ask` cards
   (default `false`): [references/close.md](references/close.md). If this Sprint continues
   work a prior one left unfinished, add `context_from: "<prior task_id or E-xxxxxxxx>"` — see
   step 5. Planning always runs, on cards (chain by `roles.planning`;
   `false` is refused with a note): [references/close.md](references/close.md).
2. **Confirm the plan.** Read back `tm_status({task_id})`'s `team.opts` and, once shape has
   run, its `shape` block; nothing here blocks the daemon ([references/close.md](references/close.md)).
3. **Daily → `tm_board`/`/teams-status`.** Call `tm_board({task_id})` for the STORY kanban, or point
   the human at `/teams-status` (with the mod) or `node teams/scripts/view.mjs --once --task <task_id>`
   (Codex, headless, older Claude Code) — this skill makes
   no decisions here, it only points at the existing read-only tools (see `board`). If
   `tm_status`'s `budget` shows `warn: true` or `over: true`, say so plainly
   ([references/close.md](references/close.md)).
4. **Review → the report.** Once `tm_status` reads `complete` (or `blocked` with nothing left to
   drive), read the report doc (`tm_docs({task_id})` → `80-report.md`) — the human-facing account
   of what shipped, worth reading over what the daemon merely logged. Clean up (`tm_clean`) only once the task is terminal, or call `tm_clean({task_id, wait: true})`; never on a running task.
5. **Retro → `retro.json` → the next Sprint's context.** Read `retro.json` beside
   `80-report.md`, or pass `context_from: "<this task_id>"` to the next `tm_open`; it returns
   `carryover_candidates` ([references/close.md](references/close.md)).
6. **Next Sprint — you pick, the person may override.** Write the next `requests` from
   `carryover_candidates` in priority order and tell the person what you picked. Stop, and say
   why, when nothing carries over or two Sprints in a row shipped nothing
   ([references/close.md](references/close.md)).
7. **Worktree cleanup — last, before the next `tm_open`.** From the repo's main checkout run
   `agents:worktree-cleanup` as a dry run and show its table. Run `--apply` only after the person
   confirms, and the confirm names every ignored path the apply would delete. A `running` row is a
   live task: leave it alone. A finished task's kept row goes to `tm_clean`. Without the agents
   plugin, say so and skip this step.

## Output Template

```
Sprint E-a1b2c3d4 — budget $40 (62% spent) · timebox 14d (40% elapsed)
Backlog (priority order): 0. <highest> 1. <next> ...
Board: | key | role | state | tasks | last verdict |
Report: <80-report.md handoff, one paragraph>
Retrospective: what failed and why / retries / defects left
Next backlog (carries into context_from): unaccepted packages / unresolved defects / open questions
Worktrees: removed N · kept N (table)
```

## What Claude Does / What You Do

| Claude | You |
|--------|-----|
| Offers the brainstorm (step 0) and passes what was settled as `decisions` | Say the backlog in your own words (`requests`, priority order) |
| Opens the task with `requests`/`budget_usd`/`timebox_minutes`/`interactive` set from what you actually said — never invents a budget or timebox | Say the box you want it held to (`budget_usd`/`timebox_minutes`) |
| Reads `tm_board`/`tm_status` for the daily check; names a budget warning or stop plainly | Decide whether anyone is around to answer an `ask` card (`interactive`) |
| Reads the report and `retro.json` at close, not raw node state; on a follow-up Sprint passes `context_from` | Read the retro and decide what of "Next backlog" becomes the next Sprint's `requests` |

## Related Skills

- `orchestrate` — the general single-request path this skill specializes
- `board` — the daily kanban/status call this skill's step 3 reuses verbatim
- `inbox` — a Sprint run with `interactive: true` parks decisions here
- `plan` — for a backlog that needs planning/PRD work before shape can split it
- `agents:worktree-cleanup` — step 7: clears the Sprint's leftover worktrees before the next `tm_open`
