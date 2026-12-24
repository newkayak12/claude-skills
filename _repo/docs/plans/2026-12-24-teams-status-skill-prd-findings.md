# Findings: F2, one `teams:status` skill for hosts with no mod

Read on 2026-12-24 at commit `acebbfa3`; `teams/` is unchanged since. Each finding names the file that says it. Section 9 lists the closed questions. Line numbers are from that commit.

## 1. Settled decisions (write as rules)

| Rule | Source |
|---|---|
| Only the views change; the run skills stay ("실행은 명확한거 같은데... 보기가 많은거 같음") | user 2026-12-24, `_repo/docs/backlog.md:163` |
| One command, `/teams-status`, a mod pane with mouse selection on every page ("명령어 하나에 mod view를 마우스 인터렉션으로 그냥 선택해서 볼 수 있게") | same |
| `board`, `ticket`, `log`, `inbox` merge into one `teams:status` for hosts with no mod; the four are retired to `_repo/deprecated/README.md` ("고") | same |
| No engine or `tm_*` change | task brief (session, brainstorm) |
| `teams/README.md` and `teams/KOR.md`: F2 owns the Watch table and the `waiting_human` row; F1 owns the pane section | task decision (PLAN, default) |
| F2's documents land after F1 | task decision (PLAN, default) |
| F2 builds on today's replies, does not wait for E-bc401db6 although `_repo/docs/backlog.md:163` says to, and re-reads the `tm_inbox` reply just before merging | task decision (PLAN, default) |
| A person with the mod reads the EPIC-level log and the auto-decided list through `teams:status`, which wraps `tm_log` and `tm_inbox` | task decision (PLAN, default) |
| All 16 trigger phrases stay, the most useful of each skill first; the validator warning is accepted | task decision (PLAN, default) |
| `trophy/data/triggers.ts` is regenerated first in a separate commit, then again with the F2 change | task decision (PLAN, default) |
| No new template for `I-<slug>` and fan-out replies: the returned rows go in the EPIC-list table | task decision (PLAN, default) |

A no-mod host is `claude -p`, a headless adapter, or Codex: `teams/README.md:400-401`.

### The exception to "look in the pane"

`/teams-status` is where anyone with the pane looks, except for two things. `teams:status` answers those two on any host, including one with the mod.

| Not in the pane | What the code shows |
|---|---|
| EPIC-level log: `tm_log` on `E-xxxxxxxx`, a tail of `ledger.jsonl` (`teams/mcp/taskmanager-handlers.mjs`, `toolLog`) | The pages are HOME, FLOOR, PHASE, ENTRY, STORY, LOG, STORY_REPORT, EPIC_REPORT and ANSWER (`teams/hooks/pane.ts:69`). LOG opens only from a STORY's `log` row, for that STORY (`pane.ts`, `openFrom`, case `storyRow`), and fetches `--format story --story <Pn>` (`teams/hooks/mod.tsx:500-501`). No page is an EPIC's log |
| Auto-decided list: `tm_inbox` `decided`, built from a node's `auto_decided_pin` or an `ask` that timed out (`taskmanager-handlers.mjs:581-605`) | `auto_decided_pin` appears nowhere in `teams/hooks/`, `teams/scripts/view.mjs` or `teams/scripts/lib/`, which feed the pane. No page lists `decided` |

This is read from code at the commit above, not from a live pane.

**Do not overstate it.** The pane shows parts of the same history. PHASE, ENTRY and STORY draw the decisions timeline (`decisionsView`, `teams/scripts/lib/view-status.mjs:90-155`): ledger verdicts, retries, defects and answers, plus `task.decisions`, which can include defaults the engine took and the answers of a timed-out manager-level ask. So write "the pane does not show the EPIC-level log or the auto-decided list", not "the pane shows no EPIC events" or "no automatic decisions".

**The pane's STORY log is not `tm_log` either.** LOG shows ledger milestones of that STORY: attempt start, commits, verdicts, questions (`storyLog`, `teams/scripts/lib/view-events.mjs:255`). `tm_log` on `E-xxxxxxxx/Pn` tails the driver's stream (`toolLog`). The settled decision names two exceptions and this is not one of them, so the PRD must not claim the two STORY logs are the same. See section 9, question 8.

