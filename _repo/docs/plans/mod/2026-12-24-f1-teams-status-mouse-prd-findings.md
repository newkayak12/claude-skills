# Findings — F1, /teams-status by mouse

Read 2026-12-24 on branch `teams/its-newest-bullet-one-command/PLAN-F1-prd-teams-status-one` (HEAD `acebbfa3`).
Short names: `mod` = `teams/hooks/mod.tsx`, `pane` = `teams/hooks/pane.ts`, `draw` = `teams/hooks/teams-draw.tsx`,
`test` = `teams/hooks/mod.test.ts`. "Non-compact" = terminal, desktop, vscode; "compact" = every other surface, mobile today
(`pane:21-23`, `mod:960`).

Baseline: `cd teams && claude plugin test .` → 1628 pass, 0 fail, 4 files, 116.8 s. No live pane was opened; everything about a
live host below is an unknown, not a finding.

## Settled by the person (write as rules)

| Rule | Source |
|---|---|
| Only the views change; run skills stay ("실행은 명확한거 같은데... 보기가 많은거 같음") | user 2026-12-24, `_repo/docs/backlog.md:163` |
| One command, `/teams-status`, mouse selection on every page ("명령어 하나에 mod view를 마우스 인터렉션으로 그냥 선택해서 볼 수 있게") | user 2026-12-24, `_repo/docs/backlog.md:163` |
| `board`, `ticket`, `log`, `inbox` become one `teams:status` skill for hosts with no mod; the four are retired (F2 owns it) | user 2026-12-24 ("고"), `_repo/docs/backlog.md:163` |
| No engine or `tm_*` change; E-bc401db6 changes the leader layer in parallel | session decision, in the request |
| Every row a key opens also opens on click, one test per page | card 125 acceptance, `_repo/docs/backlog.md:163` |

## Page by page

| Page | Clickable today | Click tests today | Missing, non-compact | Missing, compact |
|---|---|---|---|---|
| HOME | EPIC and STORY rows, all surfaces (`mod:1228`, `mod:1046-1053`). ⚑ rows: one Button each on non-compact (`mod:1224`) | `teams-179 <surface>: HOME rows are Buttons; ...` (`test:5162`), four surfaces, EPIC and STORY rows only. **No test presses a ⚑ row on any surface** | next flag, close, refold; ⚑ row click test | each ⚑ its own target: one Button `flags` opens the selected flag, else the first (`mod:1218-1223`) |
| FLOOR | all Phase rows (`mod:1240`) | `teams-179 <surface>: FLOOR rows are Buttons and open their Phase` (`test:5173`, presses `p:2`) | back, next flag, close | none found |
| PHASE | worker, hand-off and decision rows **inside the 14-line window** (`mod:1245-1249`) | `teams-179 <surface>: PHASE workers, hand-offs and decisions are Buttons; ...` (`test:5180`) | back, next flag, close; rows outside the window | none: ▲ ▼ Buttons move the selection and the window follows (`mod:1377-1378`, `mod:1246-1247`); not tested on mobile |
| ENTRY | no rows by design (`mod:1279-1281`) | reached by click: `test:5180`. Left by mouse: none | back, next flag, close | back works (`mod:1380`); no test |
| STORY | Log, Report and answer rows (`mod:1299`, `draw:1067-1090`) | `teams-179 <surface>: STORY rows are Buttons and open the Log and the Report` (`test:5195`). **The answer row `r:answer` is never pressed** (key only, `test:3476`) | back, next flag, close; answer-row test | answer-row test |
| LOG | no rows; text | reached by click: `test:5195`. Left or scrolled by mouse: none | back, next flag, close, scroll | ▲ ▼ and back exist (`mod:1377-1380`); no test on this page |
| STORY_REPORT | no rows; text | reached by click: `test:5195`. Left by mouse: none | back, next flag, close | back exists; no test |
| EPIC_REPORT | no rows; Markdown body (`mod:1302-1324`) | reached by click, terminal only: `F1-AC-12 card 125` (`test:6371`, presses `p:6`), `F1-AC-13 card 125` (`test:6380`). By key: `test:3534` | back, next flag, close | back exists; no test |
| ANSWER | compact: one Button per option (`mod:1340-1343`), Back | `mobile ANSWER: an ask with options shows one Button per option ...` (`test:3867`); `mobile ANSWER: the back Button returns ...` (`test:3879`) | options are not drawn at all, only the text Input (`mod:1344-1349`); back, next flag, close | an ask with no options cannot be answered: `answer on a desktop` (`mod:1343`) |

