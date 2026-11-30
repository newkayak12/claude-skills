---
name: install
description: >-
  Use when installing teams into a project: team.json, the dispatch gate, conventions. Not for
  running a task; use teams:orchestrate.
scenarios:
  - "이 프로젝트에 teams 설치해줘"
  - "team.json이랑 dispatch 게이트 설정해줘"
  - "Install teams into this project"
  - "Set up team.json defaults and the dispatch gate here"
compatibility:
  required:
    - node-18+
related:
  - orchestrate
  - remove
  - patch
  - harness:install
---

# install — team.json, the dispatch gate, and conventions

Connect the node-graph engine already shipped by this plugin and scaffold the project-owned
files that give it defaults. Do not copy, regenerate, or fork the engine: `mcp/broker.mjs`,
`mcp/graph.mjs`, `mcp/taskmanager.mjs`, `mcp/teamconfig.mjs`, and the bundled Codex adapter
remain plugin-owned and are updated with the `teams` plugin. The deterministic file work is
delegated to `install.mjs` so it runs identically every time; this skill owns the judgment.
What install buys over a bare run, the install modes (marketplace vs `.mcp.json`) and the
vendor check: [references/modes.md](references/modes.md).

## Process

1. **Judgment, before running anything.** Inspect the project's languages and source roots and
   propose dispatch patterns (e.g. `src/**`, `packages/**`); confirm them with the user. Ask
   which `roles` to keep on (`qa`, `audit`) — both default ON; what they and `roles.planning`
   do: [references/modes.md](references/modes.md). If harness is already installed in this
   project, say so: `.claude/conventions/` and the session-marker directory are shared between
   the two plugins. Ask whether a reference project exists (a codebase whose style the team
   should follow; a path or repo). Default **No**.
2. Run:
   ```sh
   node "<plugin>/skills/install/install.mjs" '{
     "projectDir": "<abs project path>",
     "dispatch": {"paths": ["src/**"], "min_chars": 400, "allow": []},
     "team": {"goal_threshold": 90, "roles": {"qa": true}},
     "refresh": false
   }'
   ```
   Omit `dispatch` to skip the gate file entirely (no file means no gate).
3. Treat the printed report JSON as ground truth, not your own judgment. Report, per action,
   whether `team.json`, the dispatch file, each convention file, the CLAUDE.md block, and
   `.gitignore` came back `created`, `kept`, `present`, `appended`, `refreshed`, `unchanged`, or
   `skipped`.
   - Reference project named in step 1 and conventions created or kept: run
     `develop:like-my-code` on it into `.claude/conventions/` when `develop` is available. If a
     convention file came back `missing-src` (the plugin lacks its template), skip like-my-code and report it; never fail the install.
     What to tell it ([references/modes.md](references/modes.md)). Report: ran / declined /
     skipped: develop absent / skipped: missing-src.
4. **Tool discovery** — confirm all sixteen tools are visible (six `team_*`, ten `tm_*`; names
   in [references/modes.md](references/modes.md)). If any are missing, tell the user to reload Claude Code — this is
   the install gate; do not open a real task just to test setup. Once a task is open, main
   watches it with `tm_status({task_id})` and never drives a node itself.
5. `"refresh": true`: after a plugin version bump only ([references/modes.md](references/modes.md)).

## Dispatch gate (optional)

A shipped `PreToolUse` hook does nothing until `.claude/teams-dispatch.json` exists (step 2
writes it from `dispatch`; shape and rationale: [references/modes.md](references/modes.md)).
With that file present, a write to a gated path is denied **while no task is open**, and the
message tells the session to call `tm_open` instead. Once a task is open every write passes —
nodes have to write.

## Output Template

```
install — <projectDir>: team.json, dispatch, <convention files>, CLAUDE.md block, .gitignore
  each created|kept|present|appended|refreshed|unchanged|skipped
like-my-code: ran|declined|skipped: <why>   tools: 16/16 visible
```

## What Claude Does / What You Do

| Claude | You |
|--------|-----|
| Proposes dispatch patterns and role toggles; optionally runs `develop:like-my-code` for a reference project | Confirm the dispatch patterns and roles; say whether a reference project exists |
| Runs `install.mjs` for every deterministic file op, confirms tool discovery (`node --version` >= 18; project-local mode: the server path exists) | Commit `.claude/team.json`, `.claude/teams-dispatch.json`, `.claude/conventions/`, and the CLAUDE.md block so the gate applies team-wide |
| Reports honestly from the script's JSON | After a plugin version bump, re-run with `"refresh": true` to backfill new `team.json` keys |

## Related Skills

- `orchestrate` — drive a request through the connected graph
- `remove` — uninstall what this skill wrote
- `patch` — prepare a teams plugin source release
- `develop:like-my-code` — optional: derive conventions from a reference project
- `harness:install` — the harness's own project installer (shares conventions and marker dir)
