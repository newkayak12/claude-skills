# inbox — card kinds and keys

Three kinds of card park, told apart by `stage`/`human_gate`, and each wants a different
`submit` payload: a pinned author stage (`stage` is `implement`/`draft`/`cases`) wants the
work done; an `ask` card (`stage: "ask"`) wants one decision per `questions[]` entry
(`decisions: [{question, chose}]`); a `human_gate: true` card wants an accept/reject
(`{accept: true|false, reason?, gaps?}`) — say which kind a card is before naming what to do
with it.

A pinned card's `key` is a TASK ticket (`E-xxxxxxxx/Pn/subgoalId`) for a package's own child-run
node. An `ask` card's key always ends in its own `node_id` (`E-xxxxxxxx/P2/ask:U1:1`), never in the
subgoal. A run/task-level judging node has no subgoal to key off (`setgoal`,
`plan`, `critique`, `gate:goal`, or — at the manager layer — `shape`/`critique`/`accept`/
`integrate`/`gate`/`gate:goal`), so its key's last segment is that node's own `node_id`
instead (e.g. `E-xxxxxxxx/P1/critique:1`, or `E-xxxxxxxx/TASK/critique:1` for the manager's own
graph, `TASK` standing in for "no package" rather than a real STORY id) — pass it to `submit`
exactly as given either way.

Objecting to a `decided` entry: `take` accepts a key ending in a subgoal id
(`E-xxxxxxxx/Pn/subgoalId`); the pin applies from that subgoal's next attempt. A key ending in a
`node_id` or under `TASK` is refused by `tm_assign`: say so instead of pointing at `take`.