`ui.press({ key })` in these tests fires a Button's `onPress`; it does not move a real pointer.

## Behaviour a story will rest on

1. **A click is select then open.** `press` selects the row, then runs the same `pageStep(... 'open')` as `d` (`mod:1037-1043`), so
   destinations come from one place, `openFrom` (`pane:115-136`).
2. **Destinations.** ⚑ ask → ANSWER; ⚑ other with a STORY → STORY; ⚑ other with none → FLOOR (`pane:122-124`). Phase 6 → EPIC_REPORT
   (`pane:125`). Judge row, or a worker with no STORY → the same PHASE (`pane:131-133`).
3. **An ended EPIC row unfolds on the first click**, opens FLOOR on the next (`pane:119-120`). So one click does not always open a page;
   a click still does what the key does.
4. **Back** (`pane:139-148`, `pane:229-238`): FLOOR and STORY → HOME; PHASE and EPIC_REPORT → FLOOR; ENTRY → PHASE; LOG and STORY_REPORT →
   STORY; ANSWER → the page it was opened from, else HOME. On HOME back folds the selected ended EPIC if it is unfolded, otherwise does nothing.
   A STORY opened from PHASE goes back to HOME, not PHASE.
5. **Next flag** selects the next ⚑ on HOME, wraps, and does **not** open it; with none it shows `No ⚑ waiting`
   (`pane:239-243`, `mod:1029`, `test:2816`, `test:2828`).
6. **Close** calls `$.ui.close` with this plugin's origin, which passes the Esc hook and closes from any page (`mod:1022`, `mod:1382`,
   `pane:201-204`). The person's own close (Esc or the host's mark) on a page other than HOME means back (`mod:924-930`).
7. **On ANSWER, `a`, `n`, `q`, `l` are text** (`pane:93`, `test:3811`). Leaving by key is an empty Enter, or Esc (`mod:1075`, `pane:193-196`).
   Closing on ANSWER leaves the page stored; the next open goes to the page before it with the draft dropped (`mod:372-375`, `test:3838`).
8. **Two ways of leaving ANSWER differ.** Empty Enter and Esc go through `leaveAnswer`, which shows `draft dropped` when something was typed or
   answered (`mod:365-371`). The compact Back and ⚑ Buttons go through `act` → `settle` → `fetchPage` → `settleAnswer` (`mod:1031-1036`,
   `mod:355-363`): the draft is dropped with no notice.
9. **Answer sending** (`mod:1071-1109`): questions are asked one at a time and sent once after the last; an option Button calls the same
   `submitAnswer(option)`; a second send while one is running is ignored (`busy`); a refusal or failure keeps the page and the answers so far,
   puts the last answer in the text box and shows the reason; success toasts, goes back and refreshes. Tests: `test:3747`, `test:3763`, `test:3792`.
   An option pressed on a non-compact surface would, on failure, replace whatever was typed in the box with the option's text (`mod:1107`).
10. **EPIC-level asks look broken on the ANSWER page (by reading, not run).** A flag whose card key is the EPIC key has `story: null`
    (`draw:304-305`, `view-summary.mjs:187-189`). `fetchPage` loads the draft with story `''` (`mod:496`, `mod:512`), but the page draws the draft
    only when `draft.story === storyId`, and `storyId` is `null` (`mod:991`, `mod:1328`). `askCard` also needs a STORY (`mod:1137`). So the
    question and options are not drawn; on compact it says `answer on a desktop`. A mouse-only answer is impossible there until this is fixed;
    the fix is inside `mod`. Story `''` also makes `answer.mjs --card` return every ask card of the task (`answer.mjs:54`), so
    matching the draft alone could show and answer a STORY's card; `--key <card key>` (`answer.mjs:6`) selects the right one.
11. **PHASE window.** 14 lines (`draw:665`, `draw:892`). It starts at `selected - 13` (`mod:1247`), so clicking a visible row never moves it down:
    on non-compact surfaces rows past line 14 are out of reach by mouse. ▲ n / ▼ n are plain text, not Buttons (`draw:900-904`).
12. **LOG window.** 14 lines, moved only by `w`/`s` or compact ▲ ▼ (`mod:1016-1017`, `pane:214-217`). It holds all the STORY's log rows, newest first.
13. **STORY_REPORT never needs scrolling today.** It draws at most six one-line sections (`draw:1105-1125`, `REPORT_KEYS` in
    `view-story.mjs:21`), under the 14-line window. Text longer than the row is cut with `…` and no key shows the rest either.
