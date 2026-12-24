# PRD F1 — `/teams-status` is the one live view: every page reached by mouse click as well as keys

2026-12-24. Feature area F1 of backlog card 125 (`_repo/docs/backlog.md:163`). F2 (the `teams:status` skill and the four
retirements) is planned separately. Evidence: `2026-12-24-f1-teams-status-mouse-prd-findings.md`, read on HEAD `acebbfa3`.

Short names: `mod` = `teams/hooks/mod.tsx`, `pane` = `teams/hooks/pane.ts`, `draw` = `teams/hooks/teams-draw.tsx`,
`test` = `teams/hooks/mod.test.ts`. "Non-compact" surfaces are terminal, desktop and vscode. "Compact" is every other
surface, mobile today (`pane:21-23`, `mod:960`). A "visible flag" is every flag HOME lists (`home.flags`; HOME has no window).

## Goal

With only the `/teams-status` command, a person reaches every teams view in the mod pane by mouse alone, and still by
keys alone. The user, 2026-12-24: '명령어 하나에 mod view를 마우스 인터렉션으로 그냥 선택해서 볼 수 있게'.

## Problem

**Domain.** A status pane inside a coding client, watched while several unattended agent runs are working. What is
particular to it:

- A ⚑ flag means a run is waiting for a person. Reaching the right flag and answering it is the urgent act; the rest is
  reading.
- The same pane is drawn on a terminal, a desktop app, an editor and a phone. A phone has taps and no text Input. The
  others have a pointer and a keyboard.
- Terminal users drive it by single letters (`w s d ⏎ a n q l`, `pane:86-89`) and Esc, and expect those not to change.
- While answering, letters are text, not commands (`pane:93`).
- The pane redraws on its own as runs move. It only reads state; the one write is an answer through `answer.mjs`.

**What is wrong today.** Most rows already open on click (see the page table). These do not work by mouse:

1. On compact HOME all flags are one Button, which opens the selected flag or else the first (`mod:1218-1223`). The
   second flag cannot be tapped.
2. Non-compact surfaces have no click target for back, next flag or close. Those Buttons are only in the compact footer
   (`mod:1375-1384`), and the breadcrumb is plain Text (`mod:1167`).
3. On non-compact surfaces an ask's options are not Buttons, only a text Input (`mod:1340-1349`).
4. By reading the code, not reproduced: an EPIC-level ask (a flag with no STORY) draws no question or options on any
   surface (`mod:1328`). The pane also asks `answer.mjs` for that card with an empty STORY, which returns every ask card
   of the task (`mod:496`, `teams/scripts/answer.mjs:54`), so the first one may belong to a STORY.
5. On non-compact surfaces LOG moves only by `w`/`s` (`mod:1016-1017`, `pane:214-217`), and PHASE rows past the 14-line
   window cannot be brought into view by mouse (`mod:1246-1247`).
6. EPIC_REPORT is not scrolled by `w`/`s` at all (`maxScroll` is 0, `mod:1013-1017`), although its footer says
   `w s scroll` (`mod:148`, `mod:1372`).
