# inbox — card kinds and keys

Three kinds of card park, told apart by `stage`/`human_gate`, and each wants a different
`submit` payload: a pinned author stage (`stage` is `implement`/`draft`/`cases`) wants the
work done; an `ask` card (`stage: "ask"`) wants one decision per `questions[]` entry
(`decisions: [{question, chose}]`); a `human_gate: true` card wants an accept/reject
(`{accept: true|false, reason?, gaps?}`) — say which kind a card is before naming what to do
with it.

A card's `key` is a TASK ticket (`E-xxxxxxxx/Pn/subgoalId`) for a package's own child-run
node, same as ever. A run/task-level judging node has no subgoal to key off (`setgoal`,
`plan`, `critique`, `gate:goal`, or — at the manager layer — `shape`/`critique`/`accept`/
`integrate`/`gate`/`gate:goal`), so its key's last segment is that node's own `node_id`
instead (e.g. `E-xxxxxxxx/P1/critique`, or `E-xxxxxxxx/TASK/critique` for the manager's own
graph, `TASK` standing in for "no package" rather than a real STORY id) — pass it to `submit`
exactly as given either way.
