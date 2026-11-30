# plan — the chain, the deliverable set, the two routes

`investigate` runs before a word is written and is the only stage in the chain that reads anything
outside its briefing: the project tree, whatever the request names or attaches, prior documents,
and the domain's public sources where a search tool is actually available. It writes a findings
file and returns two lists that stay separate on purpose — `findings`, each with the source that
says so, and `unknowns`, the decisions no source it reached answers, each with an owner. `draft`
writes from the findings and carries every unknown into the document as an open question; it may
recommend, but answering one from nothing is the failure this stage exists to stop. A short,
honest findings list is a success — the unknowns are half the deliverable.

An unknown that names candidate answers can be put to a person instead of shipped as an open
question. Open the run with `interactive: true` (a `tm_open` argument, or `interactive` in
`.claude/team.json`) and the engine inserts an `ask` card between `investigate` and `draft`: the
run parks in `waiting_human`, `tm_inbox` lists the question with its candidates and the owner the
investigation named, and `tm_submit({task_id, key, payload: {decisions: [{question, chose}]}})`
answers it — the answer then reaches `draft` as a settled rule rather than an open question. The
answer need not be one of the candidates, and "leave this open" is a valid one. Left off (the
default), the run decides by default and records the questions it would have asked, so the report
can show them rather than the document quietly absorbing them.

`revise` is a different identity from `draft` - the broker refuses a revise routed to the vendor
+ model that drafted, the same way it refuses a mismatched `document` review. Unlike `document`'s
`review`, `revise` may edit the artifact: it rewrites for the reader and checks every claim
against its evidence, rather than only judging what draft wrote.

The deliverable is a **set** of planning documents, and the run decides what is in it the way
`shape` decides packages. The PRD is the floor, never the ceiling: when the request has a
vocabulary an engineer would get wrong, rules people will argue about later, or a stated load
condition, those become documents of their own rather than sections compressed into the PRD or
lines in its Out of scope. `setgoal` makes that call; each document is one subgoal with its own
`files[]` path — and `files[]` should also name what that document's investigator ought to open,
not only the path it writes. Every one is a node-written original - the method is the engine's own
`PRD_CONTRACT`, not a plugin template. The PRD's conventional home is
`<docs_dir>/E-<first 8 chars of task_id>/10-prd.md` (`docs_dir` defaults to `.teams_output/team`;
`team.json`'s key of the same name overrides it); name it, and every other document's path, in the
planning subgoals' `files[]` when the goal-spec is authored - there is no automatic placement yet,
only the plain `files[]` mechanism every subgoal already has.

This is the standalone route, where the whole run is the PRD. Every EPIC already plans on its own,
whatever it is for (_repo/docs/plans/2026-09-28-teams-cards-everywhere.md): its plan stage splits the
request by feature, one planning card per feature area (`PLAN-F1`, `PLAN-F2`, ...) runs the same
`investigate → draft → revise → gate` work in its own worktree and writes that area's section (goal,
scope and non-goals, user stories with acceptance criteria - ids prefixed by the area, `F1-US-1` -
and open questions), and `plan-integrate` merges the sections into one `10-prd.md` and judges it
for colliding story ids, contradictions between areas and features no card covers before `shape`
runs. `.claude/team.json`'s `roles.planning` (see `install`) only picks which chain the cards run
(`true`, `"light"`, `"auto"`); `false` is refused. Use this skill when the deliverable IS the
planning work, with no code or writing to follow it.