14. **EPIC_REPORT is not scrolled by `w`/`s`.** `docLines` is null there, so `maxScroll` is 0 (`mod:1013-1017`), although the footer says
    `w s scroll` (`mod:1372`, `mod:148`). The text is capped at 20,000 characters; a cut one shows a notice, and the file path is always drawn
    (`view-report.mjs:9-20`, `mod:1319-1322`).
15. **HOME, STORY and ENTRY are drawn whole, with no window** (`mod:1228`, `mod:1281`, `mod:1291-1301`). Content taller than the pane depends on the host.
16. **Footer.** Non-compact: key Input plus the language Button (`mod:1390-1395`); on ANSWER, a hint and the language Button (`mod:1385-1389`).
    Compact: ▲ ▼ open back ⚑ close and language (`mod:1375-1384`), with labels in both languages already (`mod:144`, `mod:236`). `footerPlan`
    already reserves width for `steps`, `open` and `close` and shortens the hint first (`draw:1166-1192`); the pane passes 0 and blanks (`mod:1374`).
17. **The breadcrumb is plain Text**, no click target (`mod:1167`).

## Existing tests the change must update, not duplicate

| Test | Pins |
|---|---|
| `test:3637` `mobile: the Buttons act on the selected row, ...` | the one-line compact flag section `⚑ 2  Cancel payment API › S2` |
| `test:1575` `<surface>: footer Input ...` | non-compact footer has only the `lang` Button |
| `test:481` and `test:661` | no `close` Button on non-compact |
| `test:3618`, `test:3851`, `test:3867` | compact footer order; ANSWER Button labels |

The test file already has a fixture for the ⚑ test: `P_FIXTURE` lists two flags with different destinations, `f:tA:ask:E-3f9a2c11/S2` (ANSWER) and
`f:tA:stall:S3` (STORY) (`test:2621-2650`, `test:2816-2826`). Neither goes to FLOOR; that case needs an EPIC-level non-ask card.

## What the retiring skills show against the pane

| Skill shows | Pane | Suggested mark |
|---|---|---|
| `teams:board`: every EPIC of every project, any state, grouped by initiative (`taskmanager-handlers.mjs:239-261`) | open EPICs of this repo, active in the last 24 h, or held, or waiting on a person (`view-floor-fs.mjs:21`, `:253-279`) | non-goal: the listing is view data, not a mouse gap |
| `teams:board`: a finished EPIC (`DONE`) | not listed: DONE, SETTLED, BLOCKED and CANCELLED are outside `OPEN` (`view-floor-fs.mjs:21`, `tickets.mjs:239-267`), and a page of an unlisted EPIC falls back to HOME (`pane:187-190`) | non-goal, with a backlog card (settled) |
| `teams:board`: STORY rows with state, tasks x/y, last verdict | HOME STORY rows: state, try, bar, score, reason (`draw:337-364`) | already there |
| `teams:board`: role column, daemon pid and liveness, `doc_path` | not drawn | non-goal |
| `teams:ticket`: STORY state, progress, last verdict | STORY page (`mod:1285-1301`) | already there |
| `teams:ticket`: worktree path and branch, reporter, links (`blocked_by`, `blocks`, `implements`), human assignments, `doc_path` (`taskmanager-handlers.mjs:374-389`) | not drawn (EPIC rows name a linked worktree only, `draw:380`) | non-goal: not in the pane's payload |
| `teams:log` on a STORY: raw driver stream, up to 500 lines | LOG page: ledger events of that STORY, a different source (`view-events.mjs:250-276`) | non-goal; do not call them equal |
| `teams:log` on an EPIC: the task ledger (`tasklog.mjs:10`) | no page. PHASE shows hand-offs and decisions per Phase | non-goal: read it through `teams:status` (settled) |
| `teams:inbox` cards that are asks | ⚑ rows → ANSWER | in scope |
| `teams:inbox` cards that are author work or `human_gate`: acceptance and briefing path | ⚑ row → STORY or FLOOR; neither field drawn | non-goal: no payload field; submitting is a run skill |
| `teams:inbox` across every project | ⚑ of listed EPICs only | non-goal, as the first row |
| `teams:inbox` auto-decided list (`decided`) | not shown. The decisions payload reads no `auto_decided_pin` or ask timeout (`view-status.mjs:90-152`) | non-goal: read it through `teams:status` (settled) |

`teams:status` (F2) wraps the same four tools, so these stay readable by a skill after the merge.