### README and KOR ownership

| Part | `teams/README.md` | `teams/KOR.md` | Owner |
|---|---|---|---|
| `waiting_human` row | 231 | 229 | F2 |
| Watch table | 265-269 (`view.mjs --once` row at 269) | 263-267 (267) | F2 |
| Pane section, with its description and screenshots | `## Mod (Claude Code live UI)`, 390; `### Screenshots`, 424 | `## Mod (Claude Code 라이브 UI)`, 386; `### 스크린샷`, 420 | F1 |

All mentions of the four retired names in the two files are in F2's parts, so F1's section leaves none behind for the dead-name search.

The pane section today still describes tabs (Home, Floor, STORYs, Decisions, Log, Report, keys `0`-`5`), including a Log tab that "lists events as sentences" (`teams/README.md:407`). The code has the pages above instead. Until F1 rewrites it, that text contradicts the exception; F2's documents landing after F1 covers this.

## 2. What the tools accept and reply

### Keys

| Call | Accepts | Refuses | Source |
|---|---|---|---|
| `tm_board({})` | nothing: lists every EPIC | - | `teams/mcp/taskmanager-handlers.mjs:239` |
| `tm_board({task_id})` | **`E-xxxxxxxx`: yes**; a full run id; an id prefix of 8 or more characters; a fan-out parent | unknown or ambiguous prefix | same file, `toolBoard` -> `mustFindTask` (`taskmanager-stages.mjs:624-637`) -> `resolveTaskRef` (`taskmanager-handlers.mjs:312`); test at `teams/scripts/test-taskmanager.mjs:6742` |
| `tm_ticket({key})` | `E-xxxxxxxx`, `E-xxxxxxxx/Pn` (also `PLAN-F1`, `QA-F1`), `I-<slug>` | a TASK key (`.../Pn/U1`): the error points to its STORY, or to `tm_inbox`; a fan-out parent; a full run id | `taskmanager-handlers.mjs:350`; `teams/mcp/tickets.mjs:43` |
| `tm_log({key, tail?, since?, raw?})` | `E-xxxxxxxx` (ledger), `E-xxxxxxxx/Pn` (latest driver), `E-xxxxxxxx/S` (size S) | a TASK key: use its STORY; `I-<slug>`; a fan-out parent; a full run id | `taskmanager-handlers.mjs:395`, `resolveTicketRef` and `parseTicketKey` |
| `tm_inbox({task_id?})` | nothing: every task; **`E-xxxxxxxx`: yes**; full id or prefix | a fan-out parent: the error names its children | `taskmanager-handlers.mjs:621` -> `mustFindTask`; `fanoutParentError` in `taskmanager-stages.mjs` |

`tail` defaults to 50 and is capped at 500: `teams/mcp/tasklog.mjs:19-20`.

### Replies carry more than the four skills describe

- `tm_board({})` adds `groups` when any task has an initiative. With a task it also returns `cost`. A fan-out parent returns `kind: "fanout"` with `children`, `conflicts` and no `stories`. (`taskmanager-handlers.mjs:239-282`, `taskmanager-fanout.mjs:49-55`)
- `tm_ticket` returns `kind: "INITIATIVE"` for `I-<slug>`, and `blocked_reason` on a STORY. (`taskmanager-handlers.mjs:334-389`)
- `tm_inbox` ask cards can carry `questions`, `ask_id`, `story_key`, `expires_at`; a timed-out ask sits in `decided` with `decisions`. (`taskmanager-handlers.mjs:548-594`)

None of these has an output template today. See open question 6.

## 3. Behaviour to keep, by source skill

