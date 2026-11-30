# Watching a run

The gate rules (never sleep, never end your turn while running, tm_clean only after a terminal
state, isolated, size pinning, do not re-measure) are in `../SKILL.md`; this page holds the rest of
the flow.

One call opens the task AND drives it. There is no sizing step for you to run by hand any more:
the daemon `tm_open` spawns judges `size` itself, the same fresh-agent contract a session used to
relay, and decides from its answer whether this is one graph run or several.

That is the whole of your job to start it: size, the feature split and one planning card per
feature area, the planning integrate, shape, critique, every package's dispatch and fold,
integrate, one QA card per feature area, the goal gate, the report — or, for a size-S request,
the development-harness run it hands the request to (claude and codex taking part) — all happen on their own from here.

After this you watch; you never drive.

```
tm_wait({task_id, cursor, max_ms: 60000})   # bounded long-poll: node transitions since cursor, or a timeout
    state "running"  -> call it again, immediately, with the returned cursor. Nothing else.
    state "complete" -> relay the node table (tm_status) and the report
    state "partial"  -> relay the table, the report, and partial_reasons (what did not ship)
    state "blocked"  -> a result: report what failed and stop there
```

You are a headless session: it ends the moment you stop calling tools, and the daemon and its drivers
go on building into a workspace nobody is waiting for. The blocking `tm_wait` call is the only
thing holding you open — a real run died at one minute saying "I'll check again in about four
minutes", and everything it was waiting for finished long after it was gone.

A size-S task goes to the development harness, which runs in the project root.

A monorepo with one test script and one
commit measures S on its own: `size` reads build units and ownership boundaries, not package
counts.

There is no manager loop for you to read or run by hand any more — the daemon `tm_open`/`tm_run`
spawned is what a relayed session used to do, now code instead of a relay.