## Project rules the PRD must cite

- `.claude/conventions/verification.md`: commands are blank; only the pass bar is filled (checks pass **and** one end-to-end run).
  `coding.md` has two real rules: match the surrounding idiom; comments state constraints. `boundaries.md` has only blanks.
- `.claude/rules/maintaining.md`: `cd teams && command claude plugin test .`, counts reported.
- `.claude/rules/mod.md`: every surface; unbroken at 190 and 110 columns; seen live; the demo render is approved by the user before the card
  closes; one README image per changed surface, introduced in README.md and KOR.md. F1 meets this in the pane section it owns
  (F1-US-7); F2 owns only the Watch table and the `waiting_human` row (settled, PLAN default; see "Second pass").
- `Desktop check` on card 125 (`_repo/docs/backlog.md:162`) is a person's check and stays open. Its steps say "Back is the key `a`, not a click":
  that text will be out of date once F1 ships.
- Prior pane decision F4-AC-27: "a click or a key both work" (`2026-10-18-f4-teams-pane-prd.md:121`). The same PRD kept answering out of the pane;
  answer mode has since shipped (`mod:1068-1109`), so that line is not current.

## Assumptions, by load

- **Load-bearing, unverified:** a real click reaches a pane Button on terminal, desktop and vscode. Tests only fire `onPress`.
- **Load-bearing, unverified:** pane content taller than the window can be scrolled by mouse. `05-spike-2.md` planned the check; no findings file exists.
- **Significant:** a click does not take focus from the key Input. The Desktop check has a retry rule for keys that stop working after a click.
- **Definition:** "visible flag" = every flag in `home.flags`; HOME has no window, so all of them are drawn.

## Requirements analysis

Working notes that fed the PRD. The R ids are local to this file; the PRD's stories and criteria replace them.

### Actors
- Person at a terminal, desktop or vscode session — has a pointer and a keyboard.
- Person on mobile — has taps only, no Input.
- Teams engine — sends the listing and takes answers through `answer.mjs`; unchanged.

### Rules
- Every row a key opens opens on click, to the same page — `backlog.md:163`.
- Existing keys keep their meaning: `w s d ⏎ a n q l`, Esc — the request; `pane:86-89`.
- No engine, `tm_*` or answer CLI change — the request.
- On ANSWER, letters are text — `pane:93`.
- The footer never breaks at 190 or 110 columns — `.claude/rules/mod.md`.

### Open questions
The six questions first listed here are settled (PLAN defaults); see "Settled since the first pass". What is still open is
under "Still open".

### Items

#### R1 — Every ⚑ on HOME is its own click target on every surface
depends on: none
- R1-AC-1: Given a mobile pane with two flags of different destinations and the first flag or a non-flag row selected, When the second visible flag is pressed once, Then the second flag's own page opens.
- R1-AC-2: Given the same listing on terminal, desktop and vscode, When the second visible flag is pressed once, Then the same page opens.
- R1-AC-3: Given an ask flag, a flag with a STORY and a flag with none, When each is pressed, Then ANSWER, STORY and FLOOR open.

#### R2 — Back, next flag and close can be clicked on non-compact surfaces
depends on: none
- R2-AC-1: Given any page except ANSWER, When back, next flag or close is pressed, Then the stored page, selection and closed state equal those after `a`, `n` or `q`.
- R2-AC-2: Given HOME, When back is pressed with an unfolded ended EPIC selected, Then it folds; otherwise nothing changes.
- R2-AC-3: Given 190 and 110 columns in English and Korean, When the footer is drawn, Then it is one line with the key Input, no cut label.

#### R3 — An ask can be answered and left by mouse on non-compact surfaces
depends on: R2
- R3-AC-1: Given an ask with options, When it is drawn, Then each option is a Button and the text Input is still there; a press sends that option once.
- R3-AC-2: Given several questions, When options are pressed in turn, Then one send follows the last, with one entry per question.
- R3-AC-3: Given an ask with no options, When it is drawn, Then only the Input is offered and back still leaves by mouse.
- R3-AC-4: Given a refused or failed send, When it returns, Then the page, the earlier answers and the reason stay.
- R3-AC-5: Given a typed draft, When back is pressed, Then nothing is sent, the page before opens and the dropped-draft line shows, the same notice as Esc (settled).
- R3-AC-6: Given an EPIC-level ask, When its flag is pressed, Then its question and options are drawn.