7. The pane section of `teams/README.md` and `teams/KOR.md` already describes an older pane: tabs on keys `0`-`5`,
   `j`/`k` and `g`, Esc closing from anywhere, a Report tab, and images with that tab row (findings, "The pane section
   today"). A reader cannot learn the pane from it, by mouse or by keys.

## Target users

| User | Wants to | Does today instead |
|---|---|---|
| Person at a terminal, desktop or vscode session, hand on the mouse | look across EPICs, open one, go back, answer what is waiting | clicks a row, then has to type `a`, `n`, `q` or the answer |
| Person on a phone (mobile surface) | tap the flag that matters and answer it | gets only the first or the pre-selected flag from the flag line |
| Person who works by keys | the same pane with the same keys | unchanged |
| Person reading the README in English or Korean | learn what `/teams-status` shows and how to drive it | reads about tabs and keys that no longer exist |

## Solution overview

`/teams-status` stays the only command, and only the views change. Every row that a key opens also opens on one click,
to the same page, on every surface. On HOME each ⚑ is its own target. A click does exactly what selecting the row and
pressing `d` does, so an ended, folded EPIC row unfolds first and opens FLOOR on the next click (`pane:119-120`).

Non-compact surfaces gain clickable back, next flag and close, ▲ ▼ on the pages where content sits outside the window,
and one click target per answer option beside the text Input. Keys, the footer's key Input and the answer command stay
as they are.

The pane section of `teams/README.md` and `teams/KOR.md` then describes and shows that pane, in both languages.

## Scope

### Rules (settled)

- Only the views change. Run skills stay as they are (user, 2026-12-24).
- One view command, `/teams-status`, with mouse selection on every page (user, 2026-12-24).
- `board`, `ticket`, `log` and `inbox` merge into one `teams:status` skill for hosts with no mod, and the four are
  retired. F2 owns this (user, 2026-12-24, "고").
- No engine or `tm_*` change.
- Every row a key opens also opens on click, to the same page (`_repo/docs/backlog.md:163`).
- Existing keys keep their meaning: `w s d ⏎ a n q l` and Esc.
- F1 owns the pane section of `teams/README.md` and `teams/KOR.md`: the `/teams-status` description and its
  screenshots. F2 owns the Watch table and the `waiting_human` row (settled, PLAN).
- F1 is built first, and F2's documents land after it (settled, PLAN).
- F1 builds now on today's replies. It does not wait for E-bc401db6, and re-reads the `tm_inbox` reply just before
  merging. A new flag still follows the existing three destinations: ANSWER, STORY, FLOOR (settled, PLAN). This replaces
  card 125's "Wait for E-bc401db6".
- EPIC_REPORT has its own mouse scroll control; the host's scrolling is not relied on (settled, PLAN).
- A finished EPIC's report is not opened by F1. The F1 build adds a backlog card for it (settled, PLAN).
- The EPIC-level log and the auto-decided list are read through `teams:status`, also by a person who has the pane
  (settled, PLAN).
- Leaving ANSWER by mouse with a draft shows the same dropped-draft line as Esc and empty Enter, on every surface
  (settled, PLAN).
- Clicking an answer option sends it at once and discards typed text (settled, PLAN).
- The implementer makes the real mouse run in a terminal session, and reports it as partial if real clicks cannot be
  made there (settled, PLAN).

### Page table

Test names are quoted from `test`; `<surface>` runs on all four surfaces.

| Page | Clickable today | Existing click test | Gap, non-compact | Gap, compact | Closed by |
|---|---|---|---|---|---|
| HOME | EPIC and STORY rows on all surfaces (`mod:1228`); each ⚑ row on non-compact (`mod:1224`) | `teams-179 <surface>: HOME rows are Buttons; an EPIC row opens FLOOR and a STORY row its STORY page` (`test:5162`); no test presses a ⚑ row | no next flag or close control (`mod:1390-1395`); ⚑ rows untested | flags are one Button (`mod:1218-1223`) | F1-US-1, F1-US-2 |
| FLOOR | all Phase rows (`mod:1240`) | `teams-179 <surface>: FLOOR rows are Buttons and open their Phase` (`test:5173`) | no back, next flag, close (`mod:1390-1395`) | no gap | F1-US-2 |
| PHASE | worker, hand-off and decision rows inside the window (`mod:1245-1268`) | `teams-179 <surface>: PHASE workers, hand-offs and decisions are Buttons; a driver opens its STORY, the judge stays, an entry opens ENTRY` (`test:5180`) | no back, next flag, close; rows past the window (`mod:1247`) | no gap: ▲ ▼ move the selection and the window follows (`mod:1246-1247`, `mod:1377-1378`), untested | F1-US-2, F1-US-5 |
| ENTRY | no rows (`mod:1279-1281`) | reached: `test:5180`; leaving: none | no back, next flag, close | no gap: back exists (`mod:1380`), untested | F1-US-2, F1-US-6 |
| STORY | Log, Report and answer rows (`mod:1299`, `draw:1067-1090`) | `teams-179 <surface>: STORY rows are Buttons and open the Log and the Report` (`test:5195`); the answer row is opened only by key (`test:3476`) | no back, next flag, close | no gap; answer row untested | F1-US-2, F1-US-6 |
| LOG | no rows (`mod:1282-1284`) | reached: `test:5195`; leaving or scrolling: none | no back, next flag, close, scroll | no gap: ▲ ▼ and back exist (`mod:1377-1380`), untested | F1-US-2, F1-US-5 |
| STORY_REPORT | no rows (`mod:1282-1284`) | reached: `test:5195`; leaving: none | no back, next flag, close | no gap: back exists (`mod:1380`), untested | F1-US-2, F1-US-5 |
| EPIC_REPORT | no rows (`mod:1302-1324`) | reached, terminal only: `F1-AC-12 card 125: d on the five S FLOOR rows reaches exactly PHASE 1, PHASE 2, PHASE 5 and EPIC_REPORT` (`test:6371`), `F1-AC-13 card 125: the report card of an S entry opens FLOOR on p:6 and d on it reaches EPIC_REPORT` (`test:6380`) | no back, next flag, close; no scroll | ▲ ▼ do nothing (`mod:1013-1017`); leaving untested | F1-US-2, F1-US-5 |
| ANSWER | compact: one Button per option, and back (`mod:1340-1343`, `mod:1380`) | `mobile ANSWER: an ask with options shows one Button per option and a tap submits it through answer.mjs; no Input` (`test:3867`); `mobile ANSWER: the back Button returns to the page it was opened from and drops the draft` (`test:3879`) | no option Buttons (`mod:1344-1349`); no back, next flag, close (`mod:1385-1389`) | EPIC-level ask draws no question (`mod:1328`) | F1-US-2, F1-US-3, F1-US-4 |

Destinations come from one place (`pane:115-136`) and do not change: an ask flag opens ANSWER, another flag with a
STORY opens STORY, a flag with none opens FLOOR; FLOOR's Phase 6 opens EPIC_REPORT.

### What the retiring skills show against the pane

| Skill shows | Pane today | Mark for F1 | Source |
|---|---|---|---|
| `teams:board`: every EPIC of every project, any state, grouped by initiative | open EPICs of this repo that are recent, held or waiting on a person | non-goal: which EPICs are listed is not a mouse gap | `teams/mcp/taskmanager-handlers.mjs:239-261`, `teams/scripts/lib/view-floor-fs.mjs:21`, `:253-279` |
| `teams:board`: a finished EPIC | not listed; its pages fall back to HOME, for keys too | non-goal; the F1 build adds a backlog card | `view-floor-fs.mjs:21`, `pane:187-190` |
| `teams:board`: STORY state, tasks, last verdict | HOME STORY rows: state, try, bar, score, reason | no difference in scope; the pane's fields are its own | `draw:337-364` |
| `teams:board`: role column, daemon pid and liveness, `doc_path` | not drawn | non-goal | findings, comparison table |
| `teams:ticket`: STORY state, progress, last verdict | STORY page | already reachable | `mod:1285-1301` |
| `teams:ticket`: worktree path and branch, reporter, links, human assignments, `doc_path` | not drawn (EPIC rows name a linked worktree only) | non-goal: not in the pane's data | `taskmanager-handlers.mjs:374-389`, `draw:380` |
| `teams:log` on a STORY: raw driver stream | LOG page: that STORY's ledger events, a different source | non-goal; the two are not equal | `teams/scripts/lib/view-events.mjs:250-276` |
| `teams:log` on an EPIC: the task ledger (the EPIC-level log) | no page; PHASE shows hand-offs and decisions per Phase | non-goal; read through `teams:status`, also by a person who has the pane | `teams/mcp/tasklog.mjs:10` |
| `teams:inbox` asks | ⚑ rows lead to ANSWER | in scope (F1-US-1, F1-US-3, F1-US-4) | `pane:122-124` |
| `teams:inbox` author work and `human_gate` cards: acceptance, briefing path | ⚑ row leads to STORY or FLOOR; neither field drawn | non-goal: not in the pane's data; submitting is a run skill | findings, comparison table |
| `teams:inbox` across every project | flags of listed EPICs only | non-goal, as the first row | findings, comparison table |
| `teams:inbox` auto-decided list | not shown | non-goal; read through `teams:status`, also by a person who has the pane | `teams/scripts/lib/view-status.mjs:90-152` |

## Success criteria

1. From a freshly opened pane, each of the nine pages that exists for the data is reached and left using clicks only.
2. Every row a key opens also opens on click, to the same page, on terminal, desktop, vscode and mobile.
3. Every visible flag is its own click target on every surface.
4. An ask with options can be answered using clicks only on every surface.
5. Every existing key test passes with no change to what a key does.
6. `cd teams && command claude plugin test .` passes, counts reported, plus one real run of the pane.
7. The pane section of README.md and KOR.md describes and shows the changed pane, with no number-key tabs left.

## User stories

### F1-US-1 Each ⚑ on HOME is its own click target

**User:** a person with several runs waiting, often on a phone. **Need:** tap the flag that matters, not the one the
pane picked.

- F1-AC-1: Given any surface and two or more flags on HOME, When the pane is drawn, Then each visible flag is its own
  click target.
- F1-AC-2: Given an ask flag, a non-ask flag with a STORY, and a non-ask flag with no STORY, When each is pressed once
  with no prior selection, Then ANSWER, STORY and FLOOR open respectively, the same pages `d` opens for them.
- F1-AC-3: Given the test `F1 mobile: a press on the second visible flag opens its own page, not the first's` (a mobile
  mount with at least two flags of different destinations), When the second visible flag is pressed once, first with
  the selection on the first flag and then with it on a non-flag row, Then the second flag's page opens and not the
  first's.
- F1-AC-4: Given the same listing on terminal, desktop and vscode, When the second visible flag is pressed once under
  the same two selections, Then the same page opens.
- F1-AC-5: Given compact HOME with flags, When drawn at 190 and 110 columns, Then each flag is on one line, the selected
  one is marked, and a long title ends in `…`.

Test to update: `mobile: the Buttons act on the selected row, no Input is mounted, HOME is spend and elapsed only, ⚑
with none draws the hint` (`test:3637`), which pins the one-line flag section.

### F1-US-2 Back, next flag and close by mouse on non-compact surfaces

**User:** a person at a terminal, desktop or vscode. **Need:** move around without touching the keyboard.

- F1-AC-6: Given a non-compact surface, When any of the nine pages is drawn, Then back, next flag and close can each be
  clicked, labelled in English and Korean.
- F1-AC-7: Given HOME, When back is pressed, Then it does what `a` does: it folds the selected ended EPIC if unfolded,
  and otherwise changes nothing. Next flag does what `n` does: it selects the next flag, wrapping, without opening it,
  and with no flag shows `No ⚑ waiting`. Close does what `q` does.
- F1-AC-8: Given a page other than HOME and ANSWER, When back, next flag or close is pressed, Then the stored page, the
  selection and the open or closed state equal those after `a`, `n` or `q`.
- F1-AC-9: Given ANSWER, When back is pressed, Then the pane leaves as an empty Enter does. When next flag is pressed,
  Then HOME opens with the next flag selected. When close is pressed, Then the pane closes and the next
  `/teams-status` opens the page ANSWER came from.
- F1-AC-10: Given ANSWER with typed text or earlier answers, When it is left by back or next flag, on any surface, Then
  nothing is sent and the dropped-draft line shows, as it does for Esc and empty Enter; after close, it shows when
  `/teams-status` next opens the pane.
- F1-AC-11: Given 190 and 110 columns in both languages, When a non-compact footer is drawn, Then the key Input is
  still there (on ANSWER, its hint), and, with ▲ ▼ drawn where F1-US-5 puts them, no line wraps, no label is cut and
  nothing is pushed under another. The key hint may be shortened, as `draw:1166-1192` already does.

Tests to update: the footer and close-Button pins at `test:481`, `test:661` and `test:1575`, and the surface mount test
at `test:3618`.

### F1-US-3 Answer an ask by mouse on non-compact surfaces

**User:** a person answering a run's question. **Need:** pick an offered option with one click, and still type freely.

- F1-AC-12: Given an ask with options on a non-compact surface, When ANSWER is drawn, Then each option is a click target
  and the text Input is also there; one press sends that option once through the existing answer command.
- F1-AC-13: Given typed text in the box, When an option is pressed, Then the option is sent at once and the typed text
  is discarded.
- F1-AC-14: Given an ask with no options, When ANSWER is drawn, Then only the Input is offered and the pane can still be
  left by mouse.
- F1-AC-15: Given an ask with more than one question, When options are clicked (or answers typed) in turn, Then one send
  follows the last answer, with one entry per question.
- F1-AC-16: Given a refused or failed send, When it returns, Then the page, the earlier answers, the last answer (in the
  box) and the reason stay, and another click or Enter can send.
- F1-AC-17: Given ANSWER, When the person leaves by the back control without sending, Then the answer command is not
  called and the page it was opened from shows.
- F1-AC-18: Given a typed answer, When Enter is pressed, or an empty Enter, Then it is sent, or cancelled, as today, and
  the answer command's arguments are unchanged.

Test to update: `<surface>: ANSWER mounts with Box, Text and Button only (…)` (`test:3851`).

### F1-US-4 An EPIC-level ask shows its question

**User:** a person who clicked an EPIC-level ask flag. **Need:** see the question and answer it.

- F1-AC-19: Given a task with an ask on the EPIC itself and another on one of its STORYs, When the EPIC-level flag is
  pressed on any surface, Then ANSWER draws the EPIC card's question (not the STORY's), who asks and how long it has
  waited, with its option targets where it has options, and the Input on non-compact.
