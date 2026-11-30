---
name: qa
description: >-
  Use when this is a QA pass — cases written and executed against existing work — for the teams
  harness — "QA 그래프로 돌려줘", "테스트 케이스 작성하고 실행해줘", "run the qa flow". Pins
  flow: qa.
effort: high
scenarios:
  - "Write test cases for this feature and execute them against the tree, reporting defects"
  - "This is a QA job - cases from a user's and an attacker's perspective, then executed and gated"
  - "이건 QA 작업이야, 케이스 작성→실행→게이트로 돌려줘"
  - "구현 말고 QA 흐름으로 고정해서 테스트 케이스 뽑고 돌려줘"
compatibility:
  required:
    - teams
related:
  - orchestrate
  - develop
  - plan
---

# qa — the graph loop, flow pinned to test-case authoring and execution

Same engine, same loop, one difference: the user has told you this is a QA pass, so the run does
not ask the decomposition stage to choose a flow. Every subgoal that names no `kind` is `qa` —
`cases → execute → gate` — and the personas setgoal draws from are a QA who represents the user,
a release manager weighing risk, and someone deliberately trying malicious or malformed input.

`execute` is the test and must not touch `src/`; the standalone route versus the `roles.qa`
route is in [`references/qa.md`](references/qa.md).

## Process

```
tm_open({
  request, cwd, isolated, mixed: true, flow: "qa",
  vendor: "auto", allocation: "balanced",
  host_vendor, host_model, native_models
})                                               -> task_id, state, docs_dir
```

That one call opens the task and spawns the daemon that drives it, end to end. You never see
`size`'s own briefing or submit its payload; the daemon judges it itself. Prefer `tm_run` when
you do not want even the `state` field back: same open, same daemon, `{task_id, run_id, docs_dir}`.

After this you watch; you never drive. Loop `tm_wait({task_id, cursor, max_ms: 60000})` as in
[`../orchestrate/references/watch.md`](../orchestrate/references/watch.md): `running` means call
it again at once with the returned cursor; `complete`, `partial` or `blocked` is a result to
relay with the node table (`tm_status`) and the report.

**Never sleep, never schedule a background check, never end your turn while it is running.** You
are a headless session: it ends the moment you stop calling tools, and the daemon and its drivers
go on building into a workspace nobody is waiting for. The blocking `tm_wait` call is the only
thing holding you open — a real run died at one minute saying "I'll check again in about four
minutes", and everything it was waiting for finished long after it was gone.

Every graph run it opens is still driven by its own spawned headless session, never by you. The Standing Mandates, Output Template and "Running without install" note in
`../orchestrate/SKILL.md` apply unchanged.

The flow is pinned, so `size` does not choose one - it only measures. `mixed: true` is
deliberate: a QA pass that also needs one supporting fix is one run, and the fix is a `subgoal`
inside it. Pass `mixed: false` only when the user said nothing may change but the case set and
its report.

## Output Template

The one in `../orchestrate/SKILL.md`, unchanged: the node table, `### Not done`, then the report
relayed verbatim.

## What Claude Does / What You Do

| Claude | You |
|--------|-----|
| Opens with the flow pinned | Say it is a QA pass — the whole difference from `orchestrate` |
| Runs the loop, reports from verdicts | |

## Related Skills

- `orchestrate` — same loop, the decomposition stage picks the flow
- `develop` — same loop, flow pinned to the code the qa pass checks
- `plan` — same loop, flow pinned to the PRD this work traces back to
- `install` — turn on `roles.qa` for the non-standalone route to this same work
