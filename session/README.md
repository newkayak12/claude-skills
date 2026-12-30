# session

Shows what a Claude Code session left behind (files changed, commits, denied calls, longest gap between tool calls), shows it again as a band on your next start, lists stray `claude -p` children and stops one safely, guards dangerous commands and secret writes, keeps `/memo` notes, keeps a recap made by `/handoff` for `/last-recap` and `/lessons` (and, if you turn it on, clears the conversation at a set context % starting from that handoff: `/auto-clear`), times tasks and shows the cost, shows every open session on one `/board` (with its harness, graph and teams runs), tells the other sessions of a repo when main moves, warns when an Agent call names no model, and stops unfinished agents with `/reap`. Version `0.11.0`. Requires Claude Code 2.1.292+ (hooks module). It needs nothing else from this marketplace.

## Install
```
/plugin install session@newkayak12-claude-skills
```

> **trophy rides along.** From this version, the first interactive session after you install or update this plugin installs [trophy](../trophy/README.md) (achievements) once, in user scope, if you don't have it. Nothing is sent until you say yes; uninstalling trophy is respected (it is never reinstalled). To opt out beforehand: `mkdir -p ~/.claude/plugins/.newkayak12-trophy-ride.done`. Needs `sh` (Windows without one is not covered).

## /session
`/session` opens one pane with two views, switched by the buttons or keys `1` / `2`:
- **Retro `[1]`**: files Claude edited or wrote this session (with `+added -deleted` from `git diff --numstat`), commits made (hash and subject), denied tool calls (tool and reason), and the longest gap between two tool calls in one turn.
- **Orphans `[2]`**: `claude -p` children still running below this session, one row each: pid, command, age, `[stop]`. A line points to `/tasks` for background shells and subagents; this plugin does not list those. For the full diff of what changed, use `/diff`.

`/session retro` opens the Retro view; if nothing happened yet in this session it shows the summary the last session left.

![retro-pane](docs/images/retro-pane.png)
*Retro at 190 columns (fictional repo): a tinted card with the counts and the gap sparkline, then one dim box each for files, commits and denied calls. Open it when a turn ends to see what the session changed, or from the band's `[Retro]`.*

![retro-pane-110](docs/images/retro-pane-110.png)
*The same view at 110 columns: the sparkline drops to its own line and long text ends in `…`.*

### Charts by surface
Retro, the board's Sessions and Today tabs, `/session-denials` and `/memo` draw a chart above their text card. Where it goes depends on the surface: desktop, mobile and vscode get an **Svg**; the terminal gets a **Raster** when the pane body is at least 40 columns wide and tall enough (the card's rows plus 15); below that, or on a host that carries neither, you get the text card alone. The card and its rows are the same on every surface, and the buttons, keys and commands do not change. The `/reap-list` pane and its result stay plain Box/Text everywhere.

## Retro band
When a session ends, the summary is saved (also for `claude -p` runs). The next interactive start shows one row above the prompt: `last session: 4 files, 2 commits, 1 denied, longest gap 6m12s` with `[Retro]` and `[dismiss]`. Dismissing deletes the saved summary. Nothing is written to your repository.

## Stopping a child safely
`[stop]` sends one `SIGTERM` to one process, after these checks:
1. a fresh process table is read; the pid must still be below this session's process, and not the session itself or one of its ancestors;
2. its command and start time must equal what you saw (a reused pid is refused);
3. you confirm in a prompt that shows the full command;
4. the checks run again right before the signal.

No `kill -9`, no process groups, no pattern kills, no "stop all". A refusal shows a toast and sends nothing; a process that already ended just clears its row.

A wrapper shell and its `claude -p` child show as one row; `[stop]` targets the inner `claude -p`.

## Status line
The plugin keeps one status line: `⧗ N agent(s) · /reap` while this session has unfinished agents, `⧗ N claude -p child(ren) running` while children are alive (both updated at the end of each turn), and `guard: N denied` as soon as the guard denies something. The parts that apply are joined with ` · `, after the task and before the cost. The line is cleared only when all are empty; headless runs show nothing.