| Behaviour | Source |
|---|---|
| No EPIC named -> epic-list table; `E-xxxxxxxx` -> passed straight through, header plus STORY table (key, role, state, tasks, last verdict) and `doc:` line | `teams/skills/board/SKILL.md`, Process 1-2 and Output Template |
| Render only fields the reply carries; invent no columns, transition history or `attacks[]` | board Process 3; `ticket/SKILL.md` Process 3 |
| Name `doc_path`, do not read the md in; run `tm_docs({task_id})` first if it is not on disk | board Process 4; ticket Process 4 |
| Ticket card by `kind`: EPIC (state, phase, daemon, doc) or STORY (tasks, worktree, last verdict, reporter, human, doc); omit `human:` when empty; an unclaimed `WAITING_HUMAN` points at `take` | ticket Output Template and the text below it |
| `daemon` prints `none`; `worktree` and `tasks` print `—` before a dispatch | ticket, same place; `board/references/example.md` |
| Log: `tail` only when the user names a number; print `lines` as they are, in order; follow with `since: <cursor>`; print `note` when no dispatch has started; `(truncated)` only when true; TASK key refused; no `raw: true` unless exact JSON is wanted; never open the log file directly | `teams/skills/log/SKILL.md`, Process 1-5, Output Template, What Claude Does |
| Inbox: `cards` first with an acceptance and `briefing:` block for each, then `decided`, kept separate because it blocks nothing; omit an empty section's header; say which of three kinds a card is; pass the card key to `submit` as given; `who` is `—` when unclaimed | `teams/skills/inbox/SKILL.md`, Process 1-5 and Output Template |
| Name `briefing_path`, do not open or paste it | inbox Process 5, What Claude Does |
| Empty `cards` and `decided` is a normal answer ("nothing waiting") | inbox Process 6 |
| Never raw JSON | board and ticket descriptions |
| Reading `role`, `reporter`, `daemon`, `links`; the `/teams-status` and `view.mjs --once` pointer | `teams/skills/board/references/example.md` |
| Three card kinds and the `submit` payload each wants; keys ending in a `node_id` | `teams/skills/inbox/references/example.md` |

Do not carry over ticket Process 1's "unlike `board`": `tm_board` resolves the EPIC key itself.

## 4. Trigger phrases

| Skill | Phrases |
|---|---|
| board | "보드 보여줘", "티켓 현황", "show me the board", "what EPICs are running" |
| ticket | "이 티켓 상세", "P2 상태가 뭐야", "show me ticket E-xxx/P2", "last verdict on this story" |
| log | "P2 지금 뭐 하고 있어", "로그 보여줘", "tail the log for E-xxx/P2", "what is this story doing" |
| inbox | "내 할 일 뭐 있어", "나 기다리는 카드 있어?", "what's waiting on me", "show my inbox" |

- **Length conflict.** The 16 phrases, quoted and comma-separated, are 301 characters. `_repo/scripts/validate_plugins.py` (check 12) says a description is cut at 250 in the skill listing. Over 250 is a warning, not a failure. Phrases past the cut may not help routing. Open question 4.
- `description` must contain "Use when"; `scenarios` and `compatibility` must exist (same script). `scenarios` are EN and KR, 2-3 each (`.claude/rules/skill.md`).
- `Triggers:` followed by double-quoted phrases is the form the trophy index reads (`extractPhrases` in `_repo/scripts/build-trophy-index.mjs`).

Evidence rules: `.claude/rules/backlog.md:39` treats a trigger rewording as a behaviour change unless a routing probe is run. `.claude/rules/skill.md` and `.claude/rules/maintaining.md` ask one real run for a behaviour change, and `.claude/conventions/verification.md` wants the changed behaviour exercised end to end once. F2-US-2 passes on either a probe or a run, as the spec fixes. One real run meets all of these at once, so recommend it without requiring it.

## 5. References to the retired names

Found with `git grep` for `teams:<name>`, `/teams:<name>` and `teams/skills/<name>`.

**Change:**