- F1-AC-20: Given that task, When the EPIC ask is answered by option or by typed text, Then the answer is sent for the
  EPIC card's key and the STORY's ask is not answered.

The defect was found by reading (`mod:496`, `mod:1137`, `mod:1328`; findings, behaviour 10). The build starts with a
test that reproduces it, and reports if it does not reproduce. The fix stays in the mod: `answer.mjs --card` already
takes `--key <card key>` (`teams/scripts/answer.mjs:6`, `:54`), so the answer CLI contract does not change.

### F1-US-5 Content outside the window is reached by mouse

**User:** a person reading a long log, report or Phase. **Need:** reach the last line without keys.

Non-compact surfaces draw ▲ ▼ on LOG, STORY_REPORT, EPIC_REPORT and PHASE; compact surfaces keep the ones in their
footer.

- F1-AC-21: Given a LOG longer than the window on a non-compact surface, When ▼ is pressed repeatedly, Then the last row
  is drawn, and ▲ brings back the first; each press moves as `s` or `w` does.
- F1-AC-22: Given STORY_REPORT, When ▲ or ▼ is pressed, Then it moves as `w` or `s` does. Today the page has at most six
  lines (`draw:1105-1125`), so nothing moves and every drawn line is already visible.
- F1-AC-23: Given a PHASE longer than the window on a non-compact surface, When only the mouse is used, Then ▼ brings the
  last row into view and a click opens it.
