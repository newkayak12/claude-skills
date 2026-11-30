---
name: plan
description: >-
  Use when the deliverable is a PRD to run through the teams harness — "기획서 그래프로",
  "PRD 작성해서 그래프로 돌려줘", "run the planning flow", "write a PRD through the graph". Pins
  flow: plan.
effort: high
scenarios:
  - "Turn this feature request into a PRD through the harness, drafted then revised by a different reader"
  - "This is a planning job - PO value framing, domain rules, feasibility read, then gated"
  - "이건 기획 작업이야, PRD 초안→퇴고→게이트로 돌려줘"
  - "일반 문서 말고 PRD 흐름으로 고정해서 기획서 써줘"
compatibility:
  required:
    - teams
related:
  - orchestrate
  - document
  - qa
---

# plan — the graph loop, flow pinned to product requirements

Same engine, same loop, one difference: the user has told you the deliverable is a PRD, so the
run does not ask the decomposition stage to choose a flow. Every subgoal that names no `kind` is
`planning` — `investigate → draft → revise → gate` — and the personas setgoal draws from are a PO who owns
value and scope, a domain expert who owns terminology and rules, and an implementation lead
reading for feasibility.

How `investigate`, `revise`, the planning-document set, `interactive: true` and the standalone
route versus `roles.planning` work: [`references/prd.md`](references/prd.md).

## Process

Optional brainstorm first, before `tm_open` (full steps:
[`../orchestrate/references/brainstorm.md`](../orchestrate/references/brainstorm.md)). Read the
project first. Never ask what the tree answers. Ask one question at a time, and only what the user
alone can answer: what they want, what to leave out, A or B. Pass what was settled as `decisions`.

```
tm_open({
  request, cwd, isolated, mixed: true, flow: "plan",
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

`size` measures build units and ownership boundaries the same way it does for `develop` and
`document`. The flow is pinned, so `size` does not choose one - it only measures. `mixed: true`
is deliberate: a PRD that also needs one supporting design note is one run, and the note is a
`document` subgoal inside it. Pass `mixed: false` only when the user said nothing may be
delivered but the PRD itself.

## Output Template

The one in `../orchestrate/SKILL.md`, unchanged: the node table, `### Not done`, then the report
relayed verbatim.

## What Claude Does / What You Do

| Claude | You |
|--------|-----|
| Offers the optional brainstorm and passes its `decisions` | Say it is a planning job — the whole difference from `orchestrate` |
| Opens with the flow pinned, runs the loop, reports from verdicts | |

## Related Skills

- `orchestrate` — same loop, the decomposition stage picks the flow
- `document` — same loop, flow pinned to a general written artifact, not a PRD
- `qa` — same loop, flow pinned to test-case authoring and execution
- `install` — turn on `roles.planning` for the non-standalone route to this same work