| File | Lines |
|---|---|
| `CLAUDE.md` | 75 |
| `teams/skills/install/templates/claude-md-section.md` | 10 |
| `teams/README.md` | 231 (`waiting_human`), 265-268 (Watch) |
| `teams/KOR.md` | 229 (`waiting_human`), 263-266 (Watch) |
| `teams/docs/configuration.md` | 161 (two mentions) |
| `teams/docs/configuration.KOR.md` | 160, 161 |
| `teams/mcp/tasklog.mjs` | 3 (comment) |
| `teams/.claude-plugin/plugin.json`, `teams/.codex-plugin/plugin.json` | 4 (same description text) |
| `.claude-plugin/marketplace.json` | 191 (same description text) |
| `teams/scripts/test-dispatch-gate.mjs` | 131, 132 |
| `trophy/data/triggers.ts` | 789, 809, 824, 894 (generated) |

In `test-dispatch-gate.mjs`, `teams:board` stands for a skill that is not an entry skill. `teams:status` keeps the same result, because `ENTRY_SKILL_RE` (`teams/hooks/dispatch-gate.mjs:171`) lists only the run skills.

**A test the request does not list:** `teams/scripts/test-manifest.mjs:29-36` asserts that exactly 12 skills require teams. Removing four and adding one makes 9, so both the title and the number must change or the suite fails. The validator's `[teams] 15 skills` becomes 12.

**Run skills, bare names (dead names only).** A swap inside a step, table or output placeholder is still only a dead-name change.

| File | Lines |
|---|---|
| `teams/skills/orchestrate/SKILL.md` | 18, 151, 173 |
| `teams/skills/sprint/SKILL.md` | 19, 20, 51, 94, 95 |
| `teams/skills/submit/SKILL.md` | 16, 18, 19, 30, 31, 34, 36, 40, 77, 79, 80 |
| `teams/skills/take/SKILL.md` | 16, 18, 19, 39, 44, 45, 48, 60, 69, 70, 75, 77, 78 |

`take/SKILL.md:44` was missing from the upstream list. Not dead names: `sprint/SKILL.md:4` ("board" in trigger prose) and `:75` (`Board:` label). Where a file lists several retired names in `related` or Related Skills, they collapse to one `status` entry.

**Stay as history or test data:** `teams/CHANGELOG.md:87,220`, `teams/CHANGELOG.KOR.md:87,220`, dated files in `_repo/docs/plans/`, `_repo/docs/backlog.md`, the new rows in `_repo/deprecated/README.md`, and `harness/scripts/test-goal-gate.mjs:737` (test string; the harness plugin is left alone).

`teams:install` does not rewrite a CLAUDE.md that already has the teams block (`teams/skills/install/install.mjs`, `writeClaudeMd` returns `present`). Projects installed earlier keep `/teams:board` in their own CLAUDE.md. Changing that is an installer change, outside F2.

## 6. Retirement table

`_repo/deprecated/README.md` has four columns: Item, What, Last commit holding it, Restore (`git checkout <commit> -- <path>`). Skill rows name the item as a path, for example `planning/skills/roadmap-planning`, and the reason goes in What. The directory holds only that README. Fill the commit at build time with the last commit that still holds the files.

## 7. Trophy index

- **No CI step or git hook checks the real `trophy/data/triggers.ts`.** CI runs only `validate_plugins.py` and `check-copies.mjs` (`.github/workflows/validate-plugins.yml`). The files in `_repo/hooks/` do not call the builder. `_repo/scripts/test-build-trophy-index.mjs` runs `--check` on a temporary root.
- **The file is already stale.** `node _repo/scripts/build-trophy-index.mjs --check` exits 1 today. A comparison with a fresh index shows 21 unrelated skills differing: 5 with changed phrases (`develop:sql-pro` and four in portfolio) and 16 missing. Regenerating for F2 brings those in too. Open question 5.

## 8. Checks and baseline

| Command | Seen on 2026-12-24, before any change |
|---|---|
| `python3 _repo/scripts/validate_plugins.py` | PASSED, 18 plugins, teams 15 skills |
| `node _repo/scripts/check-copies.mjs` | ok |
| `node _repo/scripts/check-skeleton.mjs` | skeleton problems 0; frozen 2, neither in teams |
| `node --test teams/scripts/test-*.mjs` | full suite not run; `test-manifest.mjs` and `test-dispatch-gate.mjs` alone: 36 pass, 0 fail |

