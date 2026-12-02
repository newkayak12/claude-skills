# agents

**English** · [한국어](KOR.md)

Skills for handing work to other agents instead of doing it all in one context. The three cover
the sequence that multi-agent work actually follows: cut a large, vague task into subtasks with
clear boundaries and ready-to-paste prompts; fan independent jobs out concurrently, each on the
persona it calls for; or walk a written plan task by task with a fresh subagent per task and a
two-stage review after each. What they share is a stance — an agent only succeeds when its scope,
inputs, constraints, and output shape are stated up front, and its "done" is settled by evidence
rather than its own summary.

## Install & Uninstall

```bash
/plugin install agents@newkayak12-claude-skills
/plugin uninstall agents@newkayak12-claude-skills
```

> **trophy rides along.** From this version, the first interactive session after you install or update this plugin installs [trophy](../trophy/README.md) (achievements) once, in user scope, if you don't have it. Nothing is sent until you say yes; uninstalling trophy is respected (it is never reinstalled). To opt out beforehand: `mkdir -p ~/.claude/plugins/.newkayak12-trophy-ride.done`. Needs `sh` (Windows without one is not covered).

## Which skill do I want?

| I want to… | Skill |
|---|---|
| Split one big or fuzzy task into agent-ready subtasks with written prompts | `agent-task-decomposer` |
| Run several unrelated jobs at once, each on a matching specialist | `dispatching-parallel-agents` |
| Execute a plan task by task, fresh subagent + review each time | `subagent-driven-development` |
| Get an independent second opinion from Codex, from Claude Code | `use-codex` |
| Get an independent second opinion from Claude, from Codex | `use-claude` |
| Clean up leftover git worktrees, keeping unmerged or dirty work | `worktree-cleanup` |

## Skills

### `agent-task-decomposer`

Turns a task that is too large or too vague for one agent into bounded subtasks, then writes the
prompt for each. It maps the full task, cuts along a real seam (domain, artifact, phase, or
component), draws the dependency graph, isolates the context each subtask needs, and only then
writes prompts. It refuses to decompose an ambiguous task — it asks one focused question first,
because a precise decomposition of a fuzzy goal produces precise confusion.

```
This "add team workspaces" feature is too big to hand to one agent. Break it into
subtasks with dependencies mapped, and write the prompt for each one.
```

Every generated prompt carries five elements — concrete goal, explicit inputs, hard constraints,
output format, verification step — and the decomposition is emitted as:

```
## Task Overview
## Dependency Graph
## Subtask N: [Name]
**Runs:** [immediately / after Subtask X completes]
**Input:** …  **Output:** …
### Optimized Prompt
```

Granularity guide: a 30-minute task is 1–2 subtasks, a half-day task 3–5, a multi-day task 5–10
with each half a day or less.

Hand-off: gate the plan first via `planning:executing-plans`, then run independent layers with
`dispatching-parallel-agents` and sequential subtasks with `subagent-driven-development`.

### `dispatching-parallel-agents`

A job allocator for 2+ independent jobs: it fans them out concurrently and mounts the best-fit
persona on each — SQL work to a database optimizer, a flaky test to a flaky-test analyst, a UI bug
to a frontend agent, no clean match to general-purpose. Not for related jobs where fixing one may
fix another, jobs that need full system state to understand, or agents that would edit the same
files — investigate those together instead. It is horizontal fan-out of unrelated jobs, the
opposite axis from the harness's fixed vertical stages over one goal.

```
Three separate things are broken: a p99 regression on GET /orders, the cart badge not
updating after remove, and agent-tool-abort.test.ts failing on timing. Different causes,
different files — dispatch them in parallel to matching specialists.
```

The gate: `0. INDEPENDENCE` (no shared files, no causal link) → `1. ALLOCATE` (job signal →
persona) → `2. DISPATCH` (isolated agents, in parallel) → `3. GATHER` (conflict check, full
re-run, verdict via `completion:verification-before-completion`). Persona matching is dynamic —
match on the job's dominant signal, not a fixed registry. Prefer `isolation: "worktree"` for each
file-writing agent when the runtime supports it; otherwise the step-0 no-shared-files check is the
fallback.

### `subagent-driven-development`

Executes an implementation plan in the current session: one fresh subagent per task, then a spec
compliance reviewer and a code quality reviewer dispatched in the same turn, with the task marked
done only when both pass in the same round. Tasks run one at a time in plan order, so later tasks
can build on earlier ones. Use it when you have a plan and want to stay in this session;
`planning:executing-plans` gates the plan and routes its sequential or dependent steps here. Use
manual execution when there is no plan yet.

```
Here's the plan in docs/plans/workspace-invites.md. Run it task by task with a fresh
subagent each time and two-stage review, and don't move on until both reviewers pass.
```

Bundled prompt templates: `implementer-prompt.md`, `spec-reviewer-prompt.md`,
`code-quality-reviewer-prompt.md`. Implementers report one of four statuses, each handled
differently:

