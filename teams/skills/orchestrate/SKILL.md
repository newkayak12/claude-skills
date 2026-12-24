---
name: orchestrate
description: >-
  Use when running a whole request through the teams MCP without holding the payload yourself.
  Triggers: "그래프 돌려줘", "노드 단위로 돌려줘", "run it through the MCP", "orchestrate this run". Not for installation.
effort: high
scenarios:
  - "Run this request through the harness flow but keep my context free for the loop"
  - "Dispatch every stage to whichever vendor can actually do it"
  - "요청 전체를 MCP에 던지고 노드 단위로 할당받아서 돌리고 싶어"
  - "결과가 메인에 쌓이지 않게 그래프를 끝까지 돌려줘"
compatibility:
  required:
    - teams
related:
  - harness
  - install
  - status
  - take
  - submit
---

# orchestrate — drive the graph-owned harness flow

Throw the request at the graph engine, then run the loop it hands back. The engine owns the
graph, the spec, the prompts, and the verdicts. You own only the loop. You do not decide
whether this is code work or writing work: `plan` does, from the request, and the graph
expands accordingly. A user who wants to decide that themselves has `teams:develop` and
`teams:document`; this skill is for everyone who does not.

## Running without install

`install` is optional; the `teams` MCP server is what a run needs (defaults, the missing-tool stop and what is lost: `references/no-install.md`). The one prerequisite that is not optional: that MCP server must be connected.

| Key | Default with no `team.json` | Source |
|---|---|---|
| `roles` | `{planning: "auto", qa: true, audit: true}` — planning always runs (one card per feature area; `false` is refused), QA cards and the audit on | `teamconfig.mjs` (`TEAM_DEFAULTS.roles`) |