`check-skeleton.mjs` treats every `teams/skills/*` as frozen, so a malformed `teams:status` appears under "frozen", not "skeleton problems". The pass condition is that `teams:status` is in neither list. It needs Process, Output Template, What Claude Does / What You Do and Related Skills, in at most 200 lines. The four skills total 321 lines, so detail has to move to `references/`.

`.claude/rules/skill.md` says teams-mounted skills stay frozen until teams decides; the user's 2026-12-24 decision covers this merge. `.claude/conventions/boundaries.md` and `coding.md` hold mostly unfilled placeholders. The one concrete coding rule that applies is to match the surrounding file's idiom.

Principles in `_repo/docs/plans/2026-09-28-teams-cards-everywhere.md` (six phases, gates, two splits, planning deliverables, work on cards) are untouched by a read-only view change.

## 9. Open questions

Questions 1-7 are settled task decisions (section 1); write them as rules. The numbers are kept because other sections cite them.

**8, raised by the investigation, since decided by default (revisit with PO).** Should `teams:status` also tell a person with the pane that it can tail a STORY's raw driver stream, which the pane's LOG page does not show? No: name only the two settled exceptions. `tm_log` on a STORY key still works for anyone who asks.

| # | Closed question | Owner | Decision |
|---|---|---|---|
| 1 | Which package edits `teams/README.md` and `teams/KOR.md` if F1 also touches them? | Manager (shape) | F2 owns the Watch table and `waiting_human` row; F1 owns the pane section |
| 2 | Do F2's docs land after F1? The click-and-keys claim is true only then | Manager (shape) | Yes |
| 3 | Has E-bc401db6 (card 223) landed, and does it change a reply field the skill renders? The backlog still shows it in progress, and says to wait for it | Owner of E-bc401db6 | Build on today's replies; re-read the `tm_inbox` reply just before merging |
| 4 | All 16 phrases exceed the 250-character listing limit. Accept that? | PO | Keep all 16, put the most useful of each skill first, accept the warning |
| 5 | May the F2 change carry the 21 unrelated trophy entries? | Repo maintainer | Regenerate first in a separate commit, then again with the F2 change |
| 6 | Does `teams:status` add templates for `I-<slug>` and fan-out replies? | PO | No new template; render the returned rows in the EPIC-list table |
| 7 | Where does a person with the mod read the EPIC-level log and the auto-decided list once the four skills are retired? | PO | `teams:status`, which wraps `tm_log` and `tm_inbox` |

## 10. What to change in the PRD (attempt 2)

Edit in place; keep every id. Line numbers are the PRD's before the edit.

| Line | Now | Change |
|---|---|---|
| 26 | A person with the pane picks among four skills although `/teams-status` exists | Say what they still need `teams:status` for: the two exceptions |
| 32 | `teams:status` is the route where there is no mod; people with the pane are told to use `/teams-status` | Add the exception |
| 36 | In scope claims `teams/README.md` and `teams/KOR.md` whole | Limit to the Watch table and the `waiting_human` row |
| 38-43 | R1-R4 | Add R5, the exception |
| 62 | Success criterion 5 has no exception | Add it |
| 135, 139 | F2-US-3 and F2-AC-9 have no exception | Add it. F2-AC-9 stays on one line and holds `/teams-status`, `tm_log`, `tm_inbox`, `decided`, `teams:status` |
| 155, 157 | F2-US-5 names F1's pane section without its headings, as a default to revisit | State the ownership as a rule, with both headings, description and screenshots |
| 162 | F2-AC-14 calls `teams:status` only the no-mod route | Add the exception on the same line, with the words "EPIC-level log" and "auto-decided list". Keep the existing requirements |
| 188 | Does not say plainly that F2 does not wait | F2 does not wait for E-bc401db6, although the backlog says to |
| 208-219 | No row for the pane section | Add one: owner F1 |
| 227-234 | No row for closed question 7 | Add it |

Settled rules also carry "(default - revisit with ...)" at lines 100, 123, 157, 186 and 188. They read as half open; drop the suffix or call them settled. Line 100's second sentence (no new key-resolving rule) is not among the task's decisions, so keep its marker.
