# qa — the chain and the two routes

There is no `test` node in this chain - `execute` is the test: it runs the case set `cases` wrote
against the tree exactly as written and reports failures as defects, not as a narrative. `execute`
may write under `test/` or its own report path; it must not touch `src/` - that boundary is what
the engine's changed-file check is for. A qa subgoal's `deps[]` should name the develop work it is
checking, so it never runs before there is anything to check.

This is the standalone route, where the whole run is the QA pass. `.claude/team.json`'s
`roles.qa` switch (see `install`, on by default) is a second route to the same `cases → execute →
gate` work inside an ordinary `develop`/`document`/`orchestrate` run: one QA card per feature area
the EPIC's planning split by (`QA-F1`, `QA-F2`, ...), each a full run on the integration tree
between `integrate` and `gate:goal`, in parallel, exercising its own area's user stories; once every
card of the round has settled their defects are filed together as fix STORYs and the next round
reopens every card (_repo/docs/plans/2026-09-28-teams-cards-everywhere.md C7). Use this skill when the
deliverable IS the QA pass; leave `roles.qa` on when every EPIC should get its QA cards
automatically, gating its own `gate:goal`.