#### R4 — Content past the window is reached by mouse on non-compact surfaces
depends on: none
- R4-AC-1: Given a LOG of more than 14 rows, When the scroll control is pressed repeatedly, Then the last row is drawn, and the first again on the way back.
- R4-AC-2: Given a PHASE of more than 14 lines, When only the mouse is used, Then the last row can be shown and opened.
- R4-AC-3: Given an EPIC report longer than the pane, When only the mouse is used, Then its last line can be read, by the pane's own control (settled).

#### R5 — One click test per page, keys unchanged
depends on: R1, R2, R3, R4
- R5-AC-1: Given the nine pages, When the suite runs, Then each has a test for its rows, or for how it is reached and left by mouse.
- R5-AC-2: Given the key tests that exist today, When the suite runs, Then they pass with no change to what a key does.

Checks run: gap (write:plans step 4) 1 found (R3 leaves by the R2 control; now in `depends on`); ambiguity (write:plans step 5) 2 found ("visible flag" and "back on HOME", both defined above)

## What no source answered

What the host's own close mark looks like on each surface, and what `role="dismiss"` does with it. The code
comment at `mod:920-923` says the live Esc behaviour is itself unchecked. The host type docs the comments refer to are not in this tree
(`teams/.claude-plugin/types/` is absent). The other open points are under "Still open" below.

## Second pass (attempt 2, HEAD `cf465b5d`; no teams code changed since `acebbfa3`)

### Settled since the first pass (write as rules, no "default - revisit" marker)

All are decided under task/PLAN (default), in the request. The line numbers are the attempt 1 PRD's places to change.

| Rule | PRD place |
|---|---|
| F1 owns the pane section of `teams/README.md` and `teams/KOR.md` (the `/teams-status` description and its screenshots). F2 owns the Watch table and the `waiting_human` row. F1 is built first; F2's documents land after it | Out of scope :279-280, open question 5 :298, new Scope rule |
| Build now on today's replies; do not wait for E-bc401db6; re-read the `tm_inbox` reply just before merging. A new flag still follows the three destinations (ANSWER, STORY, FLOOR) | open question 4 :297, new Scope rule, Verification step |
| EPIC_REPORT has its own mouse scroll control; the host is not relied on | F1-AC-24 :214-215 |
| A finished EPIC's report is out of F1; the build adds a backlog card | :97, :282-283 |
| The EPIC-level log and the auto-decided list are read through `teams:status`, also by a person who has the pane | :103, :107, :284 |
| Leaving ANSWER by mouse with a draft shows the same dropped-draft line as Esc and empty Enter, on every surface | F1-AC-10 :156-157 |
| Clicking an option sends it at once; typed text is discarded | F1-AC-13 :172 |
| The implementer makes the real mouse run in a terminal session; partial if real clicks cannot be made there | Verification 2 :261-263 |

Card 125 says "Wait for E-bc401db6" (`_repo/docs/backlog.md:163`). The later settled decision replaces that; it is not a conflict to
reopen. The only commit found that names E-bc401db6 is a backlog one (`f65540b9`), so card 223 is still in progress.

### The pane section today, and what in it is stale

The section is `## Mod (Claude Code live UI)`, `teams/README.md:390-494`, and `## Mod (Claude Code 라이브 UI)`, `teams/KOR.md:386-490`.
F2's rows lie outside it: `waiting_human` at README:231 and KOR:229, the Watch table at README:263-269 and KOR:261-267. So a diff shows
whether F1 kept to its part. The pane section names none of `teams:board`, `teams:ticket`, `teams:log`, `teams:inbox`.

| Text | README | KOR | What the code does now |
|---|---|---|---|
| Tabs Home, Floor, STORYs, Decisions, Log, Report on keys `0`-`5`; "opens on Home (key `0`)" with metric tiles and lanes | :407 | :403 | Nine pages, HOME first (`pane:69`); keys are `w s d ⏎ a n q l` (`pane:86-89`). No number key exists |
| `j`/`k` move, `g` opens `/graph-status`, ↑↓ pick a Decisions card | :407 | :403 | None of these keys is in `PAGE_KEYS`; no `graph-status` text in `teams/hooks/*.ts*` |
| `Esc` closes the pane | :407 | :403 | Only on HOME; on other pages Esc goes back (`pane:193-204`) |
| End-of-run card: `report` opens the Report tab | :409 | :405 | It opens FLOOR with the Phase 6 row selected (`mod:1436-1447`) |
| "Report tab. Key `4`" | :410 | :406 | EPIC_REPORT, opened from FLOOR's Phase 6 row (`pane:125`) |
| Image captions that say "tab" | :445, :448, :472, :475, :481 | :441, :444, :468, :471, :477 | pages, not tabs |

