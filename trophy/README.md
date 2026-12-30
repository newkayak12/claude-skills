# trophy

**English** · [한국어](KOR.md)

Steam-style achievements for using this marketplace's skills. Use a skill and a `◆ plugin:skill` toast shows it; an unlock adds a toast and a gold card
above the prompt (8 s) telling you what you unlocked; `/achievements` shows what you have, what is locked and how far along you are, and which
of your prompts contained a skill's trigger phrase without the skill running. It also keeps a local
record of this marketplace's skills and MCP tools failing (the **Failures** tab). Anonymous daily counts and
fixed error codes go to the maintainer only if you say yes. Off by default.

It is a Claude Code hooks module (`hooks/mod.tsx`). It needs Claude Code 2.1.292 or later and an
interactive session; removing the `modules` line from `hooks/hooks.json` leaves nothing behind.

## Install & Uninstall

```bash
/plugin install trophy@newkayak12-claude-skills
/plugin uninstall trophy@newkayak12-claude-skills
```

The UI is in English by default and switches to Korean when Claude Code's `language` setting is Korean; the consent question lists the same data in both languages. This file and [KOR.md](KOR.md) move together.

## Use

| I want to… | Do |
|---|---|
| See my achievements and progress | `/achievements` (a pane: **Achievements**, **Triggers** and **Failures** tabs; closes on Esc, q or `/achievements` again) |
| See what failed | the **Failures** tab, or **View** on the `✘ N trophy <last failure>` row above the prompt |
| Report a problem with the last skill | `/trophy-bug <note>` (the note stays local; only the code `user_report` can be sent) |
| See them in the conversation | the `trophy:list` skill (reads `~/.claude/trophy/profile.json`) |
| Turn anonymous counts on / off / check | `/trophy-telemetry on`, `off`, `status` |

Claude Code, not the mod, picks where the Achievements pane sits and how tall it is. At 190x34 it is either a right-hand dock or a short full-width overlay of 11 rows; the height follows the terminal's rows (20 at 190x60). The summary card is drawn first so it fits the short overlay; Down scrolls to the achievement rows.

A skill use is recorded when it runs: typed as `/name`, called by the model through the Skill tool, or
preloaded. The 80 achievements are in `data/achievements.ts`: first use of each plugin, collecting
1–100 distinct skills (overall and per plugin), streaks from 3 to 365 days, repeat counts of
favourite skills, 15 skill combos in one session, and 5 hidden ones.

A failure is recorded when one of this marketplace's skills fails to load or reports no success, one of
its MCP tools fails, or a harness run writes a failed subgoal or goal gate (harness outcomes stay local).
Each record keeps the failing plugin's version and the Claude Code release. The raw error text stays on
your machine; the **Copy** button copies it as a bug body.

Keyboard: only the consent question has keys. With an empty prompt, `1` is Don't send and `2` is Show contents (a leading `2` opens the preview and is consumed). Send has no key on purpose, so a stray digit can never opt in: press `ctrl+x tab`, move with Tab/arrows and press Enter, or type `/trophy-telemetry on`. `/trophy-telemetry off` declines. `Esc` returns; `ctrl+x ctrl+a` collapses the band. A digit can clash with another plugin's band hotkey; the host presses neither, a known limit.

Sessions that are not interactive (`claude -p`, so every teams/graph adapter session) record nothing.

## Screenshots

Real captures from Claude Code 2.1.293 (terminal, English UI). The four pane and card captures below predate the feedback described in their notes; they show the earlier layout.

![unlock-card](docs/images/unlock-card.png)
The gold card above the prompt right after a skill unlocks an achievement. It now ends with a progress line, `n / 80 unlocked`.

![achievements-pane](docs/images/achievements-pane.png)
`/achievements`: the Achievements tab with unlocked rows and ▰▱ progress on locked ones.
It now opens with a summary card: a meter per rule kind (first use, collect, combo, streak, repeat), a 14-day unlocks spark and the next achievement up.
A chart strip sits beside it: a Raster image on the terminal, an Svg on desktop, mobile and vscode, and the card alone on a narrow pane.

![triggers-tab](docs/images/triggers-tab.png)
The Triggers tab: a prompt had `write:writer-verification`'s trigger phrase but the skill did not run. It now groups hits and misses into sections, each row with a ▰▱ meter.

![failures-tab](docs/images/failures-tab.png)
The Failures tab with a `/trophy-bug` report and its **Copy** button. It now starts with `✘ N` and a spark of failures per day.

![consent-band](docs/images/consent-band.png)
The consent question above the prompt; nothing is sent until you answer.

![consent-preview](docs/images/consent-preview.png)
**Show contents**: the exact JSON of the next send (here 0 events).

![telemetry-status](docs/images/telemetry-status.png)
`/trophy-telemetry status` after declining. (Older capture: `status` now also shows the last send.)

## Telemetry — what is sent, where, and how to stop it