What you don't get without it: no dispatch gate, so an inline write to a path like `src/**` is
never redirected into `tm_open` (`install`'s Dispatch gate section — no file means no gate); no
project-pinned defaults, so every run uses the table above instead of a project's own choices;
no `.claude/conventions/` for plan/setgoal/implement/draft to read against. Run `install` any
time afterward to add these — it never has to precede a run.

## Standing Mandates

- NEVER call `team_status({full: true})` on a run. One node at a time: `detail_path`, or `team_status({full: true, node_id})`.
- With the teams mod loaded (Claude Code 2.1.292+, interactive), do not poll `team_status` for progress: the status line and toasts report it, and `/teams-status` opens the pane. The rule above holds without the mod.
- ALWAYS read `state`. A judging node can return `stage_ok: true` and still be `failed` — that is the gate working, not an error to route around.
- A blocked run is a result — report what failed and stop there. NEVER do a node's work yourself to force completion, NEVER reopen a run to get past a gate that rejected the work, and NEVER end the report by offering the user a way around it: no raised retry budget, no relaxed acceptance criteria, no override outside the harness. `reset_capacity` is for spent quota, not a retry-budget reset.
- `isolated: true` only when you created or were handed a private worktree holding this run alone. A user asking to keep work off main is a request, not evidence — with no worktree, pass `isolated: false` and say in the report that attribution comes back `null` because of it.
- A `self` node's payload is the fresh agent's returned JSON, relayed verbatim. NEVER author or soften it.
- NEVER pull the goal-spec, handoffs, gap text or evidence into this context — every tool already returns the one-line verdict you report from. This is the rule the design exists for.
- The `report` node writes the run's account, not you. Relay it; NEVER rewrite it, and never substitute your own narration for a report node that ran.
- No Fable/Astra without an explicit user model request. No token, spending, or turn caps beyond the gate retry budget and process timeouts that already exist.

## Process

```
tm_open({
  request, cwd, isolated, flow: "auto",
  vendor: "auto", allocation: "balanced",
  host_vendor, host_model, native_models
})                                               -> task_id, state, docs_dir
```

Prefer `tm_run` over `tm_open` when you do not even want the `state` field back, only a pointer: same open, same daemon, `{task_id, run_id, docs_dir}`.

After this you watch; you never drive. Then `tm_wait({task_id, cursor, max_ms: 60000})` in a loop (states, the open-and-drive overview and size notes: `references/watch.md`).

**Never sleep, never schedule a background check, never end your turn while it is running.** You
are a headless session: it ends the moment you stop calling tools, and the daemon and its drivers
go on building into a workspace nobody is waiting for. The blocking `tm_wait` call is the only
thing holding you open — a real run died at one minute saying "I'll check again in about four
minutes", and everything it was waiting for finished long after it was gone.
If you clean up (`tm_clean`), do it only after `tm_wait` reads a terminal state (complete, partial, blocked, cancelled), or call `tm_clean({task_id, wait: true})`; never on a running task.

`isolated` is true only when you created or were handed a private worktree holding this run
alone; it travels straight into each package's own dispatch under an L task. When the user has said, in
their own words, that the request must be split — "패키지별로 나눠서", "one worktree per
package", "these are separate deliverables" — pass `size: "L"` and `size` is recorded as pinned,
not measured; "one run, don't split it" pins `size: "S"`. Do not re-measure: `plan` in the graph run returns `size` too, and if it says L where the
daemon's own `size` judgment said S, that goes in the report as an observation — the run still
proceeds as one graph.

Every graph run it
opens — the manager's own package dispatches — is still driven by
its own spawned headless session running `references/loop.md` (a size-S task's harness driver runs
the graph:orchestrate / harness skills instead); you never call
`team_next`/`team_run`/`team_submit` yourself, and now you never call `tm_next`/`tm_submit` for a
manager node either. `tm_next`/`tm_submit`/`tm_retry` still exist for the rare case you need to
intervene by hand (a human decision the daemon cannot make), and stay safe to call alongside a
running daemon.

## Output Template

```
## <request>

run: <run_id>   state: <complete|blocked>   nodes: <done>/<total>

| node | vendor | stage_ok | note |
|---|---|---|---|
| implement:U1:1 | codex | true | isolated |
| test:U1:1 | codex | true | verified |
| gate:U1:1 | self | true | 95% |

### Not done
<failed, skipped or unreachable nodes, and why — including any that fell back to self. No workaround suggestions.>

### Report
<the report node's handoff, relayed verbatim. Omit this section only when no report node ran.>
```

The table and `### Not done` are yours — run bookkeeping, written from verdicts. `### Report`
is the report node's own text, passed through untouched. A run whose retry budget ran out is
not blocked: the report node runs over the `unreachable` set and its text is `### Report`. When
the run does end blocked, no report node ran: say what failed and stop, and do not write the
missing section yourself.

## Do not pull the payload into your context

This is the rule the design exists for. The goal-spec, subgoal acceptance, upstream
handoffs, prior rejection feedback, changed-file lists and evidence all live in the
graph. Every tool returns a one-line verdict instead: `node_id`, `stage`, `vendor`,
`state`, `stage_ok`, and a short `reason` when it failed.

You do not write node prompts. `team_run` composes them from graph state; passing one
is not possible on purpose.

## Routing

This skill opens with `allocation: "balanced"`. Pass `host_vendor` (`claude` or `codex`),
the actual driving `host_model`, and `native_models` (the models fresh native agents can
select). Omit host identity only when native agents are unavailable. Never claim model
selection support that the host does not expose.

The broker prefers the driving host for plan/setgoal/critique/review/gate and the other
vendor for implement/test/draft/report. `team_next` returns the executor, model, and
routing reason; the assignment persists until completion or interruption.

Everything past the entry lives in `references/`:

| need | read |
|---|---|
| the loop itself: dispatch, retries, progress mirror, verdicts, rules | `references/loop.md` |
| the watch loop, states, size notes | `references/watch.md` |
| running with no `team.json`: defaults, what is lost | `references/no-install.md` |
| the optional brainstorm before `tm_open` | `references/brainstorm.md` |
| following a task the daemon is driving: worktrees, folds, `tm_retry`, integrate | `tm_status`/`tm_board`/`tm_ticket`/`tm_events` — read-only, safe from any session |
| a card waiting on a person — pinned work (`assignee: "human"`, `tm_assign`), on an `interactive` run a decision (`ask`) or an accept/reject a `human_gates` stage is waiting on | `status`/`take`/`submit` — thin skills over `tm_inbox` (read-only, safe from any session), `tm_assign` (pin/release) and `tm_submit({task_id, key, payload})` (answer one). Both writes touch only the one card named — never a node the daemon or a package driver is itself working — so all three are safe to call alongside a running daemon too. |
| a live look at the same task instead of tool replies | `/teams-status` (with the mod); `node teams/scripts/view.mjs --once --task <task_id>` (Codex, headless, older Claude Code) — read-only text tree |
| legacy `ordered` mode, per-stage `policy`, `native_models`, provenance | `references/routing.md` |
| working directory, snapshot identity, briefing scope | `references/handoffs.md` |
| quota reporting, checkpoints, `reset_capacity` | `references/capacity.md` |

A usage limit is `failure_kind:"quota"`, never an ordinary failure — submit it that way, and
call `team_next` for the alternate route.

## What Claude Does / What You Do

| Claude | You |
|--------|-----|
| Sizes, then runs the loop — or the task — and reports from the verdicts | Nothing during a `team_run` — it blocks |
| Treats missing tools or a failing `tm_open`/`team_open` as a stop, not a licence — see "Running without install" above; never does the work itself | Read the full history in `.teams_output/broker/` (one run) or `~/.harness/tasks/<task_id>/` (a task) if you want it |

## Related Skills

- `develop` — the same loop with the flow pinned to code work
- `document` — the same loop with the flow pinned to written artifacts
- `harness` — the six-stage contract this flow implements
- `install` — connect or verify the teams MCP before running this flow
- `status` — what's waiting on a human, across every run this session can see
- `take` — claim a card for yourself
- `submit` — record your answer once you've done a card's work
