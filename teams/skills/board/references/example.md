# board — reading the rows

`role` is `develop` for an ordinary package. `planning`, `qa` and `audit` are the phase-Team rows,
and planning and QA run as one card per feature area (_repo/docs/plans/2026-09-28-teams-cards-everywhere.md):
the `planning` rows (keys `PLAN-F1`, `PLAN-F2`, ...) always come first - every EPIC has at least
one, since planning cannot be turned off - each writing its area's PRD section, merged into the one
PRD `shape` reads. The `qa` rows (keys `QA-F1`, `QA-F2`, ..., `roles.qa`) run between `integrate`
and `gate:goal`, one per feature area, on the integration tree. `audit` (key `AUDIT`,
`roles.audit`) is always the last row — planning's second pass, cross-checking the integrated
result against the merged PRD after QA, or straight after `integrate` when `qa` is off. `tasks` is
`—` when no dispatch has started a child run.

`reporter` says where a row came from. For a `develop` row: `shape` is original scope, `repair`
is an integration seam, and `qa`, `planning-audit` and `you` are filed stories — a defect QA
found, a user story the audit found unmet, and one filed by hand through `tm_file`. A
`planning`/`qa`/`audit` row always reports `engine` — it exists because that role switch is on,
not because anything was filed, and `role` already says which phase it is. `reporter` and `role`
never collide: `engine` is never a valid filed-story reporter, so `reporter: qa` always means a
`develop` STORY QA filed, never the QA phase-Team's own row. Anything but `shape` (and not a
phase-Team's own row) is work the EPIC grew after shaping; call it out in prose under the table.
`daemon` prints `none` when the task has none yet.

Each STORY row also carries its relations to every other STORY (`links`, from `tickets.mjs`'s
`storyLinks`): `blocked_by`/`blocks` name a sibling STORY key plus that sibling's OWN current
state (not just that a dep was declared — whether it has actually cleared; `blocks` is the
computed inverse of `blocked_by`, never a separate source of truth), `implements` names the PRD
user-story ids (`F1-US-1`, …, from every planning card) this STORY was shaped to satisfy, and
`filed_by` repeats `reporter` under the same name `tickets.mjs` uses elsewhere. Render them only
when the human asks for a STORY's detail (see `ticket`) or when something is actually waiting on
something else — an ordinary row with none of these needs no extra text in the table above.

For a look instead of a table — the manager pipeline, per-package cards, each child
run's node chain, and the event ledger — use `/teams-status` (with the mod) or run
`node teams/scripts/view.mjs --once --task <task_id>` (Codex, headless, older Claude Code;
read-only, prints a text tree).