**Nothing is sent unless you opt in.** Once your first achievement unlocks, trophy asks in a double-framed box above the prompt
(what is sent, what is never sent, and three buttons drawn alike); `[Show contents]` shows the exact JSON of the next send before you decide. Until you answer, nothing
leaves your machine. Declining is remembered; it is never asked again. The answer is saved with the
version of the question (v3 adds plugin and Claude Code versions, OS type and run results): a yes given to an
older question (v1, v2) is asked once more, and trophy sends nothing until you answer. A no is never re-asked.

When you answer yes (`[Send]` or `/trophy-telemetry on`) the days up to yesterday are sent at once, and the reply
or toast says how many events went. After that the plugin sends again at the start of the first interactive session
of each new UTC day, to PostHog (`https://us.i.posthog.com/batch/`, the maintainer's project). Events are dated by the
day they count, not by the send time. Per day:

| Event | Properties |
|---|---|
| `skill_used` | skill name, plugin name, day, count, `plugin_version` |
| `trigger_result` | skill name, day, counts of: prompt had its trigger phrase and the skill ran / did not run / ran without a phrase; `plugin_version` |
| `achievement_unlocked` | achievement id |
| `plugins_installed` | plugin name, day — one per plugin of this marketplace whose skills the session lists |
| `daily_active` | day, Claude Code release (`cc_version`), OS type (`darwin`, `linux`, `win32`, `other`), `sessions` |
| `mcp_tool_result` | day, plugin name, MCP tool name, `ok` and `error` counts, `plugin_version` |
| `run_outcome` | day, `system` (`graph`, `teams`, `harness`), `outcome` (`pass`, `reject`, `fail`), count |
| `diag_*` | skill, plugin, MCP tool name, error code (`reason`), `count`, `day`, the plugin's version (`plugin_version`) and the Claude Code release (`cc_version`); for `database` and `aws` MCP errors also `error_class`, one of `auth`, `connection`, `timeout`, `sql`, `other`, worked out on your machine from the error text — fixed codes; no messages, paths or prompts. |
| `diag_hook_error` | which hook of this module failed (a name from a fixed list, or `unknown`), a fixed code (`unavailable`, `error`), `count`, `day`; no message |

Every event also carries a random install id (made on first run, not derived from you or your
machine) and `$process_person_profile: false`. **Never sent:** prompt text, working directory,
project or file names, file paths, session ids, your username or email. The PostHog project discards
client IP addresses ("Discard client IP data" is on); the project token in the code is write-only.

A failed send changes nothing and is tried again at the next interactive start or `/trophy-telemetry on`.

What the new rows mean:
- `sessions` counts interactive session starts that day (resume, `/clear` and a mod reload may each count). A day reached
  only because a session stayed open past midnight UTC sends `sessions: 0`.
- `ok` is transport ok: the tool answered without `isError`. A tool that returns `{"error": …}` as a normal result counts as ok.
- `run_outcome` counts the outcomes the graph, teams and harness mods saw and published (no ids, only the two labels),
  not runs. pass / (pass + reject + fail) is not a per-run success rate. One run can count several outcomes (a graph run
  that is blocked and later completes counts fail and pass; a harness run with a failed subgoal and a failed goal gate counts
  fail and reject). Runs that end outside an interactive session, or in a session closed before the end, are not counted,
  and the same outcome seen by two open sessions counts twice.

**Turn it off:** `/trophy-telemetry off` (stored in the Claude Code store; takes effect at once), or
uninstall the plugin. `/trophy-telemetry status` shows the current answer and the last send (when, which days, how many
events, the result). Locally, everything the
mod keeps is in Claude Code's plugin store and `~/.claude/trophy/profile.json` (achievements and
counts, no prompts).

## Skills

### `trophy:list`

Prints the same lists as the pane as a table, from `~/.claude/trophy/profile.json`: unlocked
achievements with dates, locked ones with progress bars (hidden ones as `???`), and the 7-day trigger
view (most hit, most missed, never fired).

## Limits

- The plugin no longer hooks the events an organization policy can skip (`skill.prompt`, `PostToolUseFailure`,
  `UserPromptExpansion`). It records from the Skill tool call, MCP results and the typed command (`prompt.submit`);
  one use is counted once.
- Achievements are counted from the day you install; there is no backfill.
- Failure records (`diag_mcp_error`, skill `is_error`) also come from the `isError` result of the `tool.call`; an
  interrupt is not recorded.
- Parallel MCP calls (and near-simultaneous outcome writes) can drop a count: an undercount, as with the other counters.

## Status log