![status-line](docs/images/status-line.png)
*The status line after the guard denied a `.env` write: `guard: 1 denied · $0.11 · seven_day 35%`.*

![orphan-count](docs/images/orphan-count.png)
*A `claude -p` child started in the background: `⧗ 1 claude -p child(ren) running`.*

## Status line command
Where Claude Code honours the `settings.read` event for a user-tier plugin, the plugin adds a `statusLine` command that prints one line, in this order: model (cyan), time (yellow), branch (magenta), context % (blue), and 5h / 7d rate limits (green). It is the same text as the reference shell script it was ported from.

- It is added only when no settings layer sets `statusLine`. A `statusLine` of your own always wins.
- Turn it off in `/config` (`status_line` off), or set your own `statusLine`.
- Where the hook does not run (see Limits), run `/session:statusline`. It copies the status line scripts to a stable place in the plugin data dir and writes one `statusLine` entry that runs `node "<data dir>/statusline/statusline.mjs"` into your user `settings.json`. It first prints the settings path, the data dir and the current `statusLine`.
- The command writes the user-level `settings.json`, so a `statusLine` in project, local or managed settings still overrides it.
- `/session:statusline off` removes only the entry this command wrote, and the copied scripts. A `statusLine` that is not its own is left alone. `/session:statusline show` only prints the current state.
- A `statusLine` of your own is never replaced without asking. The command stops and asks; only after you say yes does it run `on --replace`, which saves the old value to `statusline/previous.json` in the data dir first. `off` does not restore it; the file stays there for you to copy back by hand.
- A plugin update does not replace the copy; rerun `/session:statusline` to refresh it. Run `/session:statusline off` before uninstalling the plugin, or the entry keeps pointing at the copied scripts.
- Not verified: whether the `/config` toggle takes effect live or needs a restart.

## Guard
Before a Bash command or a Write/Edit runs, the guard checks it against a few rules and asks you first (or blocks, see Modes). It works in every repo, including bypass-permissions sessions.

![guard-ask](docs/images/guard-ask.png)
*`hard-reset` rule: the guard asks Run / Cancel before `git reset --hard HEAD`.*

![guard-toast](docs/images/guard-toast.png)
*Cancel on a `secret-write` ask: the toast, and the reason the model gets back.*

### Rules
| Rule | Fires on | Default |
|---|---|---|
| `recursive-delete` | `rm` with recursive and force flags aimed at `/`, `~`, `$HOME`, the repo root, a parent of the cwd, or a glob of those | ask |
| `force-push-protected` | `git push` with `-f`, `--force`, `--force-with-lease` or a `+branch` refspec to `main`, `master`, `trunk`, the remote default branch, or `guard_extra_protected_branches`; a bare force push counts when the current branch is protected | ask |
| `hard-reset` | `git reset --hard`, `git clean -f` (not `-n`) | ask |
| `worktree-dirty-remove` | `git worktree remove --force` on a worktree with uncommitted changes | block |
| `secret-write` | Write/Edit to `.env` (not `.env.example`), `*.pem`, `*.key`, `id_rsa` and the like, credentials under `.aws`, `.ssh` and similar, or `guard_secret_paths` | ask |
| `running-script` | Write/Edit to a `.sh` file a process is running right now | block |

Commands are split before checking, so `cd x && rm -rf /` is caught and `grep -r "rm -rf" .` or `rm -rf node_modules` is not. A command it cannot parse passes.

### Modes
Set `guard_mode` in `/config`:
- `confirm` (default): rules marked ask show `Run` / `Cancel`; block rules deny with the reason.
- `deny`: ask rules also deny, with no question.
- `off`: nothing is checked. This is the escape hatch.

