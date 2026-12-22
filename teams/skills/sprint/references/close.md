# sprint — planning and close detail moved out of SKILL.md

## Brainstorm (Process step 0)

0. **Brainstorm (optional) → `decisions`.** Before `tm_open`, while the user is here: read the
project and the backlog first, then ask one question at a time - only what the user alone can
answer (what they want, what to leave out, A or B), each with your recommendation. A backlog
whose items already state their acceptance needs one or two confirmations, not an interview.
Pass what was settled as `tm_open({decisions: [{question, chose, because?}]})`; every package
reads them as rules. If the user skips it, the engine brainstorms from the backlog itself (a
`brainstorm` node after size) and the report leads with what it decided on its own.

## Box and interactive (Process step 1)

Pass `size: "L"` on `tm_open`: without it a backlog of two or
more items fans out into separate size-S tasks instead of one boxed Sprint. With L the box stops by leaving the
lowest-priority packages undispatched, and a one-run (S) task has no packages to leave. Set `interactive: true`
if a person is actually around to answer an `ask` card during the Sprint; leave it `false` (the
default) for a Sprint nobody is watching in real time — it still records what it would have
asked (`tm_inbox`'s `decided`), which the retro surfaces either way.

## Confirm the plan (Process step 2)

2. **Confirm the plan.** Read back `tm_status({task_id})`'s `team.opts` (budget_usd,
timebox_minutes, roles) and, once shape has run, `tm_status`'s `shape` block (max_parallel_width,
fully_serial, bloated) — the same signals `critique` itself judges the shape against. This is
the sprint's one planning checkpoint; nothing here blocks the daemon, which is already driving.

## Daily (Process step 3)

If
`tm_status`'s `budget` field shows `warn: true`, say so plainly (80% spent/elapsed); if
`over: true`, say what `budget_stopped.skipped_packages` already lists — the daemon has
already stopped opening new packages and reintegrated over what accepted, nothing to do but
report it.

## Planning chain (Process step 1)

Planning always runs, on cards: the plan stage splits the backlog by feature area (each area
names the backlog items it covers), one planning card per area writes that area's PRD
section, and `plan-integrate` merges them before `shape`. `roles.planning` (default `'auto'`)
picks each card's chain: a backlog whose items already state their acceptance (numbered items
plus an `Acceptance for every item:` block, or `requests[].acceptance` / `shared_acceptance`)
runs light (investigate → template-fill → gate, each card handed only its own items); anything
else runs full (investigate → draft → revise → gate). Pass `'light'` or `true` to force either.
`false` is refused with a note - investigate is what corrects wrong premises and uneven
criteria, and no setting skips it.

## Retro (Process step 5)

5. **Retro → `retro.json` → the next Sprint's context.** The same report stage already wrote
`retro.json` beside `80-report.md` (docs.mjs's `renderRetro`): what failed and why, retries,
defects left (`retrospective`), and backlog items not shipped / user stories not shipped
(`unfinished_stories`) / unaccepted packages / unresolved defects / open questions nobody
answered (`next_backlog`). Work too big for this Sprint is not nested into a sub-EPIC - it
carries into the next Sprint. Do not re-derive any of this by hand — read the file, or let
the next Sprint do it for you: `tm_open({..., context_from: "<this task_id>"})` folds it
straight into the new task's `context` (`priorRetroContext`, taskmanager.mjs). The next
Sprint's own `requests` still has to be written in the team's own words — `context_from` hands
over what happened, not a ready-made backlog. `tm_open` returns `carryover_candidates` (the
unshipped backlog items and user stories).

## Next Sprint (Process step 6)

6. **Next Sprint — you pick, the person may override.** You (the session that opened the Sprint)
are the loop: write the next `requests` from `carryover_candidates` in priority order, add each
open question marked "(contradicts: …)" as a planning item (a package found a settled decision
cannot hold), open it with `context_from`, and tell the person what you picked. A person
steps in only by choice. Stop, and say why, when nothing carries over or two Sprints in a row
shipped nothing.