- v0.14.2 — toasts sit on one bar line, so they no longer pile up after `/clear`; the trigger index is regenerated (`teams:status` in, the four retired teams views out).
- v0.14.1 — `diag_mcp_error` files Oracle DPY-4024, NJS-503, NJS-511, ORA-12541 and ORA-00936 under their real class instead of `other` (card 210); a table test pins each of the 14 hook-site labels apart (card 217).
- v0.14.0 — the consent band answers `1` (don't send) and `2` (show) typed on an empty prompt, and names `/trophy-telemetry on · off` under its buttons; Send has no key, so a stray digit never opts in. The achievements summary fits the host's short overlay.
- v0.13.0 — a start with no session bound (headless) throws nothing; a hook failure is sent as `diag_hook_error` with a fixed label instead of a free-text `$exception`.
- v0.12.0 — an MCP failure's diag event carries an error class (`auth`, `connection`, `timeout`, `sql` or `other`), never the message text.
- v0.10.1 — no hook on an event an organization policy skips (`skill.prompt`, `UserPromptExpansion`, `PostToolUseFailure`): skill uses come from the Skill tool call and the typed command, skill and MCP failures from the tool call result, so failures are recorded under that policy too and no "hook was skipped" line shows.
- v0.10.0 — the Failures tab names what failed (the run and its failed gate or subgoal) and folds identical rows into one with a count and the last date; the Achievements pane opens only when you ask for it (`/achievements` or a Failures button, never after `/trophy:list`), and in a narrow column shows unlocked and nearest-to-unlock first with readable titles, locked ones folded into a count.
- v0.9.2 — the pane, consent card, bands and toasts draw on terminal, desktop, mobile and vscode; trophy starts only when a surface exists, not on every interactive start.
- v0.9.1 — local failure records `subgoal_failed` and `goal_failed` come only from the outcome the harness mod publishes; trophy no longer reads harness files or gate output (records no longer carry the run slug).
- v0.9.0 — telemetry v3 (opt-in, off by default): plugin version on each count, a daily active mark, MCP ok/error per owned tool (from `tool.call`), run outcomes the graph, teams and harness mods publish, a last-send line in `/trophy-telemetry status`, consent text v3.
- v0.8.5 — the Codex manifest says trophy is Claude-only.
- v0.8.4 — Codex uses an explicit empty, schema-compatible hook overlay and does not expose the Claude-only `trophy:list`; Claude hooks and achievements are unchanged.
- v0.8.3 — trigger data drops the removed `portfolio:feedback-beta` and `assist` skills.
- v0.8.2 — English trigger phrases match on word boundaries, so `done` no longer fires inside `abandoned`.
- v0.8.1 — Codex: MCP servers register under Codex (`.codex-plugin/plugin.json`, `${PLUGIN_ROOT}`); Claude reads them from plugin.json.
- 0.8.0 — Skill toast moved in from the retired `mods` plugin: one `◆ <plugin:skill>` toast per Skill tool call of this marketplace, skipped when that call unlocks an achievement (the 🏆 toast stands for it). Interactive sessions only.
- 0.7.1 — Keyboard keys stay only on the consent question (s/n/p); the failure row and the pane are back to 0.6.1 (no Dismiss, no key hints).
- 0.7.0 — Every control can be pressed from the keyboard, with the key shown in its label: `View [v]`, a new `Dismiss [d]` (clears the badge without opening the pane), the pane tabs `[t]` `[r]` `[f]`, and the consent buttons `s`/`n`/`p`. `/achievements` opens the pane with the keys. What is recorded or sent, and the consent version, are unchanged.
- 0.6.1 — The types contract declares `anyUnlocked` and `lang`, so `claude plugin validate` passes again (0.6.0 failed it; the mod still loaded and worked). No behaviour change.
- 0.6.0 — The consent question waits for your first achievement: starting Claude Code with nothing unlocked shows no box. An earlier answer no longer flashes the question for a moment at start. What is sent and the consent version are unchanged.
- 0.5.0 — English by default, Korean when Claude Code's `language` is Korean: every pane, band and command reply, and all 80 achievements (the Korean text kept as it was). The consent question now stands out: a double-framed box with what is sent and what is never sent on their own lines and three buttons drawn alike; what is sent, when it is asked and the consent version are unchanged. Real Claude Code captures EN/KO.

- 0.4.0 — the diag plugin is folded in and removed: trophy records failures itself (**실패** tab, `✘` row,
  `/trophy-bug`) and, on the same yes, sends `diag_*` codes with the plugin and Claude Code versions.
  Every other plugin of this marketplace now lists trophy in `dependencies`, so installing one installs trophy.

- 0.3.0 — gold unlock card in the band for 8 s; ▰▱ progress bars on locked achievements; Ink-style panes and consent band.
- 0.2.1 — the consent band no longer hides the bands beneath it.
- 0.2.0 — consent text v2 names error codes; the answer is stored with its version, a v1 yes is
  asked once more and nothing is sent until answered. `diag_*` rows listed in the telemetry table.
- 0.1.1 — typed `/skill` commands are recorded: under a team organization `skill.prompt` and
  `UserPromptExpansion` are skipped for user-tier hooks, so the typed command is now read from
  `prompt.submit` (raw or expanded form).
- 0.1.0 — first release.
