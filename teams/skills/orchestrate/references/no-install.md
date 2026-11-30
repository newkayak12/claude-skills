# Running without install

`install` is optional. This skill, `develop`, `document`, `plan`, and `qa` all run through
`tm_open`/`tm_run` against the `teams` MCP server alone; none of
them needs `.claude/team.json` to exist first. The one prerequisite that is not optional: that
MCP server must be connected. If any `tm_*`/`team_*` tool is missing, that is a stop —
install or update the `teams@newkayak12-claude-skills` plugin and reload Claude Code. This is a
session-connection problem, not a missing `team.json`, and running `install` will not fix it.

With no `team.json`, a run falls back to `TEAM_DEFAULTS` (`teams/mcp/teamconfig.mjs`; precedence
is built-in defaults < `team.json` < an explicit `tm_open` argument — a missing file is the
normal no-config case, not an error). What matters on a first run:

| Key | Default with no `team.json` | Source |
|---|---|---|
| `roles` | `{planning: "auto", qa: true, audit: true}` — planning always runs (one card per feature area; `false` is refused), QA cards and the audit on | `teamconfig.mjs` (`TEAM_DEFAULTS.roles`) |
| `qa_rounds` | `2` | `teamconfig.mjs:31` |
| `max_parallel_teams` | `2` | `teamconfig.mjs:22` |
| `docs_dir` | `.teams_output/team` | `teamconfig.mjs:53` |

What you don't get without it: no dispatch gate, so an inline write to a path like `src/**` is
never redirected into `tm_open` (`install`'s Dispatch gate section — no file means no gate); no
project-pinned defaults, so every run uses the table above instead of a project's own choices;
no `.claude/conventions/` for plan/setgoal/implement/draft to read against. Run `install` any
time afterward to add these — it never has to precede a run.
