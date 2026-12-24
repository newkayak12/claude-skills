# PRD, feature area F2: one `teams:status` skill for hosts with no mod

Date: 2026-12-24. Backlog card 125 (`_repo/docs/backlog.md`), bullet "One command for every view".
Evidence: [findings](2026-12-24-teams-status-skill-prd-findings.md), read at commit `acebbfa3`. Line numbers are from that commit.

**Domain.** A task manager for agent runs (`teams`). A person does not do the work; they watch EPICs, STORYs and TASKs and answer what parks on them. What is specific here: keys have a fixed form (`E-xxxxxxxx`, `E-xxxxxxxx/Pn`, a TASK key below that); a `waiting_human` card blocks a run while an auto-decided pin does not; some hosts have no pane at all; and which skill answers is decided by the words the person types, in Korean or English.

## Goal

On a host with no mod pane (Codex, `claude -p`), a person reads teams state through one read-only skill, `teams:status`, instead of choosing among four. A person who has the pane uses the same skill for the two things the pane does not show: the EPIC-level log and the auto-decided list (R5). The user, 2026-12-24: '실행은 명확한거 같은데... 보기가 많은거 같음'.

## Problem

`teams` ships four read-only skills that each wrap one `tm_*` call: `board`, `ticket`, `log` and `inbox`. To look at a run, the person must first know which of the four holds the answer. The skills also point at each other to cover the gaps (their Related Skills lists; `teams/skills/ticket/SKILL.md` defers to `board` for how a row reads).

The people who feel this are those on a no-mod host: `claude -p`, a headless adapter or Codex (`teams/README.md:400-401`). They have no pane to click. The user found the views too many and approved the merge with '고' (`_repo/docs/backlog.md:163`).

**Why now.** Card 125 makes `/teams-status` the one view for people with the pane. Leaving four view skills beside it would keep the choice the card removes.

## Target users

| Who | What they are trying to do | What they do today |
|---|---|---|
| A person on Codex or `claude -p` with a run going | See EPICs and STORYs, open one, follow what it is doing | Pick among `teams:board`, `teams:ticket`, `teams:log`, or run `node teams/scripts/view.mjs --once` |
| A person a run is waiting on | Find their card and its briefing, then answer it | `teams:inbox`, then `teams:take` or `teams:submit` |
| A person with the pane who asks in words | Look at the same state; read the EPIC-level log and the auto-decided list, which the pane does not show | Pick among the four skills although `/teams-status` exists |

## Solution overview

`teams:status` takes a request in plain words and picks the one `tm_*` call that answers it: `tm_board`, `tm_ticket`, `tm_log` or `tm_inbox`. It prints the same tables and cards the four skills print today. It changes no task state: it never takes, submits, retries or assigns.

The four old skills leave the tree and get restore rows. The documents describe two routes: `/teams-status` is the one view, and `teams:status` is the route where there is no mod. The skill itself tells a person who has the pane to use `/teams-status`. Both routes carry one exception (R5): the pane does not show the EPIC-level log or the auto-decided list, so `teams:status` answers those two on any host, including one with the mod, and both the skill and the documents say so.

### Scope

In scope: the new skill and its `references/`; removal of the four skills; four rows in `_repo/deprecated/README.md`; the Watch table and the `waiting_human` row in `teams/README.md` and `teams/KOR.md`; every live reference to the four names; the tests those changes touch.

Rules settled before this PRD (brainstorm, 2026-12-24):

- **R1.** Only the views change. The run skills stay as they are.
- **R2.** The view is one command, `/teams-status`, a mod pane with mouse selection on every page. Building it belongs to F1.
- **R3.** `board`, `ticket`, `log` and `inbox` merge into one `teams:status` skill for hosts with no mod, and the four are retired to `_repo/deprecated/README.md`.
- **R4.** No engine or `tm_*` change.
- **R5** (settled at planning). `/teams-status` is where anyone with the pane looks, except for the EPIC-level log (`tm_log` on `E-xxxxxxxx`) and the auto-decided list (`tm_inbox` `decided`). The pane does not show those two (read from code, not from a live pane; findings section 1), so `teams:status` answers them on any host, including one with the mod.