Bypass means no native prompts, not no safety net: the guard still asks under bypass. Headless runs (`claude -p`) have no one to ask, so every rule passes and nothing is logged.

### What it does not cover
Not a sandbox. `python -c`, `find -delete`, `dd`, shell aliases and scripts that do the same thing are not checked. Secrets are matched by path only; the content of a write is never read.

### Denial log
`/session-denials` opens a pane of denied calls, newest first, under a header with the guard mode and the stopped count (`confirm mode · 6 stopped`). Each stop is one row: the local time (HH:MM), the tool, what was called, the rule that stopped it, its source and a `copy` button, which shows the `/permissions` rule to add. The source reads by its mark and colour before its word: `✘` (red) `guard`, `○` (dim) `declined`, `●` (amber) `native`. A call too long for the pane is cut with `…`. Esc, `q`, or `/session-denials` again closes it. Each entry holds the tool, a redacted call (tokens, `NAME=value` pairs and URL passwords are masked; a file call stores only its path), the reason, the guard's rule id and the source. It lives in plugin storage, newest 200, and nothing is written to your repository. `log_enabled` turns it off. It also records native permission denials it saw; your own "No" in a native dialog is not logged.

![denials-pane](docs/images/denials-pane.png)
*`/session-denials`: eight stops, one row each, newest first, under a header whose bar splits them by source (guard, native, declined). After a toast or a refused call it tells you what was stopped, when, by which rule and from which source; `copy` shows the rule to allow it.*

## Memo
`/memo` keeps short notes that ride along with your next prompt, so the model sees them again after `/compact` or `/clear`.

### Commands
| Command | Does |
|---|---|
| `/memo` | open the Memo pane: a header with the note count, the size against the cap (`<n>/1200 chars`) and when the notes last went out with this conversation (`—` before the first send), then one note per line: its number, scope badge (`global` or `project`), text, age (`today`, `2d`), right-aligned in its own column, which turns yellow at 14 days (a hint to move the note to `CLAUDE.md`). Long text is cut with `…`; `+N not sent` counts stored notes the caps leave out. Esc, `q`, or `/memo` again closes it |
| `/memo add [--global] <text>` | add a note (project by default) |
| `/memo list` | open the Memo pane (headless: print the notes) |
| `/memo rm <n>` | remove note `n` as numbered in `list` |
| `/memo clear [--global]` | clear the project notes, or the global ones |

![memo-pane](docs/images/memo-pane.png)
*The Memo pane: one note per line with its scope badge and age (the age turns yellow at 14 days), the size against the cap (two gauge bars, yellow when notes are cut) and the last send in the header (`+N not sent` shows when the caps leave a note out). Open it before you add or remove a note to see what the model carries.*

### Scopes and caps
Two scopes: project (keyed by the repo root) and global. Caps count both together: 8 notes, 280 characters each, 1200 in total; an add past a cap is refused with the reason. A note is stale at 14 days. The injected block is a fixed header plus `[global]` notes then `[project]` notes. It is sent once per conversation and again after `/compact` or `/clear`, or after any change, from the next prompt.

Not CLAUDE.md, not auto-memory: notes are not files, are never written to your repository, and are not shared. Put lasting rules in `CLAUDE.md`; use a memo for something you want pinned for now.

## Smart compact
> **Deprecated on Claude Code 2.1.356.** The built-in auto-compact now covers it: on 1M models it compacts at about 367k tokens by default, `/autocompact <size>` sets the point, and it keeps the newest turns and precomputes its summary. `/smart-compact` only prints this notice; it no longer compacts, hooks a compaction or has `/config` rows. `/handoff`, `/last-recap` and `/lessons` keep working.

