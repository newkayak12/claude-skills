# install — detail moved out of SKILL.md

## What this buys you

A team already runs with no setup at all — every run skill's own "Running without install" note
(`../orchestrate/SKILL.md`) covers the bare `TEAM_DEFAULTS` a project gets with no
`.claude/team.json`. This skill buys three things that path does not have: the dispatch gate (a
write to a gated path is redirected into `tm_open` instead of landing directly — see "Dispatch
gate" in SKILL.md), defaults pinned to this project instead of the plugin's built-in ones, and
`.claude/conventions/` for plan/setgoal/implement/draft to read against. None of it has to
precede a run; add it whenever the project is ready to commit to it.

## Roles and planning (Process step 1)

Planning is not a choice: it
always runs (_repo/docs/plans/2026-09-28-teams-cards-everywhere.md C5; `planning: false` is refused
with a note). The EPIC's plan stage splits the request by feature, one planning card per area
(PRD investigate → draft → revise → gate) writes that area's section, and `plan-integrate`
merges them into one PRD whose user stories feed shape's packages; `roles.planning` only picks
the cards' chain (`true`, `"light"`, `"auto"`). `audit` adds a second planning pass
(`audit → gate`) after integration, which cross-checks the built result against the merged
user stories and files a STORY for each one still unmet. `qa` adds one QA card per feature
area between `integrate` and `gate:goal`, each on the integration tree, to run a QA pass before
the goal gate judges it; a round's defects are filed as STORYs too, and the EPIC loops back
through integration (capped by `qa_rounds`, which caps audit rounds as well).

## Reference project and conventions (Process step 3)

Tell it how teams folds `.claude/conventions/**`: plan/setgoal see each file's path and
first heading only; implement/draft get a file's full text only when its path or first
heading names an extension or directory of the subgoal's target files; planning/manager
get all full text. The whole block is cut at 4000 chars (truncated with a marker, not
dropped), so the total of all convention files must stay <= 4000 chars. Have it put the
language extensions and source dirs in the `coding.md` first heading, so implement
matches it, check the length after writing, and trim the lowest-ratio rules first;
evidence stays in the chat report. If `develop` is not installed, skip and print
`/plugin install develop@newkayak12-claude-skills`; never fail the install.

## Install modes

Prefer the marketplace plugin. Its plugin manifest already registers the `teams`
stdio server (`team_*`, `tm_*` and `wiki_*` tools), so installation should not add project files beyond what
`install.mjs` writes. Ask the user to install or update `teams@newkayak12-claude-skills`
and reload Claude Code if needed.

Use a project-local connection only when the user explicitly wants to run from a source
checkout instead of the marketplace plugin. Merge this entry into the target project's
existing `.mcp.json`; preserve every unrelated server and use an absolute path:

```json
{
  "mcpServers": {
    "teams": {
      "command": "node",
      "args": ["/absolute/path/to/teams/mcp/server.mjs"]
    }
  }
}
```

The task manager keeps its state under `~/.harness/tasks/` (override with `HARNESS_TASKS_DIR`),
never under a project. It needs the project to be a git repository: each package of a large
request runs in its own `git worktree` branched from HEAD.

Do not use `${CLAUDE_PLUGIN_ROOT}` in a project-owned `.mcp.json`; that variable belongs to the
plugin's own manifest. Do not register both marketplace and project-local copies: two servers
exposing the same `team_*` tools make routing ambiguous.

## Dispatch gate detail

The plugin ships a `PreToolUse` hook, installed with it — nothing to register. It does nothing
until `.claude/teams-dispatch.json` exists, which `install.mjs` now writes from the
`dispatch` argument (step 2) instead of by hand:

```json
{"paths": ["src/**", "packages/**"], "min_chars": 400, "allow": ["**/*.generated.*"]}
```

The point is the handoff at the start: the driving session dispatches the
work rather than doing it inline, which keeps its context flat and puts every change through a
gate, a reviewer of a different identity, and its own branch. Every field is optional, no file
means no gate, and the hook fails open on any error.

## Tool discovery (step 4)

Six `team_*` tools (`team_open`, `team_next`, `team_run`, `team_submit`, `team_retry`,
`team_status`) and ten `tm_*` tools (`tm_open`, `tm_next`, `tm_submit`, `tm_retry`, `tm_status`,
`tm_events`, `tm_board`, `tm_ticket`, `tm_docs`, `tm_clean`).

## Refresh (step 5)

`"refresh": true` only backfills keys a newer plugin version introduced into an existing
`team.json`; it never changes a value the project already set. Use it after bumping the
plugin version, not on a routine install.

## Verification, vendor check (step 3)

If a later task uses a named vendor, verify that vendor separately. `orchestrate` uses
balanced allocation: reasoning prefers the driving host/model, Implement/Test prefer the
other vendor's efficient model. It declares `host_vendor`, `host_model`, and supported
`native_models`; external executors pass readiness checks. Fable/Astra require explicit
model requests. Verify that role isolation is available before running work; an MCP
connection alone does not provide new AI sessions. A bare `tm_open({vendor: "auto"})` call
stays on `self`; a named vendor fails instead of silently degrading.