| Status | Handling |
|---|---|
| `DONE` | Proceed to review |
| `DONE_WITH_CONCERNS` | Read concerns; fix if they touch correctness or scope, else note and review |
| `NEEDS_CONTEXT` | Supply the missing information, re-dispatch the same prompt |
| `BLOCKED` | Change something — more context, stronger model, smaller task, or surface the plan gap. Never retry unchanged |

Re-review routing: spec issues → both reviewers re-run; spec already passed with quality issues
left → only the quality reviewer re-runs. Never start on `main`/`master` without consent, never
dispatch two implementers in parallel, never let a self-review stand in for a review.

**Harness-aware dual mode.** `subagent-driven-development` is written to run two ways: standalone
as above, and as an executor the harness's SetGoal stage can optionally map onto a subgoal
(`harness:harness` → "Optional skill integrations"). Nothing is pre-wired — the harness runs
without it, and it runs without the harness.

### `use-codex` · `use-claude`

A second opinion from the other model, read cold. The asking side writes a brief with the question
and the material — never its own answer, so the other model cannot just agree with it — and
`scripts/ask.mjs` runs `codex exec` or `claude -p` read only: Codex in its read-only sandbox with no
MCP server, Claude with only Read, Grep and Glob. Neither keeps a session, and a second opinion never
asks for a third. The two answers are then set side by side, each disagreement settled by a file, a
test or a command, and only what survives is acted on.

```
codex한테도 물어봐줘 — 이 마이그레이션 계획에서 놓친 위험 있는지
```

Where Codex's sandbox cannot start (bwrap under restricted user namespaces, Ubuntu's default), the
script says so instead of passing on an empty answer; `--attach <files>` puts their text, with line
numbers, into the brief so Codex needs no tool.

From 1.3.0 the other model can also do the work when you ask for it (`codex한테 시켜`): `--act`
bypasses permissions (Codex `--dangerously-bypass-approvals-and-sandbox`, Claude
`--permission-mode bypassPermissions`), so it edits and runs commands in `--cwd`. The result lists
the git status lines it changed and whether HEAD moved, and the asking side reads the diff and reruns
the check before calling it done. Read only stays the default. Tests:
`node --test agents/scripts/test-ask.mjs`. 1.3.1: `think:brainstorming --debate` and
`think:devils-advocate` call `ask.mjs` on their own; both skills name them as callers. 1.3.2 — Codex: the Claude-only trophy startup hook no longer runs in Codex (Codex dropped its args and ran bare `sh` on the hook JSON, exit 127); the plugin now ships a Codex overlay (`.codex-plugin/`, `hooks/codex.json`). 1.4.0 — new skill `agents:worktree-cleanup`: classifies linked worktrees (merged, cherry-picked, dirty, unmerged, prunable), removes only merged and clean ones with `--apply`, pins lost work to `rescue/` branches first.

### `worktree-cleanup`

Cleans the git worktrees an agent run leaves behind, in any repo. It classifies every linked
worktree as `dirty`, `ignored only`, `merged`, `cherry-picked`, `prunable`, `locked` or `running`
(or `unmerged`), and removes only the ones that are merged or cherry-picked onto the base and
clean. A worktree holding nothing but git-ignored files reads `ignored only` and is removed when
merged; its reason lists every ignored path the removal deletes. Merged means on `origin/main` or
on local `main` (footer `base origin/main+main`). A teams task's worktree is `running` while its
task is live and is left alone (`tm_clean` if no daemon is alive); a finished task's worktree is
merged or cherry-picked gets action `tm_clean` (the skill runs `tm_clean({task_id})`; the script
leaves it), else it is kept with its reason. `--wait` polls until running teams tasks finish, then
cleans. Dirty, unmerged and locked work is kept
and reported with the reason (a gone branch is a reason, not a status). Work a removal would lose is not dropped: the tip of a worktree or branch this run removes
or finds missing, when it has commits not on the base, is pinned to `rescue/<name>` first. Other
unreachable history, such as amended commits or dropped stashes, is not pinned. It is a dry run by
default and prints a kept/removed table;
`--apply` does the removals.

```
워크트리 정리해줘 — 머지된 건 지우고, 작업 중이거나 머지 안 된 건 그대로 둬
```

Script: `agents/scripts/worktree-cleanup.mjs` (`--repo`, `--base`, `--apply`, `--json`, `--wait`, `--interval`, `--max-wait`). Tests:
`node --test agents/scripts/test-worktree-cleanup.mjs`.

## Related plugins

- `planning:executing-plans` — gates a plan and routes it in ordered dependency layers — independent steps to `dispatching-parallel-agents`, sequential ones to `subagent-driven-development`.
- `completion:verification-before-completion` — settles every "done" claim with isolated evidence.
- `harness:harness` — fixed vertical stages over one goal; these skills are the horizontal axis.

---