**Run-skill rule (settled).** `orchestrate`, `develop`, `document`, `plan`, `qa`, `sprint`, `take`, `submit`, `install`, `remove` and `patch` keep their steps, gates, triggers and output. In `orchestrate`, `sprint`, `submit` and `take`, only the dead skill names in pointers or related lists may change, even where the name sits inside a step, table or output placeholder:

| File | Lines |
|---|---|
| `teams/skills/orchestrate/SKILL.md` | 18, 151, 173 |
| `teams/skills/sprint/SKILL.md` | 19, 20, 51, 94, 95 |
| `teams/skills/submit/SKILL.md` | 16, 18, 19, 30, 31, 34, 36, 40, 77, 79, 80 |
| `teams/skills/take/SKILL.md` | 16, 18, 19, 39, 44, 45, 48, 60, 69, 70, 75, 77, 78 |

`teams/skills/sprint/SKILL.md:4` ("board" in trigger prose) and `:75` (the `Board:` label) are not dead names and stay. Where one list names several retired skills, they become one `status` entry. The edit to `teams/skills/install/templates/claude-md-section.md` is a dead-name change only; `install` behaves as before. `harness/scripts/test-goal-gate.mjs` uses `teams:board` only as a test string, and the harness plugin is left alone.

## Success criteria

1. `teams/skills/status/SKILL.md` exists and the four old skill directories do not.
2. One routing probe or one real run on a no-mod host shows `teams:status` chosen for a stated phrase, with the matching `tm_*` call.
3. A search for the four names finds hits only in history and test data (F2-US-6).
4. The four checks in F2-US-6 pass, with their counts reported.
5. `teams/README.md` and `teams/KOR.md` name `/teams-status` as the one view and `teams:status` as the no-mod route, and as where a person with the pane reads the EPIC-level log and the auto-decided list.

## User stories

### F2-US-1: one skill reads every view

As a person on a host with no mod, I want to ask about teams state in one place, so that I do not have to know which skill holds the answer.

Calls and keys (`teams/mcp/taskmanager-handlers.mjs`, `teams/mcp/tickets.mjs`; findings section 2):

| The person asks for | Call | Keys accepted | Refused |
|---|---|---|---|
| The EPIC list | `tm_board({})` | none | - |
| One EPIC's STORY board | `tm_board({task_id})` | `E-xxxxxxxx`, a full run id, an id prefix of 8 or more characters, a fan-out parent | an unknown or ambiguous prefix |
| One EPIC's or STORY's detail | `tm_ticket({key})` | `E-xxxxxxxx`, `E-xxxxxxxx/Pn` (also `PLAN-F1`, `QA-F1`), `I-<slug>` | a TASK key (the error points to its STORY or to `tm_inbox`); a fan-out parent |
| What a ticket is doing now, tail, since-cursor follow | `tm_log({key, tail?, since?})` | `E-xxxxxxxx` (ledger), `E-xxxxxxxx/Pn` (latest driver; `PLAN-F1`, `QA-F1` too), `E-xxxxxxxx/S` (size S) | a TASK key (use its STORY); `I-<slug>`; a fan-out parent |
| What waits on a person, and what was auto-decided | `tm_inbox({task_id?})` | none, `E-xxxxxxxx`, a full id or prefix | a fan-out parent; the error names its children |

`tm_ticket` and `tm_log` take only the `E-` forms (and, for `tm_ticket`, `I-<slug>`), not a full run id. A fan-out parent has a board but no ticket, log or inbox of its own; the error names its children.

Behaviour kept, each from the named file under `teams/skills/`:

| Behaviour | Source |
|---|---|
| No EPIC named: the epic-list table. An EPIC named: its key passed straight through, then a header, a STORY table (key, role, state, tasks, last verdict) and the `doc:` line | `board/SKILL.md`, Process 1-2, Output Template |
| Only fields the reply carries: no invented columns, transition history or `attacks[]` | `board/SKILL.md` Process 3; `ticket/SKILL.md` Process 3 |
| Name `doc_path` instead of reading the file into the conversation; `tm_docs({task_id})` first if it is not on disk | `board/SKILL.md` Process 4; `ticket/SKILL.md` Process 4 |
| Ticket card by `kind`. EPIC: state, phase, daemon, doc. STORY: tasks, worktree, last verdict, reporter, human, doc. `human:` omitted when empty; an unclaimed `WAITING_HUMAN` points at `take` | `ticket/SKILL.md`, Output Template and the text below it |
| `daemon` prints `none`; `worktree` and `tasks` print `—` before a dispatch | `ticket/SKILL.md`; `board/references/example.md` |
| Log: `tail` only when the person names a number (default 50, at most 500); `lines` printed as they are, in order; follow with `since: <cursor>`; `note` printed when no dispatch has started; `(truncated)` only when true; `raw: true` only when exact JSON is wanted; the log file is never opened directly | `log/SKILL.md`, Process 1-5, Output Template, What Claude Does |
| Inbox: `cards` first, each with its acceptance and `briefing:` block; then `decided`, kept apart because it blocks nothing; an empty section has no header; each card is named as one of the three kinds; the card key goes to `submit` as given; `who` is `—` when unclaimed | `inbox/SKILL.md`, Process 1-5, Output Template |
| Name `briefing_path`; do not open or paste it | `inbox/SKILL.md`, Process 5, What Claude Does |
| Empty `cards` and empty `decided` is a normal answer ("nothing waiting") | `inbox/SKILL.md`, Process 6 |
| STORY `links` (`blocked_by`/`blocks` with the sibling's current state, `implements`, `filed_by`): shown when a STORY's detail is asked for, or when something is waiting on something else | `ticket/SKILL.md`, text below the Output Template; `board/references/example.md` |
| A develop row whose `reporter` is not `shape` is work added after shaping: call it out in prose under the table | `board/references/example.md` |
| Inbox next steps: `take` claims a card, `submit` answers it, and a `decided` entry can be objected to with `take` | `inbox/SKILL.md`, What Claude Does / What You Do, Related Skills |
| Never raw JSON; the one exception is `tm_log` with `raw: true` when the person asks for exact JSON | `board` and `ticket` descriptions; `log/SKILL.md`, What Claude Does |

Replies the four skills do not describe (`I-<slug>` from `tm_ticket`, a fan-out parent from `tm_board`) get no new template: the returned rows are shown in the EPIC-list table. The skill adds no key-resolving rule that the four skills lack (default - revisit with PO).

Acceptance:

- F2-AC-1: Given the built tree, When `teams/skills/status/SKILL.md` is read, Then it maps each of the five requests in the calls table to that call.
- F2-AC-2: Given the same file and its `references/`, When the key forms are read, Then each call's accepted keys match the calls table, including that `tm_log` refuses a TASK key and the STORY key is used instead.
- F2-AC-3: Given the same files, When each row of the kept-behaviour table is looked for, Then it is stated, with the same output shapes as the source skill.
- F2-AC-4: Given `teams/skills/status/references/`, When it is read, Then it holds the content of `board/references/example.md` (reading `role`, `reporter`, `daemon`, `links`, and the `view.mjs --once` pointer) and of `inbox/references/example.md` (the three card kinds, the `submit` payload each wants, keys ending in a `node_id`), and `SKILL.md` links to it.
- F2-AC-5: Given a reply with no waiting card and no auto-decided pin, When the person asks for their inbox, Then the answer is "nothing waiting", not an error and not raw JSON.

### F2-US-2: routing survives the merge

As a person who types the words I already use, I want them to reach the merged skill.

The description keeps these 16 phrases:

| Source skill | Phrases |
|---|---|
| `board` | "보드 보여줘", "티켓 현황", "show me the board", "what EPICs are running" |
| `ticket` | "이 티켓 상세", "P2 상태가 뭐야", "show me ticket E-xxx/P2", "last verdict on this story" |
| `log` | "P2 지금 뭐 하고 있어", "로그 보여줘", "tail the log for E-xxx/P2", "what is this story doing" |
| `inbox` | "내 할 일 뭐 있어", "나 기다리는 카드 있어?", "what's waiting on me", "show my inbox" |

All 16 are kept, the most useful phrase of each skill first, and the validator's listing-length warning is accepted. Quoted and comma-separated they are 301 characters, over the 250 at which `_repo/scripts/validate_plugins.py` says the skill listing cuts a description. That is a warning, not a failure. Phrases past the cut may not help routing.

Acceptance:

- F2-AC-6: Given the `teams:status` description, When it is compared with the table above, Then all 16 phrases are there, written as `Triggers:` followed by double-quoted phrases (the form `_repo/scripts/build-trophy-index.mjs` reads), and the first phrase of each source skill comes before the other phrases.
- F2-AC-7: Given a no-mod host that loads the changed `teams` plugin, When the input is "내 할 일 뭐 있어", Then the record shows `teams:status` chosen and `tm_inbox` as the call it makes. Either a routing probe or one real run (for example `claude -p`) is enough; either one alone passes.
- F2-AC-8: Given the new frontmatter, When it is read, Then the description contains "Use when", `scenarios` holds 2-3 English and 2-3 Korean entries, and `compatibility.required` lists `teams`; and `python3 _repo/scripts/validate_plugins.py` passes.

Recommended, not a pass condition: use a real run rather than a probe, since it also exercises the behaviour end to end (`.claude/conventions/verification.md`); make sure it loads the plugin from the built tree, not an installed copy; optionally try one phrase for each of the four views, or compare with the pre-change skills.

### F2-US-3: people with the pane are sent to it

As a person who has the mod pane, I want to be told where the one view is, and to still get the two things it does not show.

The skill names only the two exceptions of R5. The pane's STORY log page shows ledger milestones, not the driver stream that `tm_log` tails on `E-xxxxxxxx/Pn`; the skill does not point pane users to that as a third exception (default - revisit with PO), and `tm_log` on a STORY key still answers anyone who asks.

Acceptance:

- F2-AC-9: Given `teams/skills/status/SKILL.md`, When it is read, Then it names `/teams-status` as the place to look for anyone who has the mod pane, except for the EPIC-level log (`tm_log` on `E-xxxxxxxx`) and the auto-decided list (`tm_inbox` `decided`), and it says the pane does not show those two and that `teams:status` answers them on any host, including one with the mod.

### F2-US-4: the four are retired and restorable

As the repo maintainer, I want the old skills gone from the tree and one command away.

Acceptance:

- F2-AC-10: Given the built tree, When `teams/skills/` is listed, Then `board`, `ticket`, `log` and `inbox` are absent, and `_repo/deprecated/` holds no file of theirs.
- F2-AC-11: Given `_repo/deprecated/README.md`, When its table is read, Then it has four new rows, one per `teams/skills/<name>`, in the existing columns (Item, What, Last commit holding it, Restore). What gives the reason (merged into `teams:status`); Restore is `git checkout <commit> -- teams/skills/<name>`.
- F2-AC-12: Given a row's commit, When its restore command is run in a scratch checkout, Then the skill's files come back.

`<commit>` is filled in at build time with the last commit that still holds the files. Take one that is already on `main`, so that a rebase or cherry-pick of the build cannot leave the hash dangling. This PRD names no hash.

### F2-US-5: documents in both languages

As a reader in English or Korean, I want the docs to show one view and one no-mod route, and where to read what the pane does not show.

In `teams/README.md` and `teams/KOR.md`, F2 owns the Watch table and the `waiting_human` row. F1 owns the pane section, `## Mod (Claude Code live UI)` in `teams/README.md` and `## Mod (Claude Code 라이브 UI)` in `teams/KOR.md`, including its description and screenshots. F2's documents land after F1, because the click-and-keys claim about `/teams-status` is true only then.

Acceptance:

- F2-AC-13: Given the change, When its commit is inspected, Then `teams/README.md` and `teams/KOR.md` change together.
- F2-AC-14: Given either file's Watch table (README.md:265-269, KOR.md:263-267), When it is read, Then it describes `/teams-status` as the one view and `teams:status` as the no-mod route, names `teams:status` as where a person with the pane reads the EPIC-level log and the auto-decided list, names none of the four, and keeps the pointers to `teams:submit`, `teams:take` and `view.mjs --once`.
- F2-AC-15: Given either file's `waiting_human` row (README.md:231, KOR.md:229), When it is read, Then it points to `/teams-status` or `teams:status` and not to `teams:inbox`.
- F2-AC-16: Given F2's documents are merged, When the branch history is read, Then F1's pane change is already in it.

### F2-US-6: no live dead names, and the checks pass

As anyone following a pointer, I want it to reach something that exists.

Known places (findings section 5):

| Place | What changes |
|---|---|
| Root `CLAUDE.md`, teams section (line 75) | `/teams:board` |
| `teams/skills/install/templates/claude-md-section.md` | line 10, dead name only |
| `teams/docs/configuration.md`, `teams/docs/configuration.KOR.md` | the `teams:log` and `/teams:log` mentions |
| `teams/mcp/tasklog.mjs` | the comment on line 3; no code |
| `teams/.claude-plugin/plugin.json`, `teams/.codex-plugin/plugin.json`, `.claude-plugin/marketplace.json` | the description text |
| `teams/scripts/test-dispatch-gate.mjs` | the inputs on lines 131-132 become `teams:status`; the expected result stays |
| `teams/scripts/test-manifest.mjs` (lines 29-36) | the test that asserts 12 skills require teams: title and number become 9 |
| `trophy/data/triggers.ts` | regenerated with `node _repo/scripts/build-trophy-index.mjs`, never edited by hand |
| The four run skills | the lines in the run-skill rule table |

The builder greps again before calling the list complete: for `teams:<name>` and `teams/skills/<name>`, and for the bare names where a skill is meant (`related:` lists, Related Skills, backticked pointers). The words "board", "log", "ticket" and "inbox" used for the thing itself, such as the pane's inbox or `tm_board`, are not dead names.

`trophy/data/triggers.ts` is already stale: regenerating it also changes 21 unrelated skill entries. It is regenerated first in a separate commit, then again with the F2 change. No CI step or git hook checks this file, so F2-AC-19 is the only check on it.

`teams:status` renders today's replies. The backlog says card 125 waits for E-bc401db6 (card 223), which changes what reaches the inbox. F2 does not wait for it: it builds on today's replies and re-reads the `tm_inbox` reply just before merging.

Checks, counts reported for each:

| Command | Passes when |
|---|---|
| `node --test teams/scripts/test-*.mjs` | 0 failures |
| `python3 _repo/scripts/validate_plugins.py` | PASSED; `teams` shows 12 skills (15 today) |
| `node _repo/scripts/check-copies.mjs` | ok |
| `node _repo/scripts/check-skeleton.mjs` | its output is read, since it always exits 0: `teams:status` is in neither "skeleton problems" nor "frozen" (teams skills are listed under "frozen" when malformed) |

To meet the skeleton, `SKILL.md` needs Process, Output Template, What Claude Does / What You Do and Related Skills, in at most 200 lines; the four skills total 321, so detail goes to `references/`.

Acceptance:

- F2-AC-17: Given the built tree, When `git grep -nE 'teams:(board|ticket|log|inbox)|teams/skills/(board|ticket|log|inbox)'` runs, Then the only hits left are history and test data: `teams/CHANGELOG.md`, `teams/CHANGELOG.KOR.md`, files under `_repo/docs/`, the new rows in `_repo/deprecated/README.md`, and `harness/scripts/test-goal-gate.mjs`. And no `related:` list or Related Skills section under `teams/skills/` names one of the four.
- F2-AC-18: Given the four run skills' diff, When it is reviewed, Then only dead skill names changed.
- F2-AC-19: Given the regenerated `trophy/data/triggers.ts`, When `node _repo/scripts/build-trophy-index.mjs --check` runs, Then it exits 0, the file has a `teams:status` entry, and it has no `teams:board`, `teams:ticket`, `teams:log` or `teams:inbox` entry.
- F2-AC-20: Given the finished change, When the four commands above run, Then each meets its pass condition and its counts are in the report.

## Out of scope

| Not built | Why |
|---|---|
| The `/teams-status` pane and its tests | F1's area |
| The pane section of `teams/README.md` (`## Mod (Claude Code live UI)`) and `teams/KOR.md` (`## Mod (Claude Code 라이브 UI)`), with its description and screenshots | F1's area |
| Any change to `tm_*` tools or their replies, the engine, or `tm_inbox` semantics | R4; E-bc401db6 is changing the leader layer in parallel |
| Version bumps | Batched separately (`.claude/rules/maintaining.md`) |
| Changes to `harness` | Stable plugin; its only hit is a test string |
| Rewriting the CLAUDE.md of projects that already ran `teams:install` | `install.mjs` leaves an existing teams block as it is, so those projects keep `/teams:board` until edited. Changing that is an installer change |
| A `tm_status` route in `teams:status` | The request names four calls; `teams:status` is not a wrapper of `tm_status` |
| New templates for `I-<slug>` and fan-out replies | See F2-US-1 |
| Requiring a real run when a probe was done | The request accepts either. A probe alone does not meet the end-to-end bar of `.claude/conventions/verification.md`, or the one real run that `.claude/rules/skill.md` and `maintaining.md` ask of a behaviour change, and the Sprint report says so if only a probe was run |

Conventions: `.claude/conventions/boundaries.md` lists only unfilled placeholders, so it adds no off-limits path; the limits above are consistent with it. `coding.md` applies where it is filled: match the surrounding file's idiom. `verification.md` has placeholder commands; F2-US-6 supplies the commands. `.claude/rules/skill.md` freezes teams-mounted skills until teams decides; the user's 2026-12-24 decision covers this merge.

## Open questions

No question is left open. Each row below is decided; the named owner may reopen it.

| Closed question | Owner | Decision |
|---|---|---|
| Who edits `teams/README.md` and `teams/KOR.md` if F1 also touches them? | Manager (shape stage) | F2: Watch table and `waiting_human` row. F1: pane section |
| Do F2's documents land after F1? | Manager (shape stage) | Yes |
| Has E-bc401db6 (card 223) landed, and does it change a reply field `teams:status` renders? | Owner of E-bc401db6 | F2 does not wait for it: build on today's replies, re-read the `tm_inbox` reply just before merging |
| Accept a description over the 250-character listing limit? | PO | Keep all 16 phrases, accept the warning |
| May F2 carry the 21 unrelated trophy entries? | Repo maintainer | Regenerate first in a separate commit, then with the F2 change |
| Templates for `I-<slug>` and fan-out replies? | PO | None; EPIC-list table |
| Where does a person with the mod read the EPIC-level log and the auto-decided list once the four skills are retired? | PO | `teams:status`, which wraps `tm_log` and `tm_inbox` |