- F1-AC-24: Given an EPIC report longer than the window, on any surface, When only ▲ ▼ are pressed, Then its last line
  and then its first line can be read. The pane scrolls it itself and does not rely on the host. The file path and the
  truncation notice are still shown.
- F1-AC-25: Given EPIC_REPORT, When `w` or `s` is pressed, Then it moves as ▲ or ▼ does, so the footer's `w s scroll`
  is true (default - revisit with F1 implementer).

"Full text" means what the pane already holds: the report is capped at 20,000 characters upstream
(`teams/scripts/lib/view-report.mjs:9-20`). Line-based scrolling must not garble the Markdown body; that is a build risk.

### F1-US-6 One click test per page, keys unchanged

**User:** the maintainer. **Need:** a mouse path that cannot silently break.

- F1-AC-26: Given the test table below, When the suite runs, Then each of the nine pages has its named test and it
  passes.
- F1-AC-27: Given the key tests in `test`, including `keys: n jumps to the next flag from any page and wraps`
  (`test:2816`) and `ANSWER: q w a s d n l are text, the language key is inert, `/` holds, and the language Button still
  works` (`test:3811`), When the suite runs, Then `w s d ⏎ a n q l` and Esc mean what they meant before; the only
  behaviour gained is F1-AC-25.

### F1-US-7 The pane section of README.md and KOR.md describes and shows the changed pane