## Auto-clear
Off by default. When the context reaches a set percent at the end of an answer, it writes a handoff the way `/handoff` does (kept as the project's recap, Corrections merged into lessons) and then swaps the conversation for a new one whose only content is that handoff. It is off by default because it throws away the live conversation: a person has to turn it on. If the handoff cannot be written, nothing is cleared.

After a clear, a grey band above the prompt shows the handoff as a bullet journal: `•` open, `×` done with a commit, `–` note, `!` correction. It is at most 10 lines, `/last-recap` has the rest, and it goes away on your next prompt or Esc.

| Command | What it does |
| --- | --- |
| `/auto-clear` | status: on or off, threshold, current context %, the last check, a hold if one is set and how it releases |
| `/auto-clear on` · `off` | turn it on or off; `on` also releases a hold (an explicit retry) |
| `/auto-clear <5-95>` | set the threshold in percent of context tokens over `usage({breakdown}).context.breakdown.rawMaxTokens`, the window `/context` divides by; the model-window percent when that is unreadable (default 30); `60` and `60%` both work; anything else is refused and nothing is written |
| `/auto-clear reset` | delete the values the command stored, so the `/config` rows apply again; also releases a hold |
| `/auto-clear log` | open the board's Clears tab (headless: prints the log) |

**Precedence.** A value stored by `/auto-clear on`, `off` or `<n>` wins over the `/config` rows (**Auto-clear**, `auto_clear_enabled`, and **Auto-clear threshold (%)**, `auto_clear_threshold`), which win over the defaults (off, 30). So once the command has been used, `/config` has no effect on that value until `/auto-clear reset`. `/auto-clear` shows where each value comes from (`command`, `/config` or `default`). Set the threshold below the built-in auto-compact point (about 367k tokens; compare `/auto-clear` with `/context` to see that point as a percent on your build; `/autocompact <size>` moves it), or auto-compact acts first.

![board-clears](docs/images/board-clears.png)
*The Clears tab after a real run at threshold 5%: one check below it, one clear with the context before → after.*

**Where it runs.** Only at the end of an answer turn of the main thread in an interactive terminal session. Never for a subagent, never headless, and not on the desktop, vscode or mobile surfaces (the engine's session swap is terminal-only; there the run is logged as `skipped:surface`). The handoff is written off the turn, so the answer is never held.

**What a failed run changes.** `handoff-failed` (the fork did not answer) changes nothing. Once the fork has answered, the handoff is already kept as the project's recap and its Corrections already merged into the lessons. So if the conversation then moved or a turn started during the write (`stale`), a plugin vetoed the swap (`clear-skipped`) or the swap was refused (`clear-failed`), the conversation stays as it was but the recap and lessons are updated. A toast names the outcome and says that `/auto-clear on` retries.

**Latch and floor.** After a run that did not clear, a latch stops further tries (context only grows, so it would retry on every turn). After a clear whose new context is already at or over the threshold (the handoff plus `CLAUDE.md` is bigger than the threshold), a floor stops a clear loop. Both are one hold, shown by `/auto-clear`. It is released by any one of: a reading below the threshold, a changed threshold, a different session id (e.g. a manual `/clear`), or `/auto-clear on`.

**The log** keeps the newest 50 checks, shown on the board's Clears tab (and `/auto-clear log` headless): age, context % against the threshold, decision → outcome (`cleared`, `handoff-failed:<reason>`, `stale`, `clear-skipped:<by>`, `clear-failed:<reason>`, `error:<reason>`, `below`, `skipped:<why>`), and the context tokens before → after. The after count is filled at the end of the first answer in the new conversation, so it shows `?` until then. Agent and headless turns are not logged.

**What `/clear` does to the rest** (an auto-clear is the engine's own clear, so the same things happen):

| Thing | After an auto-clear |
| --- | --- |
| Session id | new; the old board row is removed and the retro summary saved, the new row appears at the next turn end |
| The handoff | kept again under the new session id, so a hot reload does not offer this session its own recap in a band |
| `/task` timer | keeps running (`⏱` stays in the status line); the session time restarts |
| `/memo` notes | sent again with the next prompt, in the new conversation's first message |
| Deferred tool schemas | gone; a tool loaded by search has to be searched again |
| Trophy consent (card 220) | not carried by this plugin: `/trophy-telemetry status` read `unasked (earlier yes — needs re-consent)` after the clear in the run; a pre-clear baseline of `yes (v3)` showed the clear itself drops it (the in-memory consent is not kept; nothing is sent until you say yes again) |
| Other plugin state | not checked here |

`/smart-compact` stays inert and deprecated since 0.18.0; auto-clear does not use it.

## Recap, handoff, lessons
A recap is made only by `/handoff`, and new lessons come only from it. It is kept for this project, the last one only. A start offers another session's recap in a band once: after Recap or dismiss it is not offered again, and a session never gets a band for the recap it wrote itself.

| Command | What it does |
| --- | --- |
| `/handoff` | make a recap now, keep it, open it on the board's Recap tab |
| `/handoff <session>` | same, and send it to that session (a peer session name or id) |
| `/last-recap` | open the project's last recap (under 7 days old) on the board's Recap tab |
| `/lessons` | open the "corrected more than once" lines collected from recaps (newest 20) on the board's Lessons tab; `/lessons clear` empties them |

In a headless run (`claude -p`) these commands print their text instead. On the next start a band shows `last recap of this project, <age>` with a **Recap** button that opens the board's Recap tab. Lessons are never written anywhere for you: move the ones worth keeping to `CLAUDE.md` yourself.

![handoff](docs/images/handoff.png)
*`/handoff`: the six-part recap, printed and kept.*

## Task timer
`/task <name>` starts a task, `/task` shows it, `/task done` stops it, `/task log` opens today's totals by name on the board's Today tab (headless: prints them). The status line shows `⏱ <name> 12m` while it runs, refreshed each minute; starting a new task finishes the old one.

## Cost
After each turn the status line shows the session's cost and the highest rate-limit use (`$1.23 · 5h 42%`). Set **Cost budget (USD)** in `/config` for one toast when the cost reaches it (0 = off).

![cost-budget](docs/images/cost-budget.png)
*Cost budget set to $0.01: the toast after the first turn, and the cost in the status line.*

## Prompt hint
Off by default (**Prompt hint** in `/config`). When on, a typed prompt of 20 characters or less that asks for work (fix/add/만들/고쳐…) and names no path, code or check gets one toast asking for scope or a check, at most every 10 minutes. The prompt itself is never changed.

![prompt-hint](docs/images/prompt-hint.png)
*Prompt hint on: `add logging` gets the scope/check toast; the prompt still runs.*

## Board
`/board` opens one pane for every open interactive session that has this plugin, the default place to see what the plugin knows. Tabs: **Sessions** `[1]`, **Recap** `[2]`, **Lessons** `[3]`, **Today** `[4]`, **Worktrees** `[5]` (`/board worktrees`), **Clears** `[6]` (`/board clears`); `[r]` refreshes the sessions or worktrees.

![board-sessions](docs/images/board-sessions.png)
*The Sessions tab (one session): a context bar tinted by how full it is, cost, and the three run cells. Open it to see which sessions are close to their context limit.*

![board-today](docs/images/board-today.png)
*The Today tab: the tasks finished today, each with its time bar (none yet in this capture). Open it to see where the day went.*

Each session row shows its branch, context %, cost, running task and three cells for the runs in its folder, in the words and marks of each plugin's own pane: `harness ● running 1/3`, `graph ○ blocked 4/9`, `teams ✔ finished 3/3`, or `–` when there is none. A live run names the command that shows its detail in that session (`/harness-status`, `/graph-status`, `/teams-status`). The board reads the run files itself, so it needs none of those plugins.

A session writes its row at start and after each turn, and removes it when it ends; a row not updated for 30 minutes is marked idle, and one older than a day is dropped. Rows are kept in this plugin's store on your machine only.

### Worktrees
One row per `git worktree list --porcelain` entry of this repo: branch (or detached), uncommitted count (ignored files not counted), merged into `main`, age of the last commit, and `in use` when an open board session's folder is inside it. A **Clean** button appears only on a row that is not the main checkout, is merged, has 0 uncommitted changes, is not in use and whose path exists; other rows say why (`unmerged`, `3 changes`, `in use`, `main`, `missing`). Clean asks `Clean` / `Cancel`, re-reads the row, then: copies each `<worktree>/.harness-run/<name>` to the main checkout's `.harness-run/<name>` (a name already there, or any copy failure, stops the clean before anything is removed), runs `git worktree remove` (never `--force`), then `git branch -d` (never `-D`; a refusal is reported and the worktree stays removed). One toast summarises the steps. Interactive sessions only.

## Agents
- **`/reap`**: lists this session's unfinished agents (pending, running, waiting, idle) and its `claude -p` processes, asks `Reap` / `Cancel`, then stops the agents with TaskStop (children of a stopped agent are skipped) and sends `SIGTERM` to the `claude -p` processes, never to their wrapper shells. It kills no process when this session's own process cannot be confirmed. The result is printed line by line (`stopped:`, `killed:`, `failed:`) and the status line is refreshed. Interactive sessions only.
- **`/reap-list`**: one pane of what a teams run left behind in this repo: `claude -p` drivers, judges and `daemon.mjs` processes, and `git worktree list` entries. Each row says whether it is `finished`, `live` or `other` (a process of no task here) and, for a worktree, `removable` or `keep` with the reason (`merged into main`, `task finished`, `unmerged`, `uncommitted changes`, `its task is still running`, ...). A task counts as finished when its ledger's last `daemon_done` / `clean` event says so, or, with no such event, when its `80-report.md` exists; a later `tm_retry` makes it live again. **Reap N** asks `Reap` / `Cancel`, then sends `SIGTERM` to the finished processes and runs `git worktree remove` on the removable worktrees; `refresh` (`r`) lists again, `q` or `/reap-list` again closes it. It never touches: the main checkout, a bare or locked worktree, a worktree with uncommitted changes (or one whose state cannot be read), one this session runs inside, one whose task is still running; this session's process, everything above it, the nearest `claude` (the engine) and the live daemon and drivers of the task it runs in, and a process whose pid was reused or whose command changed since it was listed. No `--force`, no `git branch -D`, no `pkill`/`killall`, no `SIGKILL`. Interactive sessions only; `/reap` above is unchanged.
  The same listing is a CLI that needs no mod: `node session/scripts/reap.mjs --list [--json]` prints it (`proc` and `tree` lines, or the items as JSON), `node session/scripts/reap.mjs --reap [--dry-run]` stops and removes (`--dry-run` prints `would stop:` / `would remove:` and changes nothing; otherwise `stopped:`, `removed:`, `skipped:`, `failed:`). Exit 0 when nothing failed, 1 when a stop or remove failed, 2 on a bad argument.

![reap-list](docs/images/reap-list.png)
*`/reap-list`: the Processes and Worktrees boxes, one row each with its state; nothing to reap here, so the Reap button is absent. Open it after a teams run to see what is left before you reap.*

- **Agent model guard**: an `Agent` call with no `model` (and not a `fork`) makes the subagent inherit the parent's model. Set **Agent model guard** (`agent_model_guard`) in `/config`: `toast` (default) warns and lets the call run, `deny` blocks it, `off` does nothing. Only the call's own `model` argument is seen, not one pinned in the agent's definition.

## Main moved
When a `git push` to `main` goes through in one session (`origin main`, `HEAD:main`, `x:main`, or a plain push while on main), every other open session of the same repository that was active in the last 30 minutes gets a message: `main moved to <sha> … Fetch before editing or bumping versions.` At most one message per session every 2 minutes; this session gets a toast `main moved: told N of M`. Headless runs send nothing.

## Status
- `0.19.3`: the recap behind /handoff and auto-clear gains a Facts section — versions, commits, test counts, percentages and verified causes — so a cleared session keeps exact values, not just the story. After an auto-clear, a grey band shows that handoff as a bullet journal.
- `0.19.2`: auto-clear no longer waits forever when an organization policy skips its `classic.Stop` hook: it records background shells, agents, monitors and workflows as they start, stops them before the clear, and lists them in the handoff. With the hook, nothing changes.
- `0.19.1`: auto-clear reads the context % as `/context` does (tokens over the compaction window), so a session at 28% no longer reads as 11% and skips its threshold.
- `0.19.0`: auto-clear (`/auto-clear`, off by default, 30%): at the threshold it writes smart-compact's handoff, runs `/clear`, and the new context is that handoff alone; it waits while a subagent or background task of this session is running, a failed handoff never clears, and `/config` off always wins (card 221).
- `0.18.0`: smart-compact is deprecated on Claude Code 2.1.356 and does nothing: no PreCompact hook, no threshold check or pre-write; `/smart-compact` prints a notice pointing to `/autocompact`. `/handoff`, `/last-recap` and `/lessons` are kept.
- `0.17.0`: the pane, board, retro and reap surfaces draw charts and cards where the surface carries them.
- `0.15.0`: `/session:statusline` writes the status line entry into your settings (and `off` removes it) where the plugin cannot set it itself.
- `0.14.1`: smart-compact writes a bridge file with the pre-written handoff, so the PreCompact hook reuses it where an org policy skips the mod's compact hook.
- `0.14.0`: a status line drawn by node (model, time, git branch, context %, 5h/7d limits), on by the `status_line` option unless you set your own statusLine; where a policy plugin skips the settings hook, set statusLine by hand.
- `0.13.0`: smart-compact writes the handoff ahead, once per compaction, near the threshold and reuses it when the compaction comes (auto, plugin, marked manual or precompute), charges that call to the compaction, keeps the engine's own summary after an engine compaction, and `/smart-compact log` gives totals per arm (before, after, off).
- `0.12.0`: under a policy plugin that skips the `session.compact` mod hook, auto-compact still gets the handoff sections: a PreCompact command hook supplies them. It does nothing for a manual compact, a mark, or when smart-compact is off.
- `0.11.1`: under a policy plugin that skips `classic.SessionStart`, `/memo` comes back after `/compact` or `/clear`: the block is sent again when the conversation got shorter than at the last send. No hook of session sits on an event that policy skips, so no "hook was skipped" line at start.
- `0.11.0`: smart-compact compacts again where a policy plugin skips its `session.compact` hook: the handoff rides along as the `/compact` instructions (`compacted:guided`, one engine call, the summary kept as the recap). `/smart-compact off|on`; each compaction logged under an arm (before/after/off) with context tokens before and after, compared per arm in `/smart-compact log`. A plugin-triggered compaction carrying the mark is recognized; nothing logs `compact-not-run` any more.
- `0.10.0`: smart-compact answers its own `/compact`: the recap plus the latest turns kept verbatim, in one model call (the engine's summarizer no longer runs over it again); auto-compact gets the same handoff; `/smart-compact log` records the tokens used.
- `0.9.3`: every pane, band and toast draws on terminal, desktop, mobile and vscode; `/session` answers in text where no pane draws; memo and hint toasts only when a surface exists.
- `0.9.2`: smart-compact computes its % from the tokens and the context window, the formula behind the status line's `used_percentage`; `/smart-compact` shows the current %, the threshold and the token count.
- `0.9.1`: `/reap-list` also reaps orphan daemons whose task lives under another task root, and hides the session that runs it.
- `0.9.0`: `/reap-list` lists the teams drivers, daemons, judges and worktrees this machine still has for the repo, with age and live/finished, and reaps the finished ones in one action (by pid, never an unmerged branch); `node session/scripts/reap.mjs --list|--reap` does the same without the mod.
- `0.8.1`: smart-compact also checks usage between tool calls, so one long turn compacts at the threshold before the next answer; a failed compact waits for the turn to end and logs its last error.
- `0.8.0`: the Memo pane shows each note on one line with its scope and its age in a right-aligned column, old notes by colour; the Guard pane shows one aligned row per stop (time · tool · what · rule · source), a guard deny, a decline and a native stop each with its own mark and colour, and closes on q; both stay on one line at 110 columns, long text ends in `…`.
- `0.7.0`: `start_band` (`off` default, `recap`, `retro`, `both`) picks what the band shows on a new session; `/board` points to the plugins' `-status` panes.
- `0.6.0`: `/board` has a Worktrees tab (key 5, `/board worktrees`) with a guarded Clean button for merged worktrees.
- `0.5.7`: Codex uses an explicit empty, schema-compatible hook overlay because Session's UI hook module is Claude-only; Claude behavior is unchanged and Codex no longer fails plugin initialization. The overlay also leaves out the SessionStart trophy install hook on purpose (trophy is Claude-only).
- `0.5.6`: the main-moved message reads the pushed HEAD, not `origin/main` — with a remote not named origin it was sent empty and every repeat was dropped as a duplicate.
- `0.5.5`: the recap keeps only what the next steps need (a new In progress section; finished work as one line), and compact takes it as the summary instead of writing its own beside it.
- `0.5.4`: the recap band is offered once per recap — Recap or dismiss is remembered, and a session's own smart-compact recap never raises it.
- `0.5.3`: the no-model toast is one short line naming the Agent call, e.g. `⚠ no model: "rb12 runner" inherits the parent model`.
- `0.5.2`: the `/board` pane closes with Esc, `[q]`, or a bare `/board` while it is open.
- `0.5.1`: `/reap` shows its result lines in a pane and returns one line (Ink rule).
- `0.5.0`: absorbs mods' agent model guard, agent count, /reap. `/recap` is now `/last-recap`: Claude Code 2.1.292 has a built-in `/recap`, and the failed registration dropped `/task`, `/reap`, `/board` and `/session`. Commands now register one by one, so one refused name drops only itself.

## Limits
- "Longest gap" is the largest time between two tool calls in one turn, not a measured step.
- Denied counts only denials this plugin saw as a tool call result.
- Paths are plain text (no clickable links).
- Windows: the orphan section is hidden and stopping is off; the Retro view and band work.
- The board's harness cell counts subgoals that passed against the spec's and the run folder's subgoals; the full stage view stays in `/harness-status`.
- Interactive sessions only for UI; headless runs record the ledger and save the summary, nothing is drawn.
- Status line command: on a build without the `settings.read` event no line is drawn. Where an organization plugin raises `settings.read` (seen on a team account), the hook is skipped and no line is drawn; `/session:statusline` writes the entry into `settings.json` instead. Claude Code ignores `statusLine` in a plugin's `settings.json`, so the plugin cannot set it that way. Drawing the line has not been seen in a real run.
- Auto-clear: it reads tokens over `rawMaxTokens` (what `/context` divides by), falling back to the model-window percent when that is unreadable, so it can differ from the status line's figure. The board's Sessions row and the pane bar still show the model-window percent and may differ from it. It is unconfirmed whether `rawMaxTokens` is the compaction window or the model's window on a given build; where it is the model window, auto-clear's percent equals the old figure. The board's tab row fits the pane's width: where six full labels do not fit, only the open tab keeps its name (the others show their number), and in a very narrow pane (about 46 columns, a 110-column terminal) the open tab is `Clears` and the rest bare numbers (open it with `/board clears` or `/auto-clear log`).
- Checked in a live terminal session (2.1.294): panes, `[stop]`, the retro band, guard asks in auto and bypass mode, and `/memo` after `/clear`. The desktop Code tab is not checked yet.