Still true, keep: the surface and headless answers at the end of README:407 (`pane:28-37`); a Markdown report capped at 20,000 characters.

### Images, page by page

I opened the ten `pane-*`/`status-*` pane images at full width, `pane-floor-app` and `end-card`; I did not open the 110-column ones.
Only `teams/README.md` and `teams/KOR.md` reference the pane images (`git grep`), so a removed file leaves no other broken link.

| Page or view | Image now | What it shows | For F1-US-7 |
|---|---|---|---|
| HOME | `pane-home.png`, `pane-epics.png` | old tab row (`0-5 tabs`, `j k row`) | replace with one HOME image; remove the other |
| HOME, app | `pane-home-app.png` | a drawn board; HOME now draws rows only (`mod:1201-1230`) | remove (cannot be retaken with `mod-shot.py`) |
| FLOOR | `pane-floor.png`, `pane-floor-110.png` | current page, old footer | retake both |
| PHASE | `pane-phase.png`, `pane-phase-110.png` | current page, old footer | retake both |
| ENTRY | none | - | new |
| STORY | `pane-story.png`, `pane-story-110.png`, `pane-threads.png` | current page, old footer | retake all three |
| LOG | none | - | new, with ▲ ▼ |
| STORY_REPORT | none | - | new |
| EPIC_REPORT | `pane-report.png` | old tab row, and a real home path and task id in the file path line | replace, with ▲ ▼ and a fictional path |
| ANSWER | none | - | new, with option targets |
| old Teams and Decisions tabs | `status-teams.png`, `status-decisions.png` | tabs that no longer exist | remove from both files and from disk |
| timeline and packages chart | `pane-floor-app.png` | the Svg chart only; F1 does not change it | keep |
| band, card, toast, gate, guard | `status-band*.png`, `end-card.png`, `toast.png`, `gate.png`, `status-guard.png` | not changed by F1 | keep; correct the card's text only |

All nine pages change on non-compact surfaces, because back, next flag and close are added to every footer (F1-US-2). `.claude/rules/mod.md:59-64`
asks for one image per changed surface, fictional generic demo data, and one or two lines in README.md and KOR.md on what the image tells
the person and when. The file names for new images are the drafter's to choose.

`mod-shot.py` reads `tmux capture-pane` (`_repo/scripts/mod-shot.py:143`), so it captures the terminal only. Mobile (each ⚑ its own target),
desktop and vscode renders cannot be made with it: report them as not captured. `--pane` crops to the pane's box (`:141`). It needs headless
Chromium. Nothing in it clicks.

### Material for F1-US-7 (criteria from F1-AC-28; the wording is the drafter's)

User: a person who reads the README to learn how to use `/teams-status`, in English or Korean. Need: text and pictures that match the pane.

1. Both files' pane sections change in the same commit (`.claude/rules/maintaining.md`, README and KOR move together) and both describe: every page
   reached by click and by keys; back, next flag and close; ▲ ▼; clickable answer options. Mobile differs: no text Input, `answer on a desktop`
   for a free-text ask (`mod:1343`).
2. The stale text in the table above is replaced in both files, with no number-key tabs left.
3. One refreshed image per changed page (table above), made with `_repo/scripts/mod-shot.py` from fictional demo data.
4. Images of the old layout are replaced or removed, reference and file together.
5. Each refreshed image is in both files with one or two introducing lines, English in README.md and Korean in KOR.md.
6. The F1 change touches neither the Watch table nor the `waiting_human` row.

Check for Verification: the F1 commit lists both files; every `docs/images/…` path in the two pane sections exists under `teams/docs/images/`;
the diff has no hunk in F2's rows. No script does this today: `repo-rules.mjs` only warns when a README is staged without its KOR.md.
Do not name `teams:status` in the pane section text: that skill ships with F2, which lands later.

### Decided by default (default - revisit with F1 implementer)

- `w`/`s` scroll EPIC_REPORT as ▲ ▼ do, as its footer already says (F1-AC-25).
- Tall HOME, STORY and ENTRY pages have no window and F1 adds none. The live run checks them; a row that cannot be reached by mouse means the
  goal is reported as partial and a backlog card is written (PRD Verification 4).

### Still open

- Live-host facts, for the live run (PRD open questions 1 to 3): a real click reaching a Button, focus after a click, the host's close mark.
