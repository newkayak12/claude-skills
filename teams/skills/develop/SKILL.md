---
name: develop
description: >-
  Use when it is code work for the teams harness — "구현해줘 그래프로", "이 기능 코드로 돌려",
  "run the dev flow on this", "implement this through the graph". Pins flow: develop; else use
  orchestrate. Not for installation.
effort: high
scenarios:
  - "Run this feature through the harness as code work, every subgoal implemented and tested"
  - "I know this is a coding job — skip the sizing question and drive the graph"
  - "이건 코드 작업이야, 그래프로 구현→테스트→게이트 돌려줘"
  - "문서 말고 코드 흐름으로 고정해서 돌려"
compatibility:
  required:
    - teams
related:
  - orchestrate
  - document
---

# develop — the graph loop, flow pinned to code

Same engine, same loop, one difference: the user has told you this is code work, so the run
does not ask `plan` to decide. Every subgoal that names no `kind` is `subgoal` —
`implement → test → gate` — and the personas setgoal draws from are an implementer, a
distrustful test engineer, and next year's maintainer.

## Process

Optional brainstorm first, before `tm_open` (full steps:
[`../orchestrate/references/brainstorm.md`](../orchestrate/references/brainstorm.md)). Read the
project first. Never ask what the tree answers. Ask one question at a time, and only what the user
alone can answer: what they want, what to leave out, A or B. Pass what was settled as `decisions`.

```
tm_open({
  request, cwd, isolated, mixed: true, flow: "develop",
  vendor: "auto", allocation: "balanced",
  host_vendor, host_model, native_models,
  decisions                                      # from the brainstorm; omit if skipped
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

When the user said the work must be split — "패키지별로 나눠서", "one worktree per package" —
pass `size: "L"` to `tm_open` and the size node is recorded as pinned. The flow is pinned, so
`size` does not choose one — it only measures. `mixed: true` is deliberate: "implement the
feature and update the design note" is one run, and the note is a `document` subgoal inside it.
Pass `mixed: false` only when the user said nothing may be written that is not code — then a spec
with the other kind fails at setgoal instead of quietly running. `mixed` and `isolated` reach
every package's run; a size-S request goes to the development harness, which decides its own.

## Output Template

The one in `../orchestrate/SKILL.md`, unchanged: the node table, `### Not done`, then the report
relayed verbatim.

## What Claude Does / What You Do

| Claude | You |
|--------|-----|
| Offers the optional brainstorm and passes its `decisions` | Say it is code work — the whole difference from `orchestrate` |
| Opens with the flow pinned, runs the loop, reports from verdicts | |
| If `plan` returns `size: L`, says so in the report; the run still proceeds as one graph | |

## Related Skills

- `orchestrate` — same loop, `plan` picks the flow
- `document` — same loop, flow pinned to written artifacts
