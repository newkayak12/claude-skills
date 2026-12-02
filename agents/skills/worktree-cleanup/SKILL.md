---
name: worktree-cleanup
effort: low
description: >-
  Use when leftover git worktrees need cleaning without losing work. Triggers: "워크트리 정리해줘",
  "worktree 청소", "다 끝난 worktree 지워줘", "clean up worktrees", "prune merged worktrees".
compatibility:
  optional: []
scenarios:
  - "워크트리 정리해줘, 머지된 것만 지우고 작업 중인 건 남겨"
  - "worktree 청소해줘, 뭐가 남아있는지 먼저 보여줘"
  - "Clean up the worktrees in this repo, keep anything unmerged"
  - "Prune merged worktrees and tell me what you kept and why"
---

## Standing Mandates

- ALWAYS dry run first and show the table before `--apply`. The script changes nothing without `--apply`.
- NEVER `--force` a worktree remove or `git branch -D` before the commit is confirmed on the default branch (ancestor of base, or every `git cherry` line `-`). The script does this check; do not do it by hand around it. A worktree with only ignored files reads `ignored only` and is removed when merged; ignored files cannot be recovered from git, so the confirm step names every ignored path the apply would delete (paths may be quoted by git). A failed remove keeps the worktree; the script never forces.
- Work lost before this run (deleted branch, pruned worktree) is found with `git fsck --unreachable --no-reflogs` and pinned by hand: `git branch rescue/<name> <sha>`.
- NEVER delete dirty, unmerged or locked work. Report it as kept, with its reason.
- Work a removal would lose (a commit on no kept ref and not on base) is pinned to `rescue/<name>`, never discarded. Unrelated unreachable history (amends, dropped stashes) is not pinned.

# Worktree Cleanup — remove what is merged, keep the rest

## Process

1. **Dry run** from the repo (main checkout or any linked worktree):
   ```sh
   node <this skill's dir>/../../scripts/worktree-cleanup.mjs [--repo <dir>] [--base <branch>] [--json]
   ```
   Base defaults to the `origin/HEAD` target and its local branch (merged on either counts), else `main`, else `master`; exit 2 means no base or not a git repo.
2. **Read the table.** Explain each kept row in one line: main, current, dirty, locked, unmerged (with the commit count), `running` (a live teams task, left alone; `tm_clean` if no daemon is alive). A finished teams task's kept row is handed to `tm_clean`. Name any rescue it lists.
3. **Confirm** with the user what will be removed and rescued, naming every ignored path the apply would delete. Skip only if they already asked to apply.
4. **Apply**: the same command with `--apply`.
5. **Show the end state**: `git worktree list`, `git branch --list 'rescue/*'`, and a fresh dry run.

## Output Template

```
| Worktree | Branch | Status | Action | Reason |
|---|---|---|---|---|
| ../wt-a | feat/a | merged | removed | HEAD 1a2b3c4 is on main |
| ../wt-b | feat/b | cherry-picked | removed | 2/2 commits patch-equivalent on main |
| ../wt-c | feat/c | dirty | kept | 1 modified, 1 untracked |
| ../wt-d | feat/d | unmerged | kept | 3 commits not on main |
| ../wt-e | feat/e | ignored only | remove | 2 ignored: .env, node_modules/; HEAD 5d4c3b2 is on main |
| ../wt-f | E-1a2b3c4d/x | running | kept | teams task E-1a2b3c4d running; if no daemon is alive, tm_clean(…) |
Rescue: rescue/9f8e7d6 (subject …) | none
removed 3 · kept 3 · rescued 0 · base origin/main+main · dry-run|applied
```

## What Claude Does / What You Do

| Claude | You |
|---|---|
| Runs the dry run, explains every kept row | Say which repo, and a base if it is not the default |
| Applies only after the table is shown and confirmed | Confirm, or say "apply" up front |
| Reports rescue branches and the end state | Decide what to do with kept and rescued work |

## Related Skills

- `agents:dispatching-parallel-agents` — leaves worktrees behind
- `agents:subagent-driven-development` — leaves worktrees behind
- `completion:verification-before-completion` — check the end state before calling it clean