**User:** a person who reads the README to learn how to use `/teams-status`, in English or Korean. **Need:** text and
pictures that match the pane in front of them.

The pane section is the `/teams-status` description and its screenshots, inside `## Mod (Claude Code live UI)`
(`teams/README.md`) and `## Mod (Claude Code 라이브 UI)` (`teams/KOR.md`).

- F1-AC-28: Given the F1 change, When the commit that edits the pane section of `teams/README.md` is inspected, Then the
  same commit edits the pane section of `teams/KOR.md`, and both say that every page is reached by mouse click as well as
  by keys.
- F1-AC-29: Given either pane section, When it is read, Then it describes the back, next flag and close controls, the
  up/down (▲ ▼) controls and the pages that draw them, and clickable answer options; and it says that mobile has no text
  Input, so a free-text ask is answered on terminal, desktop or vscode.
- F1-AC-30: Given either pane section, When it is read, Then the description of tabs opened by number keys `0`-`5` is
  replaced by the pages and keys the pane has, and nothing left in it describes the pane's Home as metric tiles, a stage
  pipeline and story lanes, or names `j`/`k`, `g` for `/graph-status`, ↑↓ with Enter to pick a Decisions card, Esc
  closing from every page, or a Report tab (the end card's `report` button opens FLOOR with the Phase 6 row selected).
  The board text that `/teams-status` answers with on mobile and headless runs is unchanged, and so is its description.
- F1-AC-31: Given the changed surfaces, which are the pane pages HOME, FLOOR, PHASE, ENTRY, STORY, LOG, STORY_REPORT,
  EPIC_REPORT and ANSWER, When the images are inspected, Then each page has a refreshed terminal image made with
  `_repo/scripts/mod-shot.py` from fictional, generic demo data, with no real project, task, company or person's work and
  no real home path or task id. `mod-shot.py` captures the terminal only, so the mobile, desktop and vscode renders are
  reported as not captured.
- F1-AC-32: Given the existing images of the old layout, When the F1 change is made, Then `pane-home`, `pane-floor`,
  `pane-floor-110`, `pane-phase`, `pane-phase-110`, `pane-story`, `pane-story-110`, `pane-threads` and `pane-report` are
  replaced by new captures, and `pane-epics`, `pane-home-app`, `status-teams` and `status-decisions` are removed, file
  and references in both languages together. `pane-floor-app` (the chart only) stays (default - revisit with F1
  implementer).
- F1-AC-33: Given each refreshed image, When README.md and KOR.md are read, Then both show it, with one or two lines
  saying what it tells the person and when, in English in README.md and in Korean in KOR.md.
- F1-AC-34: Given the F1 change to `teams/README.md` and `teams/KOR.md`, When its diff is inspected, Then neither file's
  Watch table nor its `waiting_human` row is edited.

The pane section does not name `teams:status`, because that skill ships later with F2 (default - revisit with F1
implementer).

## Test table

`ui.press` fires a Button's action; it does not move a real pointer (findings, page by page).

| Page | Test (existing is named; "new" is to be written) | Surfaces | Pressed | Expected |
|---|---|---|---|---|
| HOME | existing `test:5162` for EPIC and STORY rows; new F1-AC-2 to F1-AC-4 for ⚑ rows, adding a non-ask flag with no STORY to the fixture | all four | EPIC row, STORY row, each ⚑ | FLOOR, STORY; ANSWER, STORY, FLOOR |
| FLOOR | existing `test:5173`; new leave step | all four | a Phase row; back | PHASE; then HOME from FLOOR |
| PHASE | existing `test:5180`; new window step | all four (window step: a PHASE over 14 lines) | rows; ▼, then the last row | its destination (`pane:131-134`) |
| ENTRY | new (reached as in `test:5180`) | all four | an entry row; back | ENTRY; then PHASE |
| STORY | existing `test:5195` for Log and Report; new for the answer row | all four | Log, Report, answer row | LOG, STORY_REPORT, ANSWER |
| LOG | new | all four | Log row; ▼ ▲; back | LOG moves; then STORY |
| STORY_REPORT | new | all four | Report row; back | STORY_REPORT; then STORY |
| EPIC_REPORT | existing `test:6371`, `test:6380` (terminal); new for all four | all four | FLOOR's Phase 6 row; ▼ ▲; back | EPIC_REPORT, last line drawn; then FLOOR |
| ANSWER | existing `test:3867`, `test:3879` (mobile); new for non-compact and the EPIC-level ask (F1-AC-19, F1-AC-20) | all four | ⚑ ask; an option; back | ANSWER; one send; the page before |

The new tests also cover next flag and close by press on non-compact surfaces (F1-US-2).

## Verification

Per `.claude/conventions/verification.md` (checks pass **and** the changed behaviour is exercised end to end) and
`.claude/rules/maintaining.md`:

1. `cd teams && command claude plugin test .`, with pass and fail counts reported. Baseline on `acebbfa3` with only these
   two documents added: 1628 pass, 0 fail, 4 files.
2. One real run: `claude --plugin-dir ./teams` in tmux, open with `/teams-status`, then by real clicks only: an EPIC row,
   a Phase row, an entry, back to HOME, a STORY, Log, ▼, back, Report, back, FLOOR's report row, ▼, each kind of flag,
   an answer option (on a disposable run), next flag, close. Then one pass by keys, including close by Esc, `q` and the
   command again, and one open from the band line (`.claude/rules/mod.md`). Who and how: the implementer in a
   terminal session; if real clicks cannot be made there, the result is reported as partial.
3. Capture at 190 and 110 columns. `.claude/rules/mod.md` also asks for a live look on Desktop or Remote Control and the
   user's approval of the demo render before the card closes; report any of these not done.
4. The run records whether tall HOME, STORY and ENTRY pages (drawn whole, `mod:1228`, `mod:1281`, `mod:1291-1301`)
   scroll by mouse. F1 adds no window to them; if a row there cannot be reached by mouse, the story goal is reported as
   partial and a backlog card is written (default - revisit with F1 implementer).
5. Documentation check for F1-US-7: one commit changes both `teams/README.md` and `teams/KOR.md`; every image referenced
   in either pane section exists under `teams/docs/images/`; the diff has no hunk in the Watch table or the
   `waiting_human` row.
6. Just before merging, re-read the `tm_inbox` reply and check that any new flag follows ANSWER, STORY or FLOOR.

The "Desktop check" item on card 125 (`_repo/docs/backlog.md:162`) is a person's manual check. It stays open and F1
does not claim it. Its step saying back is a key and not a click will be out of date once F1 ships.

## Out of scope

- `tm_*` tools, `tm_inbox` semantics, the engine, and the answer CLI contract: views only.
- What reaches the inbox: E-bc401db6 is changing it in parallel.
- New commands, and the retired web viewer.
- The run skills.
- The `teams:status` skill and the retirement rows: F2.
- In `teams/README.md` and `teams/KOR.md`, the Watch table and the `waiting_human` row: F2's parts of the two files.
- Version bump and CHANGELOG entry: releases are batched and fixes land unbumped (`.claude/rules/maintaining.md`).
- A finished EPIC's report in the pane: it leaves the listing for keys too. The F1 build adds a backlog card.
- The EPIC-level log and the auto-decided list in the pane: read through `teams:status`, also by a person who has the
  pane.
- Typing a free-text answer on mobile: that surface has no Input and keeps `answer on a desktop` (`mod:1343`).
- A clickable breadcrumb: the back control covers it.
- New engine fields to match what the retiring skills show.
- The blank entries in `.claude/conventions/` (build, lint, naming, boundaries) state no rule to follow.

## Open questions

| # | Question, or assumption | Owner | Default if nobody answers | Story |
|---|---|---|---|---|
| 1 | Does a real pointer click reach a pane Button on terminal, desktop and vscode? Tests only fire the action. | F1 implementer, live run | Assumed yes; where it does not, report that surface as failed | all |
| 2 | Does a click take focus from the key Input, so that keys stop working until retried? | F1 implementer, live run | Assumed no; if it does, record it and fix within the mod before claiming "keys keep working" | F1-US-2, F1-US-6 |
| 3 | What does the host's own close mark look like per surface, and what does it do with the close control's dismiss role? Unchecked live (`mod:920-923`). | F1 implementer, live run | Keep today's handling: the person's close means back off HOME and close on HOME; the pane's close control always closes | F1-US-2 |
| 4 | E-bc401db6 changes what reaches the inbox. Closed. | settled, PLAN | Build now on today's replies; do not wait for E-bc401db6; re-read the `tm_inbox` reply just before merging. Any new flag still follows the existing three destinations (ANSWER, STORY, FLOOR) | F1-US-1, F1-US-4 |
| 5 | Order and file ownership between F1 and F2. Closed. | settled, PLAN | F1 is built first and writes its own pane section and captures; F2 then edits only its own rows (the Watch table and the `waiting_human` row) | F1-US-7 |
