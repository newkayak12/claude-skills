# Backlog

How cards get here and how a Sprint pulls them: `.claude/rules/backlog.md`.

Skills sharing a superpowers name are our own rewrites with improved behaviour: improve them,
never retire them as duplicates, and never reference superpowers.

## Ready

### Urgent

238. **[긴급도 높음] teams daemon: budget sweep stops when nothing is accepted, instead of looping**
   - Why: 2026-12-30, task 7f2a40a3 (teams 0.72.1, cwd claude-skills/chore): no work after 2026-12-24 10:30, yet the daemon appended `budget_swept {nothing_accepted: true}` to the ledger several times a second for 6 days — daemon CPU 98%, ledger 326 MB, fseventsd 100%. Cause in code unverified. Worked around by killing the daemon and `tm_retry` (attempt 4). User: "-> 백로그".
   - Acceptance: a sweep with nothing accepted backs off or ends the loop (no ledger write when state is unchanged); a test runs the daemon idle and asserts bounded ledger growth and CPU.

Priority (user, 2026-10-17): "사용자 UI친화가 우선순위가 높아" — the UI cards below come first.
Card 101 comes before them (user, 2026-10-29: "최우선").
The portfolio flow comes before everything (user, 2026-10-30: "전체적으로 계획 한거 백로그로 넣고
우선순위 최상으로 두고 해주세요"): 102, then 103, then 54 (A → C → B, user 2026-10-29: "네네 하시져").
Card 103 (portfolio engine bugs) shipped and closed 2026-10-30 by hand: renumber fences, `쪽`-cell
double replace, collision refusal, write only after verify; material items in `sources/material/`;
untouched chart warnings in check and build (manage 33/33, material 24/24, test_deck 226 ok).
Card 54's flow shipped 2026-10-30 by hand (see the card); then 104. Portfolio is urgent (user,
2026-10-30: "portfolio urgent로"): its cards go before every other card, 101 included.
Portfolio cards are worked in their own session (user, 2026-11-11: "port쪽은 정리해줘 다른 세션에서
할거고"); a teams session skips that section and starts with teams (same day: "teams부터"), in the
order under "teams plugin bugs".

### portfolio flow — own session (design: `_repo/docs/plans/2026-10-30-portfolio-flow.md`)





153. **The deck render is checked against PowerPoint, and the 3.2.0 audits catch what they missed**
    - Why: after portfolio 3.2.0 (2026-11-14) the deck renderer is checked only against Word's saved
      page breaks for the resume (`word_check`); nothing says the cached LibreOffice lays a pptx out
      as PowerPoint does. On a real 31-page deck the new audits found the blind judge's lone words and
      mixed footnote marks with no false hit, but missed: blocks unevenly spaced on one body page and
      the gap before a closing "lessons" block (`uneven` groups only pairs the template spaces alike);
      template slot text under ~9pt (KPI cards) passes check; `orphan` flags a single word but not a
      2–3 word tail after a full line.
    - Acceptance: one deck exported to PDF by PowerPoint is compared page by page with the cached
      renderer's PDF (line breaks and block positions), the differences written down, and the audits
      tuned to it; `uneven` reports the two missed gaps on a fixture shaped like that page; check
      warns on slot text under a stated size; `orphan` covers a 2–3 word tail without a false hit on
      the real deck; `test_deck.py`, `test_render.py`, `test_office_render.py` with counts.

136. **The bundled renderer on macOS and arm64**
    - Why: Linux x86_64 shipped in 3.1.0 (2026-11-13): `install-renderer --yes` unpacks a pinned,
      SHA-256-checked LibreOffice 26.8.3 deb set under `~/.cache/claude-portfolio/` without root, and
      PyMuPDF (cp311-abi3 manylinux x86_64 wheel) stands in for poppler; a full fictional run rendered
      with no docker. Left: macOS (the dmg path prints a hint only; unverified that a dmg-extracted
      `.app` runs headless past Gatekeeper/quarantine), arm64 and Python < 3.11 for PyMuPDF, and the
      pinned URL lives under `stable/`, which moves when a new stable ships (no fallback URL).
      PyMuPDF can merge side-by-side table cells on one baseline into one line.
    - Seen 2026-11-13 on a local copy of a real workspace: the same resume.docx (NanumSquare in both
      PDFs) renders 3 pages on the cached LibreOffice 26.8.3 and 2 on the docker image (25.8.7); a
      7.5pt line's pitch is 13.5pt against 10.5pt, so the page budget depends on the renderer. The
      deck audit gave 15 problems / 25 template-own on the cache against 14 / 6 on docker. Settled the
      same day: the Word template's saved page marks (`w:lastRenderedPageBreak`) match the cached 26.8.3
      on 3 of 3 pages and docker's 25.8 on 2 of 3, so the pinned build is the Word-like one; resume
      `render` now checks this on every run (`word_check`). The impossible deck values ("688pt 거슬러")
      were PyMuPDF blocks spanning two frames, now split: 13 / 9 on the cache against 14 / 6.
    - Acceptance: on a Mac with no LibreOffice and no docker, `install-renderer --yes` then render
      works with the spacing off; `test_render.py` and `test_office_render.py` with counts there.
      Carried: the real workspace drops its `postbuild_layout.py` once its deck.mdx moves to
      `place:`, `{sup}` and the two options (the user's call).

### Mods and naming — UI first (design: `_repo/docs/plans/mod/2026-10-16-mod-detail-and-parallel-runs.md`)


Mods, in the user's words: "전체적으로 mod가 더 디테일해야할거 같아 일단 있다 그 이상 이하도 아니게보인다"
(2026-10-15); "각 스킬에 특화되도록 사용자 친화적으로!"; "팀즈 하네스 그래프 병렬 실행 시 모드 어떻게
그릴지 고민하기"; "실제 사용 유아이같이 고도로 발달하고 사람이 보기좋게가 가장 중요 정보도 다
표현하고"; "저렇게 디테일하게 mod를 만들고 공을 들이자는거야" (scrothers/statusline as the bar,
2026-10-16). Folds in former cards 27, 29, 31. Each card's acceptance is the design doc §4 card of
the same letter, plus: the three-row band, priority-drop segments, dark/light theme, a `demo` fixture
(`minimal`/`full`/`parallel`/`narrow`), seen live at 190 and 110, README/KOR shot. UI/UX first
(user: "저건 뭘하는지 눈에 캐릭터로 보이잖아 그런 직관적인걸 원하는거야 UIUX를 고려하자고"): a glance,
not a read — each worker's state is one icon and colour (spinner while acting; no character faces, user:
"캐릭터눈 딱히 크게 필요는 없긴 한뎅"), and the user sees the `demo` render before a card is done.
Cards 40–43 and 50 shipped and approved 2026-10-22 (harness, teams, graph, session panes; failure
toasts).

220. **trophy `/trophy-telemetry status` reads `unasked` after `/clear` while the store holds `no`**
   - Why: E-14af5dc9 live check (2026-12-22, cards 192/193 shipped there): on a `/clear`-ed screen `status` printed `unasked` (also right after `/trophy-telemetry off`) while `trophy_*.json` held `no`. Cause unverified: maybe the consent atom hydrates to its default (`mod.tsx:49`) before the store loads; not reproduced at `9a54d714`. Same run: the real store file's sha changed while every throwaway run wrote `no` and the real consent stayed `yes` — inferred to be the driving session, not proven.
   - Reproduced 2026-12-23 (auto-clear live run, session mod dev copy): `/trophy-telemetry status` `yes (v3)` before a `/clear` → `unasked (earlier yes — needs re-consent)` after, and stayed so after a second clear; the guard-denials pane also went 2 → 0. So `/clear` drops the in-memory consent for a user who said `yes`, and the auto-clear makes that happen unprompted.
   - Acceptance: a test or tmux run where `/clear` then `status` reads the stored consent; if it reads `unasked`, the band does not reappear for a user who already said `no`.

### session plugin

222. **session auto-clear: person checks left (shipped session 0.19.0, card 221, E-725e0161/E-bf824351/E-dbc5e41e, gate 92)**
   - Why: the clear was seen live (`cleared ctx 80824 → 43935`, new context = handoff only); not yet checked by a person: a Remote Control run, the Clears demo, the deferral in a real session with a background agent. `/clear` also drops trophy consent (card 220) and the guard-denials pane (status-line count kept).
   - Acceptance: a person runs `/auto-clear 20` in a real session with a background agent running and sees the clear wait, then happen; card 220 notes whether consent survives.

### develop plugin


### lifestyle plugin

216. **trip-research: facilities brief proven on more than one run, with a "none nearby" exit**
    - Why: card 214 closed 2026-12-21 (E-ed9e1c94, gate 90 at the bar, test-trip 79/0): stop replies now fill `facilities[]` (13 on run 2, 0 hand fixes) and privacy flags bare hotlines; but run 1 failed and only run 2 passed after a brief fix (n=1), and the fix removed the "genuinely none nearby" exit.
    - Acceptance: the brief allows an explicit "none within walking distance" entry; two more real runs (one rural) fill or explicitly empty `facilities[]` with 0 hand fixes.

### Repo and rules

### Subagents and parallel runs — use and clean up (user, 2026-10-17)


### trophy plugin

217. **trophy: find the real mode that starts unbound with a surface; guard every hook label by a table test**
   - Why: card 215 closed 2026-12-21 (E-94b3fbf0, gate 92, trophy 333/0): register calls guarded, `$exception` replaced by fixed-code `diag_hook_error`; unit tests were red on old code. But plain `claude -p` did not reproduce the throw (returns at the `surfaces []` guard), so which real mode hit it on 2 installs is unknown; nothing checks the 14 hook-site labels are distinct.
   - Acceptance: after the trophy 0.13.0 rollout, PostHog shows `diag_hook_error` by label (or none) — the mode named from it. (Table test shipped 2026-12-23, E-4eb6f978, trophy 0.14.1, 352/0; PostHog 2026-12-23: 0 `diag_hook_error` ever — wait for data.)

### teams plugin bugs


223. **teams: fill the 장 (EPIC leader) seat — CEO (main) / 장 / 구성원, only real problems reach main** — E-bc401db6 partial ($42.92 of $40, PRD only): PRD + findings accepted (11 stories, 47 AC, 19 OQ) and split P1-P7 judged sound, all in `01910089` on branch `teams/teams-fill-epic-leader-seat-ceo/PLAN-F1-prd-epic-leader-seat` (keep it); next Sprint builds from that PRD with a larger box, after card 228
   - Why: user, 2026-12-24, comparing teams with https://code.claude.com/docs/en/agent-teams: "현재 구조가 Main(나, CEO) 그 아래 장, 그래 구성원 이렇게"; "장 자리가 사실상 비어 있다 -> 이거 채워야만 해"; "진짜 문제가 있는 것만 나한테 올라와야함 그러니까 main SEssion을 자꾸 쓰지". Today the TaskLeader is the daemon (code), so leader judgment rises to main: picking carry-over and opening the next Sprint, `tm_retry({repackage})` on an integrate conflict, asks the answer node forwards, coordinating several EPICs. History: v0.13.0 removed the model TaskLeader because it only polled and relayed ($14.19 of a $45.92 run, 0 files, 0 decisions; `_repo/docs/plans/2026-09-21-teams-server-owns-the-loop.md`). Official agent teams cannot be the whole answer: one team per session, a lead's teammates stop when its session ends, `-p` forms no team.
   - Acceptance: (1) the daemon keeps the loop and state; the 장 never polls or relays and is woken only by a decision event; (2) the four duties above move from main to the 장; main gets only approval and what only the person can decide, counted on one real run (escalations to main before vs after); (3) judges stay separate `-p` calls (author ≠ judge); (4) every 장 decision is a ledger event, cost per decision measured against the v0.13.0 baseline; (5) the 장's vehicle is chosen by experiment — a daemon-spawned interactive agent-teams lead (tmux; teammates run `-p` drivers; lead killed and respawned resumes from the ledger; its permission prompts reach `tm_inbox`) vs a long-lived `-p` session — and teams still runs when `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` is off. The agent-teams TUI need not show (user, 2026-12-24: "굳이 AgentTeam원에 대한 tui가 안떠도 되긴함"): `/teams-status` is the view; the lead's tmux session exists only to keep it interactive. A design doc in `_repo/docs/plans/` before code.

227. **teams: a package's nodes can read the EPIC's merged PRD and findings it is told to follow**
   - Why: 2026-12-24, E-bc401db6/P1 plan node: Read of `.teams_output/team/E-bc401db6/10-prd.md` denied (outside the worktree), findings only in commit `01910089`; it parked on `tm_ask`, the answer node could not settle it (read-only), and it reached the person. Worked around by hand: copies in the worktree's `tmp/`. Cause unverified (permission mode vs worktree boundary).
   - Acceptance: a package worktree gets the PRD and every file its brief names as rules (copy under a gitignored path, or an allowed read); a test where a package plan node reads them; no ask of this kind in the next L run.

228. **teams: an L task's planning cannot eat the whole budget before a package runs**
   - Why: 2026-12-24, E-dc0e8ac7 (card 125) ended partial at $44.35 of `budget_usd` 40 (team.json): both PRDs accepted on attempt 2, plan-integrate rejected once, then P1/P2 killed in budget grace ($4.27 of $4.00) and P3 never dispatched; nothing shipped.
   - Acceptance: the size/plan stage estimates the cost of planning + packages and either refuses an L box too small or reserves a share for packages; the report says which; checked on a fixture.

229. **teams judges get the floor the request allows, and stop demanding more**
   - Why: 2026-12-24 triage of 248 runs (0.60-0.72): E-dc0e8ac7 PLAN-F2 critique asked for "four fresh no-mod runs" where the request accepts one routing probe; PLAN-F1 critique read the click rule stricter than the brief; `child:gate` rejections x33 in 9 runs, many on form (heading names, string patterns). Each rejection reruns the whole card. L runs: 1 complete of 25.
   - Acceptance: critique/gate prompts carry the request's stated minimum and a rejection must cite a request or acceptance line it fails; a fixture where a stricter-than-request demand is refused; rejection count on the next L run reported.

230. **teams areas name an owner for shared outputs (README/KOR, shared files)**
   - Why: 2026-12-24, E-dc0e8ac7 plan-integrate rejected: both cards disowned the README/KOR pane section, both cards reran.
   - Acceptance: the areas stage lists cross-area outputs with one owning area; areas-critique refuses an unowned one; test on a fixture.

237. **teams report judge fails with `spawn E2BIG` — prompt passed on argv**
   - Why: 2026-12-26, E-ce378039: every package accepted, integrate verified, gate:goal 92, then `report` failed "judge process for report could not start: spawn E2BIG", so the task ended `blocked` with no `80-report.md` from the stage and held the push. Cause likely the report prompt on argv past the OS limit (unverified).
   - Acceptance: judges take their prompt on stdin or a file; a test with a prompt larger than `getconf ARG_MAX`; a report stage failure still writes a report (state named) instead of blocking.

231. **teams human_gates never auto-pass on an unwatched run: park, then time out to a decision state**
   - Why: 2026-12-24 review of a weakness table (user: "확인하고 backlog화"): `teams/mcp/graph-humangate.mjs:40-54` returns "human_gates named this stage but the run is not interactive - auto-passed". A gate the person asked for is skipped exactly when nobody watches.
   - Acceptance: a `human_gates` node on a non-interactive run goes to `waiting_human`; `ask_timeout` (or a new default) ends it as `needs_decision` (card 233), never as pass; tests for both; README/KOR note.

232. **teams hooks fail closed where they guard scope, and say when the write record broke**
   - Why: 2026-12-24: `teams/hooks/own-writes.mjs:62-67` `catch { /* fail open */ } exit(0)` — the own-writes record stops silently; `teams/hooks/dispatch-gate.mjs:19-20` "Fails open on every error … worse than no hook" (deliberate). So scope limits and who-wrote-what turn off without a trace.
   - Acceptance: a scope gate that cannot read its own state denies with a reason (a missing config still means no gate); own-writes on error writes a `record_failed` mark that makes `scope_verdict` report `own_record:false`; one deliberately broken-input test per hook. Keep the person's escape (remove the config) working.

233. **teams: a stop on block or budget ends as `needs_decision`, not a silent partial**
   - Why: 2026-12-24: 17 of 25 L runs since 0.60.0 ended `partial` (run archive); E-dc0e8ac7 ended partial with nothing shipped. The person learns only by reading the report.
   - Acceptance: a budget/timebox stop or an exhausted fix loop ends in `needs_decision` with options (more budget / cut scope / stop) as a `tm_inbox` card; choosing one resumes or closes; the push hold treats it as released only once chosen or cleaned; tests. With card 228.

234. **teams worktrees carry the project's gate config even when it is not committed**
   - Why: 2026-12-24: `dispatch-gate.mjs:199-210` reads only `<cwd>/.claude/teams-dispatch.json`, no file = no gate; worktrees are made from HEAD, so an uncommitted config is absent there and a session in that tree is ungated. Nothing in `teams/mcp/` copies it (grep). Same root as card 227 (files a worktree needs but does not have).
   - Acceptance: the daemon copies the main checkout's `teams-dispatch.json` into each worktree it makes (git-ignored), or the gate reads the main checkout's via `git rev-parse --git-common-dir`; a test with an uncommitted config.

235. **teams: move checkable rules from skill text into the engine; prompts keep only the job**
   - Why: 2026-12-24: v0.13.0 moved the loop into code, but `teams/skills/orchestrate` (623 lines with references) and stage contracts in prompts still carry rules a model is trusted to follow.
   - Acceptance: a list of every must/never line in teams skills and prompts with its enforcer (engine, hook, prose only), like `.claude/rules/enforcement.md`; each checkable one moved to code with a test, or marked prose-only with a reason.

236. **teams vendor contract: one adapter interface instead of stderr regexes**
   - Why: 2026-12-24: `teams/adapters/codex-exec-adapter.mjs` classifies failures by regexes over stderr (8 sites); run archive shows `adapter exit 1` x14 in 9 runs with no cause on the failure row.
   - Acceptance: a written contract (spawn, events, exit → failure kind, usage-limit signal) both claude and codex adapters implement; an unmatched failure is recorded `unknown` with its stderr tail; contract tests per adapter.

Hold (not a card yet): teams task state in SQLite with one writer. `teams/mcp/store.mjs` `mutateTask` already locks → reads fresh → writes tmp + rename, and the archive shows no corrupted task file; reopen when one does. Until then a real multi-process test of `mutateTask` and `foldChild` is the cheaper check.

224. **teams:install warns when `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` turns named Agent calls into teammates**
   - Why: 2026-12-24, agent-teams docs: with the variable on, an Agent call with a `name` launches as a teammate (lead's permission mode, prompts in the lead). Unverified whether teams/harness/agents skills name their Agent calls.
   - Acceptance: grep of named Agent calls reported; `teams:install` detects the setting and says what changes; test in `test-install.mjs`.

225. **harness fallback: `TaskCompleted` / `TeammateIdle` hooks enforce the stage checklist**
   - Why: 2026-12-24, `harness/engine/fallback.md` keeps its `TaskCreate` checklist by prose only; agent-teams hooks can refuse a completion (exit 2). harness is stable: needs the user to reopen it.
   - Acceptance: user reopens harness; a hook refuses completing a stage whose gate did not pass; `node harness/scripts/test-goal-gate.mjs` all passed.

226. **Subagent model rule enforced by `CLAUDE_CODE_SUBAGENT_MODEL`, not prose**
   - Why: 2026-12-24, `maintaining.md` "every subagent call names its model" is prose only; the agent-teams docs list `CLAUDE_CODE_SUBAGENT_MODEL` / `_FORCE` as the model source.
   - Acceptance: decide where it is set (repo `.claude/settings.json` or not at all); `enforcement.md` row updated.

218. **teams fan-out (shipped E-02d82433, gate 93): close its test gaps and see one real fan-out run**
   - Why: E-02d82433 (2026-12-22) shipped `tm_open({requests})` with >1 item and no size → one size-S task per item under a `fanout.json` parent. Left by its report: the concurrency sampler stops with the test, not when all children end; `fanout.json` budget split checked by reading code only; no assert that size L writes no `fanout.json`; `tm_clean`/`tm_retry` refusal on a parent untested. Assumed defaults (user may change): fan-out is `tm_open` only (`tm_run` keeps one L task); the parent has no daemon or ledger; `tm_wait`/`tm_cancel` on the parent refuse and name the children.
   - Acceptance: those four tests added; the next multi-card Sprint opened without `size` runs as a fan-out, counts reported.

219. **teams size judge may split one request into parallel units ("M") without an L PLAN** — after 218
   - Why: same request as 218 (2026-12-22), option B, deferred. The size prompt (`teams/mcp/prompts.mjs:108`) answers only S or L, and the S path runs one harness in one worktree (`taskmanager-harness.mjs:213`), so independent parts of one request run serially.
   - Acceptance: decide after 218 ships whether single requests often hold independent parts; if so, a size M runs K units in their own worktrees, merged in order, with a test of 2 disjoint units.




Order (user, 2026-11-06: "125, 130, 129 128순으로"): 125 → 130 → 129 → 128's leftovers.
Next follow-up after E-f8f880f9 (user, 2026-11-21: "171 -> 170 -> 169 순으로 다음 FU"): 171 → 170 → 169 (173 belongs with them: it blocked E-f8f880f9; then 172),
ahead of the order above.

169. **teams reaches an installed Codex from inside a driver, or says why not** — E-66cb76c8 skipped it (budget); plan in that EPIC's PLAN-F2 PRD (`.teams_output/team/E-66cb76c8/10-prd.md`)
   - Why: 2026-11-21, E-f8f880f9 (PLAN-F1 worktree, `.teams_output/broker/probe-codex-read-only.json`):
     with `vendor: "auto"` the probe found `codex-cli 0.170.0` but its smoke printed
     `bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted` and no ready token, so it was
     judged "codex unreachable" and every node ran on Claude. The same "Codex unreachable" is in the
     E-0ad41780 and E-6ff25a30 rows (2026-11-04). User: "하는게 맞을거야 그 환경에는 codex가
     있을거거든". Cause: Codex's bubblewrap sandbox cannot set up loopback in the driver's
     environment; which layer denies the netlink call is unverified. Known since 2026-09: this host has
     `kernel.apparmor_restrict_unprivileged_userns = 1`, so bwrap cannot create a namespace and only
     `danger-full-access` runs (a per-run `policy` opt-in); a host fix needs sudo (the user's call).
   - Acceptance: in a teams driver the probe reaches Codex and a size-S run shows a node on the codex
     vendor; where the environment truly forbids it, `tm_status` names the cause (the bwrap line), not
     only "unreachable". `node --test teams/scripts/test-*.mjs` with counts.
   - 2026-11-23 probe (driver-like env, CLAUDECODE=1 + HARNESS_CHILD_DRIVER=1, macOS seatbelt, codex-cli 0.166.0): read-only: codex unreachable: You’ve hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again at Dec 3rd, 2026 2:46 PM.; workspace-write: codex unreachable: You’ve hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again at Dec 3rd, 2026 2:46 PM. Cause naming shipped by run card-169-codex-reach. Codex-vendor-node half: partial, blocked by the usage limit until 2026-12-03 14:46.
   - 2026-12-22 E-30bbd39b (gate 100): the adapter passes `-c approval_policy="never"` on all three `codex exec` calls; before that the real cause was hidden behind "approval request failed". Live on codex-cli 0.177.4: workspace-write fails `sandbox-start` with the bwrap line named; read-only falls back to `danger-full-access`. Left: a node on the codex vendor needs the host's userns restriction lifted (sudo, the user's call) or a per-run `danger-full-access` policy opt-in.

125. **teams retires the web viewer; `/teams-status` is the one live view, raised in quality** — E-8faf33b9 blocked on a PRD merge bug (fixed `899dba47`); E-701e2856 (2026-11-07, $35.82) planned
   - 2026-11-28 ccad7088 (E-dc7b8204, gate 94): STORY page clipped at 110, size-S rail draws its five steps, crumbs name the step, graph-route S steps mapped. Left: live click/refresh on the desktop app.
   - **Desktop check — the one item left (`/teams-status` pane: click and refresh). A person runs it; this card stays open until they report.**
   - One command for every view — **shipped `01b89288`** (E-ce378039, gate 92; teams 3016/3014/0 fail/2 skip, plugin test 1790/1790, validate 18/18); left: the same desktop click check above. History: E-dc0e8ac7 partial (PRDs only, budget) (user, 2026-12-24, on tidying the 15 teams skills: "명령어 하나에 mod view를 마우스 인터렉션으로 그냥 선택해서 볼 수 있게"). The read-only skills `board`, `ticket`, `log`, `inbox` give way to `/teams-status`: EPIC list, STORY detail, log, report and the ⚑ inbox (answer mode) are all reached in the pane by mouse click as well as keys, no second command. Acceptance: every row a key opens also opens on click (a `pane.ts` test per page); the four skills merged into one `teams:status` skill for hosts with no mod, wrapping `tm_board`/`tm_ticket`/`tm_log`/`tm_inbox` (user chose it, 2026-12-24: "고"); the four retired with rows in `_repo/deprecated/README.md`; a session with no mod (Codex, `-p`) still reads state through `tm_board`/`tm_ticket`/`tm_log`/`tm_inbox`; README/KOR updated together. Wait for E-bc401db6 (card 223): the 장 layer changes what reaches the inbox. Run skills stay as they are (user, 2026-12-24: "실행은 명확한거 같은데... 보기가 많은거 같음"); only the views are cut.

     Before you start (all must hold):
     - teams 0.70.0 or newer. Read the version in the plugin list (`/plugin`). If you cannot read it, write `version unknown` and do not count a pass.
       After installing or updating teams, start a new session.
     - Claude Code 2.1.292 or newer. If it says modules are not turned on for installed plugins, set `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1`.
     - A session started in the Claude desktop app's Code tab (not attached later, not through Remote Control), in the same repo as the task (main checkout or a linked worktree).
     - A task of size L that is running, with a package STORY on HOME (`P1`, `P2`, …, not a `PLAN-…` planning STORY) whose page shows a worker under `Now`.
       A size-S task has no STORY page.
     - The pane is closed.

     How the pane works:
     - One click on a row opens it. HOME is the page headed `teams`; other pages show a path at the top.
     - Back is the key `a`, not a click, on every page below HOME **except the answer page**. There letters are typed text, and back is Enter with the box empty
       (clear the box first if you typed anything). **A typed answer is sent to the task.**
     - Type `/teams-status` in the **chat box**, not in the pane's own input (there it closes the pane with no reply). The open pane takes the keys, so click the chat box first.
     - Words here are English. With a Korean setting the pane and replies are Korean; the footer button `l KR` switches to English.

     Steps:
     1. In the chat box type `/teams-status`. The pane opens and the chat answers `pane opened`. If it is not on HOME, press `a` until it is. HOME may take a few seconds to fill.
     2. On HOME click your task's row. Expect FLOOR.
     3. Click a Phase row 1–5 (`Plan`, `Build`, `Integrate`, `QA`, `Gate`). Expect that Phase's page.
     4. *Conditional:* click a row under `Handed over` or `Decisions`. Expect `Entry`. If this Phase shows only `–` there, press `a` and try another Phase; skip only if no Phase has such a row.
     5. If you are on `Entry`, press `a` (expect its Phase page), then `a` again (expect FLOOR). If you skipped step 4, one `a` (expect FLOOR).
     6. Click Phase row 6 `Report`. Expect the task's report page (path ends `6 Report`). `No report yet: <path>` is correct while there is none.
     7. Press `a` (expect FLOOR), then `a` (expect HOME).
     8. Click a STORY row. Expect the STORY page.
     9. Click the `Log …` row (expect `Log`), then press `a` (expect STORY).
     10. Click the `Report` row (before the gate passes it reads `Report: appears after the gate passes`). Expect the STORY's report (path ends `Report`), then press `a` (expect STORY).
         Before the gate passes, the page reading `Not available yet: appears after the gate passes` is correct.
     11. Press `a`. Expect HOME.
     12. *Conditional (Phase `Build` has a row under `Running`):* click your task's row, then Phase row `Build`, then a row under `Running`.
         Driver row: expect that STORY page; `a` goes to **HOME, not the Phase page**.
         Judge row, or a worker with no STORY of its own: expect the same Phase page; `a` gives FLOOR, `a` again gives HOME.
     13. *Conditional (a ⚑ or ⏸ row on HOME, or a `⏎ answer` row on a STORY page):* click it.
         A question opens `Answer the question`: type nothing, press Enter, expect the page you came from. A `⏎ answer` row, or a row you know is a question, must open this page.
         Any other kind of wait opens a STORY page or FLOOR: press `a`, expect HOME. **Do not type an answer: it is sent to the task.**
     14. From HOME (from a STORY page press `a` first) open a package STORY with an active worker under `Now`, and do the refresh watch below.
     15. Press `q`. The pane closes.
     16. In the chat box type `/teams-status`: the pane reopens on the page you left. Click the chat box and type `/teams-status` again: the pane closes and the chat answers
         `pane closed` (a Korean setting words it in Korean). Write down the exact reply: an earlier `pane opened` on closing was never explained.

     Retry rules:
     - `Loading...` for a moment on STORY or `Log` is normal.
     - If `a` (or `q`) does nothing after a click, click the input at the bottom of the pane once and press it again. Write it down. It is a failure only if that also does nothing.
     - If Enter on the empty answer box does nothing, click into the box once and press Enter again. If it still does nothing, that step fails: write it down and close with
       `/teams-status` in the chat box.
     - A conditional step is skipped and noted only when its row is absent; that is not a failure. If the row is there, the expected page and the way back must both hold,
       otherwise the check fails.
     - Esc is not a step. If you press it, write down what happened; it does not decide the pass.
     - If the chat shows the board text instead of `pane opened` but the pane is there, write it down; it does not decide the pass.
     - If the task finishes during the check, the pane falls back to HOME. That is "task ended", not a failure: repeat with another task.

     Refresh watch (on the STORY page; during it do not click, type or reopen anything in that session):
     - Write down the time and these three values. Only these count:
       (1) the step and activity on the worker's line under `Now` (for example `editing <file>`);
       (2) the `Last` line under it; (3) `n` in the `Log n · last … ago` row.
       Elapsed time, `last … ago`, a stalled worker's minutes and the spinner do not count. The `Now` section disappearing (the worker finished) does count.
     - Read the same values from outside, in a terminal or a second session at the repo root, once at the start and then about every 30 s:

           node teams/scripts/view.mjs --once --format story --task <full task id> --story <Pn>

       The full task id is the task's folder name under `~/.harness/tasks` (its first 8 characters follow `E-` in the key). Outside this repo, run the installed plugin's copy of the script.
       In the JSON: value 1 is the `workers` entry whose `id` is your STORY, fields `node` (step) and `doing_key` / `doing_vars` (activity); an `idle` entry, or none, means no `Now` section.
       Value 2 is the last entry of `log` (`time`, `what_key`, `numbers`, `note`). Value 3 is the number of entries in `log`.
     - The 90 s starts at the first outside reading in which one of the three values differs from your starting ones. A difference only in elapsed time or age does not start it.
     - One verdict per watch, set by whichever happens first:
       - **Pass:** a watched value changes in the pane with no input, before any outside reading showed a change, or within 90 s after the first one that did. Write roughly how long it took.
       - **Fail (pane did not refresh):** 90 s after that first outside reading the pane still shows the starting values. Final: a later update does not undo it (write down when it appeared).
         Then press `a`, click the same STORY again, and note whether the new value shows now.
       - **Inconclusive (task did not progress):** 10 minutes with no change in the pane and none outside. Not a pass; start a new watch.
         If the first outside change comes near the end of the 10 minutes, its 90 s still run to the end.
     - The 90 s and the 10 minutes are defaults nobody has confirmed.

     Pass = yes to all:
     1. Did the pane open from `/teams-status`?
     2. Did every applicable step open the page named, including each conditional step whose row was there?
     3. Did every way back reach the page named (`a`, or empty Enter on the answer page, with the retry rules)?
     4. Did the refresh watch end in **Pass**? (Inconclusive is not a pass.)
     5. Did the pane close both by `q` and by the command?

     Report as a dated line under this card: yes or no, plus the exact close reply, any skipped conditional step, and how long the refresh took.
     A close reply of `pane opened` while the pane was open is its own finding.
     On a failure or an inconclusive result also write: teams version, app version and OS, task or EPIC key and size, page and action, expected, seen, and the time.

     Not covered by this check: two EPICs running at once, a real EPIC watched through Build, the accuracy of the cost estimate (the 1.32 uplift), and the bare ⏎ the app draws after the pane's key input.

     ---- end of the desktop check; the card's history follows ----
   it again (5 cards 88–94, plan-integrate accepted) and stopped partial at shape:3 (see card 129). Now one
   size-S task per feature area, in order F1 → F5 → F3 → F4 → F2, each from its section of that PRD (kept
   at `tmp/card125/F<n>.md` until the card closes). F1 shipped `c8328deb` (E-7b9c49d9, gate 95; teams
   2116/2114, 2 skip; plugin test 453/453; Status line kept at `tmp/card125/status-F1.md` for the bump).
   F5 shipped `69c87a22` (E-efbb047d, gate 96; plugin test 465/465, teams 2114/0/2); live look on a pane
   surface after the bump. F3 shipped (E-dcacc53c, gate 93; teams 2170/2168, 2 skip; plugin test 465/465;
   $35.52 of $30); a real EPIC through Build is still to be watched in the pane. F4 shipped partial
   (E-a6936957, gate 88; teams 2184/2182, 2 skip; plugin test 546/546; $32.47 of $30): the Decisions thread
   draws actor `human` and engine-composed reasons (`size S · develop`, `resplit → areas:N`, `never
   dispatched`) in English; carried into F2, which replaces that page (`tmp/card125/F4-gaps.md`).
   F2 shipped `286bf598` (E-b2f3c230, gate 93; plugin test 565/565, teams 2220/0/2; $41.88 of $40), F4 gaps
   closed. Demo renders approved (user, 2026-11-10: "125 고"). Live look 2026-11-10 in tmux at 190 and 110 on
   E-f1f5fcf7 (size S): open by command and band, w/s/d/a/l, close by Esc, q and the command again all work;
   five defects found. E-bcc5a0fe (2026-11-11, size S, gate 90, $37 of $40) shipped `4aab562f`, unbumped:
   `⏎ submit` gone from the keys footer and truncation keeps `a back`/`q close`; FLOOR and Phase detail follow
   the running stage (size-S Plan: 1 working on Plan, driver listed); the crumb keeps its tail and the EPIC
   title shortens; HOME draws a size-S EPIC once; Esc while answering drops the draft and says so;
   `answer.mjs` on a task with no nodes says so; `foldPackageHistory` takes the highest attempt;
   `test-docs.mjs` asserts both halves of "left over"; STORY report Judge row draws `tests pass`. Checked by
   hand: plugin test 626/626, teams 2224/0/2 of 2226, validate 15/15, check-copies ok. Renders of every page
   at 190/110 en/ko in `tmp/card125/renders-fix/` (52) approved (user, 2026-11-11: "고").
   KR header, one waiting-on-you wording, EPIC report result/gate and FLOOR counts shipped `ea091543`
   (E-ef381b6b, gate 91; renders in `tmp/card125/renders-leftovers/` approved, user 2026-11-18: "3다 완료").
   Still to do: the close command answering `pane opened` (did not reproduce live in
   E-bcc5a0fe, two-copies cause ruled out under `--plugin-dir`; cause unknown, watch for it on the installed
   build); the host still draws a bare ⏎ after the keys Input outside answer mode (host behaviour, room kept
   for it); a look in the Claude app or Desktop; README/KOR shots with the batch bump.
   Seen 2026-11-23 on E-2c7e6a24 (size S, harness fallback route): FLOOR showed Phase 2/6 Build with
   Integrate/QA pending while the stage was test (user: "음.. 표기가 다른듯?", "표기가 다른것도 산출식도
   잘못된것도 문제야"). Shipped here, unbumped: S steps and subgoal k/n labels (en/ko) on FLOOR, and a
   per-message cost estimate. Correction history: the old estimate was +22% high on the recorded stream and
   froze at a mid-stream result for -17% at the end (not underpriced, as the report guessed); the new
   uplift 1.32 is unverified beyond that fixture (about ±8% spread on other S runs). Named leftovers: the
   Phase page and HOME rail still draw six phases for an S task; graph-route steps have no fixture; the
   demo renders (`tmp/card125/renders-S-floor/`) await the user's approval.
   - Why: user, 2026-11-04, after the 190/110 captures of card 105: "만약 된다면 view.mjs(web으로 보여주는 것)
     은 퇴역시켜도 될거 같아", "저 *-stats view만 더 퀄리티 높히면 될거 같고". Condition ("만약 된다면"): the
     pane handles several EPICs at once (`]`/`[` step EPIC, `j`/`k` STORY row, `g` open) — seen live with
     two running tasks first. The web server is also the stale-process source: teams 0.62.5 sessions kept
     respawning `view.mjs --serve-once-socket` at ~95% CPU (killed three times 2026-11-03, again 2026-11-04).
   - Acceptance: live look with two running EPICs at 190 and 110 shows stepping and row moves work (the
     condition; if it fails, fix the pane before retiring anything); then the browser server goes —
     `view.mjs` HTTP/socket serving, `/register`, `view_url` in tm_open/tm_run replies, the viewer spawn in
     `taskmanager.mjs`, and their mentions in teams skills, README/KOR, CHANGELOG — while `view.mjs --once`
     (the CLI text every non-mod client and the command's `{ text }` read, `compat-claude.md`) stays;
     no `view.mjs` server process starts from any teams path (a test and a `ps` check after a real task);
     the pane's quality pass is named in its own acceptance lines, approved on the demo render (`mod.md`
     UI rule 0).
   - The mod's state socket (user, same day): "--serve-once-socket -> 이건 그냥 써야하니 무조건 소켓 하나로만",
     "scripts/view.mjs 이게 너무 무겁고 자꾸 CPU 점유를 높혀", "엔진 에 통합하되". Seen 2026-11-04: every
     session with a surface starts its own `view.mjs --serve-once-socket` (0.63.0 at 6% CPU, a 0.62.5 one at
     66–95%), beside its own taskmanager/broker/wiki. Acceptance: exactly one state socket per machine
     (per tasks root), shared by every session's mod — a second session connects to it, never starts
     another; it is served by the engine (task-manager / daemon side), not by a separate `view.mjs` process,
     and computes a task's state only when that task's files changed (no full re-read per poll); it exits
     when no session is connected; a test with two clients on one socket, and `ps` showing one server
     with two sessions open; idle CPU of the server under 1% with one running task, measured.
     Shipped `b6d338ef` (E-0ad41780) except the CPU bar on the real root: one server per root, idle-out,
     detached from the starting session; measured 2026-11-04 18:30 on `~/.harness/tasks` (1108 entries):
     no clients 0.07%, one session's 3 s events + status poll ~4% (synthetic root 0.85%). The rest shipped
     `bb9b643f` (E-066abb46, gate 91): real-root poll 1.55% → 0.38%, server log, relative
     `HARNESS_TASKS_DIR` in the mod, default-on CPU guard. Socket part done.
   - The viewer link, now and unconditionally (user, 2026-11-04, on a `http://127.0.0.1:7431/E-478d5e95` in a
     reply: "이렇게 내보이는거 굳이 하지말자"): no tm_* reply carries a viewer URL — `view_url` leaves
     tm_open, tm_run and tm_status (`teams/mcp/taskmanager.mjs`), and the skills that tell Claude to show it
     (`teams/skills/{orchestrate,develop,plan,qa,document}/SKILL.md`) and `teams/docs/configuration*.md`
     stop doing so. Not gated on the pane condition above. Acceptance: `grep -rn 'view_url\|7431' teams`
     hits only `viewserver.mjs`/`view.mjs` (until they retire) and tests asserting its absence.
   - The pane's quality pass (user, 2026-11-04, on the panel doc): "HOME에 돌고 있는 EPIC, STORY 계층으로
     뿌리고 / STORY 선택 시 전체 FLOW, 진행도, subagent 참가 수, 참가 종류 / FLOOR 에 각 Phase에서 돌고 있는
     상세 / Decisions는 Phase 상세에 / Log, Report는 Story 선택시 / 에초에 계층이 잘못됐음 / 조작 키도 wasd,
     enter", then on the mocks "전체적으로 훨씬 나음", "좌우는 필요 없어", "진행합시다". Chosen: F1 of
     `_repo/docs/plans/mod/2026-11-04-teams-pane-panels.md` § 확정안 (mocks beside it in `images/`), no split
     view. Acceptance: the six tabs give way to a page stack — HOME (EPIC → STORY tree, ⚑ zone on top) →
     FLOOR (the EPIC's six phases) → phase detail (running workers, hand-offs, that phase's decisions);
     HOME → STORY detail (node flow, progress, subagents joined and live by kind, attempt × node table) →
     Log / Report; keys `w`/`s` move, `d`/⏎ open, `a` back, `n` next ⚑, `q`/Esc close, ⏎ on a ⚑ opens an
     answer mode where letters are text; mobile gets the same as Buttons; breadcrumb on the first line;
     the selection per level is kept on `a`; ended EPICs stay as folded rows; `⏸` with minutes since the
     last driver output on worker rows, from the engine's stall verdict (not a second rule in the view);
     the last rejection reason and score on STORY rows; a STORY report written by the engine (the pane
     reads it, never composes one); `pane.ts` key tests for every key; demo render of each page at 190 and
     110 approved before the card closes. Not in: split view, retry/cancel keys (the pane stays read-only).
     Mocks approved again (user, 2026-11-06: "panemock good , 영, 한으로 노출 조정할 수 있으면 좋겠고"):
     every page's text switches between English and Korean from the pane itself (one key, shown in the
     footer, kept across reopen in `$.state`; the default stays Claude Code's `language` setting,
     `teams/hooks/mod.tsx:494`); no string outside the one two-language table; a `pane.ts` test per page
     renders both languages with no label left in the other one.
   - The command's chat text (user, 2026-11-05, on `/teams-status` printing the whole status block —
     `teams: E-258fa3e5 …`, `RUNNING ▰▰▱▱…`, `▸ Build · …` and every row — into the chat beside the pane):
     "채팅에 … 같이 그리지 마라 mobile이 아니라면". Acceptance: on terminal, desktop and vscode the command
     opens/closes the pane and returns nothing to the chat (at most one line); on mobile it keeps the text;
     headless `{ text }` unchanged (`mod.md` rule 7); a `claude plugin test` case per surface.
   - Wrong state in the pane (seen 2026-11-05 10:31, E-258fa3e5): it read `STALLED`, phase `Plan`, `Progress
     0%` and only QA cards under "Up next" while P1–P3 had been dispatched at 10:10 and their three drivers
     were writing output; a later open showed `RUNNING`, Build, 17%. Cause unverified (stale read before
     `/reload-plugins`, or the stall verdict read from the planning cards). Acceptance: the pane's state
     and phase come from the engine's own status for the task, a test with dispatched packages and an old
     planning-card mtime shows Build and not STALLED.
   - Progress that moves (user, 2026-11-05, on `Progress 17%` staying for hours while P1–P3 passed:
     "왜 아직도 17%?", then "이것도 backlog"): `teams/scripts/lib/view-dashboard.mjs:50` counts only finished
     stages (1 of 6 = 17%), so Build reads 17% until all eight packages pass. Acceptance: progress counts
     work inside the running stage (accepted packages / packages for Build, QA cards for QA), shown as
     stage and package count (`Build 3/8`); a test with 3 of 8 packages accepted reads above 17%.
     Same for a size-S task (seen 2026-11-05 on E-1140cdb9: 17% while SG1 was implemented and under
     test): progress comes from the harness run's `now.json` and subgoals (`SG1 test · 1/2`), with a test.

237. **teams: a finished EPIC leaves `/teams-status`, so its report cannot be opened in the pane**
   - Why: 2026-12-24, building card 125's mouse pane (E-ce378039/P1); found by reading, not reproduced: the listing keeps only READY / IN_PROGRESS / IN_REVIEW tasks (`teams/scripts/lib/view-floor-fs.mjs:21`, `:260`), so a DONE or SETTLED EPIC drops out and `reconcileEpic` sends its open pages to HOME (`teams/hooks/pane.ts:187-191`), for keys as well as the mouse.
   - Acceptance: after a task's report node is done, `/teams-status` opens that EPIC's report page by click and by keys; a test seeds a finished task and reaches its report text.




### database plugin

210. **database MCP `query` errors: the real top error class measured and cut** (was 204 until 2026-12-14; another card had the number)
   - Why: PostHog `diag_*` 2026-11-10..12-09 (user, 2026-12-10: "posthog에서 문제점 수집해서 다음 백로그로"): database `query` mcp_error 59 times on 9 days (0.9.2 → 0.10.0, still on 12-09), `profile` 2, `login` 1. Shipped: the error class in trophy's diag_mcp_error (E-41fb1982, `86f6ff94`) and a next-step line for connection, auth, timeout and SQL errors (E-4b833bd6, `d7fbc14b`, live on mysql/mariadb/postgres/oracle). Which class is really on top is still unmeasured: it shows in PostHog only once trophy is bumped and used. Trophy's code lists also miss what the server handles: MariaDB 1969, Oracle DPY-4024, NJS-503, NJS-511, ORA-12541, ORA-00936 count as `other`.
   - Done 2026-12-23 (E-bdb397f3, trophy 0.14.1): the five Oracle codes classed, tests red on old lists; MariaDB 1969 was already `timeout` (card was wrong). PostHog 2026-12-23: latest `query` mcp_error (12-21, database 0.11.0) carries no class yet — installs not on the new trophy.
   - Acceptance: after the trophy bump `diag-report.mjs` shows the class split, and the top `query` class drops or has its own card.

### aws plugin

208. **aws MCP: expired-session message checked against the real AWS CLI and macOS Keychain**
   - Why: E-4b833bd6 (2026-12-10) shipped next steps for credential, permission, sign-in and expired-token errors, tested only with a fake `aws` on Linux. The real CLI's expired-token text is assumed; Keychain cases (expired MFA, stored keys) ran on stubs. `aws login failed` also repeats the CLI's last stderr line unscrubbed.
   - Acceptance: the real expired-session stderr recorded (no ids) and matched by a test; one macOS run of the Keychain cases; that stderr line scrubbed, with a test.

### write plugin


### knowledge plugin

Principle (user, 2026-11-19): "우리 지식 저장소를 upgrade 할거고 이걸 noah, genna에서
개인화 그래프 용도로도 사용할거야 범용도 있고" — knowledge is the shared engine: per-instance root,
ontology and link policy are config, nothing in the engine names one instance. Ollama stays optional
(lesson les-knowledge-no-external-runtime-deps); a real run uses a copy in `tmp/`, never a live vault.
Design: `_repo/docs/plans/2026-11-19-knowledge-*` (PRDs F1–F4, shipped in knowledge 1.22.0).

### portfolio plugin


### Skeleton and length (one card per skill, next edit)

120. **Every skill optimized: length, trigger accuracy, script speed, code quality — one plugin per Sprint**
    - 2026-11-30 teams (a) done (E-24099f2b, gate 90): 15 teams SKILL.md 1646 → 1338 lines, 7 still over 84 with reasons (orchestrate 175: gate sentences and byte-frozen loop.md); plugin description 528 → 360 chars; routing probe EN+KR no drop beyond noise; suite 2895/0. Left: re-cut orchestrate/develop/document/plan once kept.mjs credits shared references; the 3 teams-mounted skills outside teams/; Sprints (b)-(d).
    - 2026-11-30 teams (b) already shipped (85175bbc, taskmanager.mjs a 71-line facade over 14 modules); (c) skipped — graph is stable, no change; (d) done (E-3939025a, gate 90): stream read memo, pid liveness memo, one task.json read less on tm_next — warm tm_status{L} 103 → 9 ms, daemon tick 19 → 4 ms; left: view --once driver-stream parsing at scale (C6) not reduced.
    - Why: user, 2026-11-02: "전체적으로 최적화가 필요해보임 모든 스킬", asked what by: "셋 다 + 코드
      퀄리티". This lifts `skill.md`'s "no mass rewrite" for this card. Measured the same day: 115
      skills, 11 frozen (teams-mounted), average 120 lines (target 70% ≈ 84), 2 over 200; descriptions
      loaded each session 25,777 chars (avg 224); plugin descriptions: harness 2,897 chars, write 1,038.
    - Usage survey, same day (Skill calls and `/<plugin>:<skill>` commands in 4,832 local transcripts):
      27 skills used in 3+ sessions, 19 in 1–2, 69 never. Retiring the unused was proposed and
      rejected (user: "은퇴는 반려"): every skill stays; the survey only orders the work (used skills
      first inside a plugin). `harness`/`graph` are out (stable, `repo.md`).
    - Acceptance, per plugin (frozen skills stay out; behaviour kept):
      1. length: each SKILL.md at or under ~84 lines or the reason it is not; background prose and
         repeats moved to `references/` or cut; check-skeleton clean;
      2. trigger: description and plugin description trimmed, each changed description run through a
         routing probe (should-fire and should-not-fire prompts, EN + KR) with before/after counts;
      3. speed: each skill's scripts timed on their tests and a typical call; anything over 1 s
         profiled and fixed or noted;
      4. code quality: scripts reviewed (`develop:clean-code` gate) for dead code, duplication across
         plugins, missing tests for parsing/decisions; fixes with tests;
      5. the plugin's checks from `maintaining.md` with counts, one real run of one changed skill, one
         batch bump per plugin.
    - Order: teams first (user, same day: "teams가 주 대상인데") — its 15 skills (1,647 lines,
      frozen ones included: the user decides for teams) and the teams-mounted skills
      (`agents:agent-task-decomposer`, `cognition:critical-thinking-workflow`, `develop:testing-workflow`),
      and its code: `teams/mcp` 22,232 lines (`taskmanager.mjs` 9,028, `broker.mjs` 2,479, `graph.mjs`
      2,120), `teams/scripts` 43,035 lines over 96 files. Then largest first by lines — develop (36),
      write, portfolio, cognition, think, knowledge, skill, harness, agents, graph, the rest.
    - teams split into Sprints: (a) skills + descriptions, (b) `taskmanager.mjs` split by concern with
      no behaviour change (the test suite is the oracle), (c) broker/graph duplication with
      `graph/mcp`, (d) script speed on the hot paths (`tm_*` calls, `view.mjs`, daemon tick).

## Frozen (do not pull)

- `harness` and `graph` plugins are stable: no more changes (user, 2026-11-02: "harness, graph 는
  stable로 더이상 수정 금지"). Card 48 (graph + harness into teams) stops here: Tasks 2–4 (graph
  critique rounds, goal gate, Codex fallback; E-c5c109e3) and Task 6's first half (0ae40e03) shipped,
  Tasks 5–9 and the 162-run matrix are not run. teams keeps its own engine copies; the long-term
  direction stays teams (user, 2026-10-17).

- `teams:orchestrate` (204 lines) and teams skills missing sections (`plan`, `qa`, `document`,
  `develop`) — frozen until teams decides.
- `cognition:critical-thinking-workflow` — teams mounts it.
- `agents:agent-task-decomposer` (210 lines, missing Process / Output Template / Related Skills) —
  teams mounts it; former card 20.

## Sprints

| EPIC | Date | Cards | Result |
|---|---|---|---|
| E-ce378039 | 2026-12-26 | 125 (one view) | shipped `01b89288`, merged by hand; P1 (3rd attempt) / P2 / P3 accepted 95/96/95, integrate verified, gate:goal 92; report stage failed `spawn E2BIG` (card 237); $82.87 of $80; teams 3016/3014/0 fail/2 skip, plugin test 1790/1790, validate 18/18, check-copies ok; resumed from E-dc0e8ac7 (2026-12-24, partial, $44.35, PRDs only) |
| E-bc401db6 | 2026-12-24 | 223 (장 seat) | partial, $42.92 of $40: PRD + findings + P1-P7 split only, in `01910089` on its PLAN-F1 branch; no package ran (card 228) |
| E-26c3a08a | 2026-12-22 | 178 follow-up | partial: fixtures + stateserver `get()` timeout shipped in `ec712a97`; normal TMPDIR 3 runs, each 3016/3014/0 fail/2 skip, walls 119/122/140 s at load1 5.2/4.8/15.4 (run 3 not idle); TMPDIR inside the repo is NOT green: 3017 tests, 3013 pass, 1 fail, 3 skip (the extra skip is the expected `base_commit` self-skip): `test-task-hold.mjs` `after()` hits ENOTEMPTY with TMPDIR inside git (6/6 once the stale worktree registration is removed), and in-repo runs create branches/worktrees in the real repo; open: set `GIT_CEILING_DIRECTORIES` in that file (left out, the request limited the files); `test-view-once-perf` ratio bar 0.85 is load-sensitive (failed once in-repo at 0.909, cause unverified) |
| E-4b833bd6 | 2026-12-10 | 204, 205, 206 | partial: P1-P3 accepted 92-93, goal gate 90, QA never ran (budget, $41.14 of $40); merged `d7fbc14b`; 205 (aws) and 206 (teams) closed, 204 (database) narrowed and now 210, 208 new; aws 318/314/0, database 123/99/0 plus live docker, teams 3006/3002/2 fail (card 209, also before the merge); validate 18/18, check-copies ok |
| E-4634f517 | 2026-12-10 | 207 | partial: P1, P2, D1-D5 accepted, integrate failed on D1/D5 editing one sample line, no goal gate ($42.64 of $40); merged by hand `1f4daaee` with D1's wording; test-trip 56/0, `privacy lifestyle/` clean; Seoul rerun 2026-12-14 passed both checks first time; 207 closed, 211 new |
| E-41fb1982 | 2026-12-10 | 202, 204, 205, 206 | partial: P1, P2 accepted, goal gate 40, P3-P5 cut by budget ($42.05 of $40); merged `86f6ff94`; 202 closed; trophy 328/0 |
| E-131cef79 | 2026-11-19 | 156, 129 D2 | cancelled; 156 shipped `25abee20` (P1 accepted 93; repo-rules split() reads a backslash outside quotes as an escape; test-repo-rules 285 ok / 0 FAIL, red 281 / 4 before); D2 not done: P2 killed twice by the stall check while running the suite, $32; validate 17/17, check-copies ok |
| E-df46dbb4 | 2026-11-19 | 166, 164 (plan + proof) | cancelled after PLAN + 4 failed/stuck packages on budget ($41.15 of $40; P1-P3 `reduce unreachable`/adapter exit, P4 asked for host files its sandbox could not read); uncommitted P1/P2/P4 work pinned to `rescue/df46dbb4-*`, finished by hand in a worktree: incremental graph build, one Korean particle list (`결제 승인서` red first), OpenAI-compatible embeddings with e5 prompts and 460-char windows, lexical fallback when the query cannot be embedded, compose index no longer needs `KNOWLEDGE_LLM_URL` (1.22.0 regression); knowledge tests 111 → 125; real runs: noah copy recall@10 0.792 via TEI vs noah-server 0.762/0.683, medium vs small graph (card 167), incremental rerun 232 s vs 5170 s, uid 1001 refused / `--user` indexed, Codex refused / `approval_mode="approve"` wrote; card 166 closed, 164 left with gaps + cut-over |
| E-f20f1c65 | 2026-11-18 | 129 item 4 | shipped `6d2bd41e`; size L on installed 0.64.0; gate 90; partial: D2 (suite hermeticity) skipped on budget grace, $63.58 of $60; P1 attempt 1 blocked (adapter exit 1), auto-resume after the usage limit worked; teams 2499 / 2498 / 0 fail / 1 skip in a clean env, validate 17/17, check-copies ok |
| E-e4d3b316 | 2026-11-18 | 147, 150 | shipped `d24576d0` in trophy 0.10.0; Failures rows name the run and failed gate and fold repeats; Achievements pane opens only when asked and fits a narrow column; renders in `tmp/card147-150/` approved (user, 2026-11-18: "3다 완료") |
| E-0596d1ed, E-f7d8137e, E-63616592 | 2026-11-18 | 127 | shipped `7d6b8bea`; first run gate 87 (Korean particle stripping garbled names), repair with whole-token removals gate 92, merge with 125 leftovers gate 90; teams 2479 / 2478 / 0 fail / 1 skip, plugin test 944/944; demo approval waived by the user (2026-11-16) |
| E-25fcd1cc, E-5962bcf9, E-8924b6d7, E-ef381b6b | 2026-11-18 | 129 items 1-3 5-7, 125 leftovers | shipped `6938ea15`, `ea091543`; size S on main; E-5962bcf9 sat 14 h in waiting_cap after the reset (0.63.0 has no auto-resume; fixed in `6938ea15`), resumed by hand |
| E-bf0570ac | 2026-11-17 | 129 | partial: P1 `76c8b671` taken from integration-2; budget $83.82 of $80 spent in planning (PLAN-F2 ×3, second round per PLAN card, two plan-integrates, two shapes), P2-P9 never dispatched; per-stage cost vs E-258fa3e5 not produced; teams 2346 / 2344 pass / 0 fail |
| E-3b9b2694, E-4b431dba, E-fadb773c | 2026-11-17 | 135, 152, 130 D1 | shipped `e05315ff`, `bd10f855`, `0160b5bf`; size S in parallel on main; 135: GNU-only `touch -d` hung the stub on macOS; gates 95, 93; teams 2304 / 2302 / 0 fail, bench 80/80 |
| E-71b43a9a, E-1ece45cc | 2026-11-16 | 145, 146 | shipped `7d31c3c7`; two size-S runs in parallel on the main checkout, one commit; goal gates 92, 93; tm_open takes request beside requests (equal or one-line title), real mismatch refused naming what to drop; tm_clean `wait: true`, refusal says how; orchestrate/sprint wait before cleaning; teams 2300 / 2297 pass / 1 fail (W2 hygiene, card 152), plugin test 626/626, validate 16/16, check-copies ok; small gaps: stale test name, "tm_open got" from tm_run, branch survival not asserted on cancel |
| E-c22f9c92 | 2026-11-16 | 134 | shipped `1b351f52`; size S, parallel with 145/146; goal gate 84 → 95 after repair (cd stays logical, canonicalized at comparison); test-repo-rules 275 ok / 0 FAIL, red on base 2 FAIL; validate 16/16, check-copies ok |
| E-e9e7a45b | 2026-11-13 | 130 | shipped `a37c7f33` (integration head `fa8ac240` hand-merged, then rebased onto origin as 12 commits; daemon did not resume, card 129 item 7); size L, $56.07; P1-P4 accepted (90/85/87/92), QA-F2 80, QA-F3 88, QA-F1 not finished (disk full); model per stage, lean argv on all five spawn paths, one driver per node, node_start/node_end via record(), region prompts, size-S budget kill, pane spend from taskFigure, `budget_usd` 40; on the merged tree teams test-*.mjs 2292 tests / 2290 pass / 0 fail, plugin test 626/626, card 130 tests 59/59, validate 16/16, check-copies ok |
| E-f1f5fcf7 | 2026-11-10 | 131 | shipped `5a9644c8`; size S; goal gate 90; entry checks of `repo-rules.mjs` and bench `harvest.mjs` compare real paths (reap.mjs form); test-repo-rules 188 ok / 75 FAIL → 271 ok / 0 FAIL, 8 new symlink/space entry cases; 0 FAIL needed the test's fixture root resolved to its real path (lead's decision, no person reachable), the write-through-symlink defect it hid is card 134; validate 15/15, check-copies ok, test-harvest 3/3 |
| E-066abb46 | 2026-11-05 | 125 (socket rest), 128 (tm_wait, comments) | shipped `bb9b643f`; size S on Sonnet; goal gate 91; state server skips unchanged tasks (fixture 2.10% → 0.90%, real root 1.55% → 0.38%), server log, mod resolves relative tasks dir, CPU guard default-on passed 3 suites of 2154 (only fail W2 hygiene from a stray `.teams_wiki/`); `tm_wait` awaited + abortable, `team_status`/`wiki_list` answer behind it (red on baseline); plugin test 453/453, view/server tests 386/387 (1 skip); spend $48 of $25 budget (card 130); thin CPU margin, 60 s safety-net rebuild |
| E-d26f7a29 | 2026-11-05 | 128 step 2 | shipped `9db4e615`; one MCP server `teams/mcp/server.mjs`, 33 tools; gate 91 |
| E-0ad41780 | 2026-11-04 | 125 (socket part) | shipped `b6d338ef`; size S; goal gate 90; `teams/mcp/stateserver.mjs` one socket per tasks root, mod dials it (proto=1, 409 → `--once`), `view.mjs --serve-once-socket` removed, `--once` unchanged (view tests 334/334); s1 and s3 each needed a second attempt (flaky CPU test → opt-in `TEAMS_STATE_PERF=1`; server died with its tmux session → detached, SIGHUP ignored); teams 1827/1829 (2 skip), plugin test 448/448 (re-run by hand); real-root CPU ~4% per polling session, not <1% — left on card 125; critique ended at its 2-round cap with 3 majors open; driver paused 1 h on the 5-hour limit; Codex unreachable |
| E-6ff25a30 | 2026-11-04 | 121, 112 | shipped `ea50578a`; size S; goal gate 82 fail → one repair (edit-claim overlap only) → 91; `test-taskmanager.mjs` file-level temp tasks root (temp-HOME suite leaves 0 entries; a real-HOME run went 1105 → 1108 with other tasks live, not attributed); `areas-critique` blocks an edit-ownership overlap naming one owner; teams 1813/1814 (1 skip, 0 fail, re-run by hand), plugin test 445/445 (task's count); last critique round's fixes not re-critiqued; Codex unreachable, Claude did all nodes |
| — | 2026-11-04 | 101, 81 closed on evidence | 101: E-bf0527b7 (teams 0.62.7) ran `dispatch:P1:2` and `dispatch:P2:2` together from 05:45 (spawned 1 s apart) and P3:2 with P2:3 from 07:19, no `auto_parallel_decreased`; 81: E-a9953265 (size S, teams 0.63.0) `scope_verdict` `own_record: true`, Codex `apply_patch` limit stays named in teams README/KOR |
| E-a9953265 | 2026-11-04 | 122 (75 closed without code) | shipped `4e9fbbcc`; size S; goal gate 93; test-diagram 118/118 in 34 s (was 148 s on the card, 210–323 s under load); one Chrome shared over CDP only in the suite, the CLI path unchanged |
| E-bf0527b7 | 2026-11-03 | 113, 49 rest, 94 rest, 84 rest | shipped `58af948f..e7f52a79` by hand (cancelled in Build, ~$80): P1 (113) accepted 92 — one viewer per tasks root reused by live pid, finished tasks cached by mtime/size, 5 min idle exit; P2 (49) live forwarded STORY ask in the ledger and the band shot, stalled twice in a tmux wait (taken from attempt 3); P3 (94) 85 at retry 4, its one gap (P1's golden test scrubbed instead of recut) fixed by hand; P4 (84 design doc) never ran. teams 1792/1793 (1 skip), plugin test 445/445; 3 usage-limit parks. E-96699aa4 cancelled in PLAN to pin the viewer design |
| E-16e58ff6 | 2026-11-03 | 114 | shipped `4195a423` by hand (task blocked): P1 accepted; P2 rejected 3× only for touching P1's test-diagram.mjs (pixel window 420x40→420x100); merged tree test-diagram 118/118, check-copies ok, validate 15/15; 2 usage-limit parks; test-diagram 148 s (card 122) |
| E-c4d76843 | 2026-11-02 | 119 | shipped `fcf2a59f`; size S; goal gate 94; cache/memo tests 2/2 (falsified), `events` with an old `--since` 2.9 s → 0.18 s byte-identical; repo-rules refuses inline-script repo writes (263 ok); teams 1778/1779 (1 skip); a perl `>>` false positive fixed after the gate; `--cwd` now includes a task whose collect fails but task.json reads (untested) |
| E-3a668d18 | 2026-11-02 | 118 | shipped in teams 0.62.7; size S; goal gate 91; `retryReport` reruns only a failed report (avoid_executors, different_vendor), size-S driver not respawned on an unchanged blocked run (`harness_run_stuck`), tm_retry retries it; red-first tests; teams 1776/1777 (1 skip); no live end-to-end run of a failing report yet |
| E-db189f56 | 2026-11-02 | 117 | shipped `ea4445fa` in teams 0.62.6; size S; goal gate 85 (partial: thin CPU margin, caches untested → card 119); incremental ledger store, per-tick shared bases, `view-once-<version>.sock`; 3 sessions 60 s: 4 s CPU over 62 s (~6.5%, was ~45%), 114 asks, 0 non-200; teams 1767/1768 (1 skip), mod 442/442 |
| E-1476d4db | 2026-11-02 | 102 (settle) | shipped `7270477e`; size S; run blocked at its report node (card 118), CLI check run by hand; manage 48/48 |
| E-bd74d6ca, E-6a0d66eb | 2026-11-02 | 116 | shipped `86bd2fe8`, `30a8222d` in teams 0.62.5; size S; goal gates 88 (partial: `teams` format compared with its render time masked) and 95; one shared server on `~/.harness/view-once.sock`; `events` 2.4 s → 0.17 s (stats ledgers first); live, 3 sessions: one server in 60/60 samples, no `--once` spawns, server ~45% of a core (was ~80% for one session before the events fix); teams 1756/1757 (1 skip), mod 441/441; sharing across sessions left for card 117 |
| E-0b44dd5c | 2026-11-02 | 115 | shipped `4fc2480b` as hotfix teams 0.62.4; size S; goal gate 93; mod tests 439/439, teams 1745/1746 (1 skip); live: plain home folder 0/60 samples with `view.mjs`, this repo 59/60; a stray `/tmp/.teams_output` (2026-09-23) makes every folder under `/tmp` count as teams |
| E-eb930c1a | 2026-11-01 | 100 (theme) | blocked at integrate (D2/P1 conflict in test-diagram.mjs); merged by hand `89e8c161`, test-diagram 112/112; P2's renders partial (print theme roles by shade only); approval of the theme PNGs left |
| E-6e771dea | 2026-11-01 | 81 rest | shipped `d24fff8d`; size S; goal gate 94; chained own-write test 9/9, limits in README/KOR/CHANGELOG; live `own_record:true` left (needs a session on the bumped teams) |
| E-7d6199b9 | 2026-11-01 | 107 | shipped `b5fa4852`; size S; goal gate 92; bare `tm_retry` resumes an exhausted dead daemon on its run dir; parent-kill survival test; test-taskmanager 373/373, teams 1736/1737 (1 skip); cause of the session-exit kill still unverified |
| E-e6f71ab7 | 2026-11-01 | 110 | shipped `2c01a0cb`; size S; goal gate 90; gate 29/29 with env cleared and inherited (the 15/6 split was inherited `HARNESS_NODE=1`); real hook run: other session DENY, opener ALLOW; a task with no opener id still unlocks (legacy) |
| E-51309bd7 | 2026-11-01 | 111 | shipped `51175e60`; size S; goal gate 93; shapecheck 22/22, teams 1726/1727 (1 skip) |
| E-15aeadfe | 2026-11-01 | 110, 107, 81 rest | partial, $22.98, planning only: plan-integrate refused F2/F3 both owning the teams docs; PRD reused by the three size-S runs above |
| E-da411582, E-7626467d, E-b0b206cc | 2026-11-01 | 100, 49 | stopped in planning: 100 on the card-111 AC clash (reopened as E-eb930c1a with unique AC numbering); 49 sized too small, then the AC check again (rerun after the bump) |
| E-54884e0c | 2026-10-31 | 100, 102 rest, 49 rest | blocked (goal gate 82/90); 100's colour work taken by hand (test-diagram 92/92), 102's `settle` and 49's runbook not taken |
| E-8c671fd9 | 2026-10-31 | 110, 107, 81 rest | partial: planning only, critique failed shape 3; findings on the cards |
| E-d50a6887 | 2026-10-31 | 108 | tests only, no version bump: poll non-overlap test (`mod.test.ts`: no second `--once` while the first runs) and a load-independent perf test (`test-view-once-perf.mjs`: second call reads only the open task, 300 ms bar opt-in via `VIEW_ONCE_PERF=1`) |
| E-2694667a | 2026-10-30 | 108 | partial: teams 0.62.1, `--once` filters before collecting and indexes finished tasks (`.view-index.json`), rebased onto 0.62.0's repo-wide matcher; real status call 7.96 s → 0.40 s; 300 ms fixture test is best-of-10 (single calls flaked 306–399 ms under suite load); poll overlap guard left (108) |
| E-a7996a31 | 2026-10-30 | 87 rest | shipped `fb090792`; size S; goal gate 91; limit named in the PRD gate prompt (a Jaccard ≥ 0.63 rule passed both tests but missed the one real paraphrase, J=0.38, so declined); teams 1681/1682 |
| E-233f8dca | 2026-10-30 | 81 rest | shipped `3cc7db00`; size S; goal gate 90; own-write hook + fallback-route verdict gates; teams 1679/1680, plugin test 411/411 |
| E-0a2ab67f | 2026-10-31 | 101 first tick | shipped (merge of `583c46e3`); size S; goal gate 95; test-taskmanager 371/371 in run; real width-2 Sprint left |
| E-7e44f783 | 2026-10-31 | 109 | shipped `8aa01310`; size S; goal gate 93 (r1 82); cause verified by test, not ledger (E-ea14c9c4 cleaned): `settleQaRound` deduped by title and repro only; teams 1717/1719 (1 load wall-clock fail, card 108) |
| E-d19daa16 | 2026-10-31 | 105 ⑂ mark | shipped `5cf0bbda`; size S; goal gate 95; plugin test 431/431; captures awaiting approval |
| E-7970d4b5 | 2026-10-31 | 108 | merged `a7a64564` locally, then reverted: another session shipped card 108 first as teams 0.62.1 (E-2694667a), kept that one; size S; 32.3 s → 0.38 s, but its wall-clock tests went red under load |
| E-f53a8434 | 2026-10-30 | 105, 106 | shipped `32db1917`; size S; goal gate 92; teams 1658/1660, plugin test 423/423; UI look left on card 105 |
| E-ce2bcff4 | 2026-10-30 | 101 | merged `95bfa881` locally, then reverted `fc5c7d95`: another session shipped card 101 first as teams 0.61.5 (E-ea14c9c4), kept that one; size S, goal gate 92 |
| E-db7e3226 | 2026-10-30 | 94 defects | shipped `d64b8956`; size S (resumed from E-4f12f406); goal gate 91; plugin test 411/411; captures awaiting approval |
| E-ea14c9c4 | 2026-10-30 | 101 | partial: teams 0.61.5 `f343148d` taken by hand (P1, D1–D5, D13, P2; teams 1660/1660); integrate:3 blocked on duplicate QA defects (card 109); first tick and a real width-2 run left (101); $61.49 |
| E-eb3d399f | 2026-10-29 | 100 | partial: P2 + D1 shipped and P1 taken by hand from its worktree (`47dcc4d8`); P1 'blocked: tool denied' ×3 on the 0.60.1 engine, P3/P4 unreachable; $48.72 |
| E-124098e5 | 2026-10-15 | 10–13 | shipped `0b842b46`; size S (one harness pass); goal gate 91; $17.74 |
| E-c313c8f1 | 2026-10-15 | 2 | shipped (rules say `origin`); size S; $3.89 |
| E-e9a37754 | 2026-10-16 | 1 | shipped `9b45c9d5`; size S; $6.81 |
| E-2136f280 | 2026-10-16 | 6 | shipped `7a0b0525`; size S; $5.04 |
| E-e4aa64a3 | 2026-10-16 | 33, 25, 26, 28, 7, 8, 9, 30, 32, 16, 18, 19, 23 | partial (7/8 accepted, nothing merged; card 39); $78.32 |
| E-59a16f4f | 2026-10-16 | 40 H, 42 G | partial (engine fields only); $27.38 |
| E-746e822f | 2026-10-17 | merge of the two above | shipped `e1bb0667`; size S; $9.65; all suites at or above baseline |
| E-45422629 | 2026-10-17 | 21, 22 | blocked at QA; the two skills taken from its integration tree by the session (196 / 158 lines; QA test/ junk left out); $27.57 |
| E-4607a6a6 | 2026-10-17 | 39, 45, 44, 40–43 | nothing built: plan-integrate rejected the F5/F6 (graph/teams pane) seam 3 times; $60.57 |
| E-95de6173 | 2026-10-17 | 39, 45, 44, 40–43 | stopped in plan (machine overload, worktrees deleted); 6/7 PLAN sections kept on `rescue/95de6173-plan-*`; $37 |
| E-6b073e8a | 2026-10-17 | 24 (develop, portfolio, think, harness) | stopped at QA; integration kept on `rescue/6b073e8a-skeleton`; $19 |
| E-69f230a3 | 2026-10-17 | 24 (knowledge) | stopped at goal gate; integration kept on `rescue/69f230a3-knowledge`; $17 |
| E-2146f402 | 2026-10-17 | 46 | stopped before build (PLAN only); $11 |
| E-041cf197 | 2026-10-17 | 50 | stopped in build; PLAN on `rescue/95de6173-plan-F1` (041cf197's PLAN-F1); $10 |
| E-c2808479 | 2026-10-17 | 14 | shipped `ec07498b`; size S; $6.21 |
| E-32e8068c | 2026-10-18 | 51 (teams), 45 | shipped by hand `10015def` (P1's gate could not re-run tests: card 39); teams suite 1265, 0 fail; $41 |
| E-6ab58cc6 | 2026-10-18 | 40, 43 | running |
| E-5ad30c36 → E-f169fb8c | 2026-10-18 → 21 | 54 step 1 | P1+P2 accepted; P3 (real run) failed 3× because the run's evidence was deleted before gates could read it; merged by hand `666b7283`, run by hand; $43.7 |
| E-c80fa0ea, E-1515b84f, E-0e4ef843 → E-1fdeb52d | 2026-10-25 → 26 | 47 | shipped `49d9d3a4`, `2497e9aa`, `dd479d63`; size S ×4 (E-0e4ef843 stopped at implement, finished by E-1fdeb52d); teams 1482/1482; four routing probes match |
| E-2bb23da3 | 2026-10-25 | 71, 72, 73 | shipped `914225ba`; size S; gaps → cards 77, 78 |
| E-23b35fe3, E-0baf8e75 | 2026-10-26 | 74 (tests) | shipped `92b464d8`, `6cbfbc5d`; size S ×2; part A blocked only on the shared-checkout scope check (card 81) |
| E-d9a9ede4 | 2026-10-26 | 78, 79, 80 | shipped `a79c2209`; size S; repo-rules 80 ok, teams mod 361; q closes the empty pane, seen live |
| E-53a84277 | 2026-10-26 | 81 (part), 77 | shipped `b446157a`; size S; teams 1492/1492 (5× taskmanager 315/315); flaky test named: judge-stream cleanup `ENOTEMPTY` (cause inferred) |
| E-82cdb580 | 2026-10-26 | 48 Task 5 | shipped `a0fa82be`; size S; AXES.md sha256 9580dbfd…; 27 problems, bench 52/52 |
| E-d93aa063 | 2026-10-26 | 76 (part) | shipped `f7ce6de4`; size S; teams 1513/1513 |
| E-3f6657e7 | 2026-10-26 | 75 (part) | shipped `18b0d420`; size S; large-context live check left on card 75 |
| E-27be4005 | 2026-10-26 | 48 Task 6 (first half) | shipped `0ae40e03`; size S; dry run gh-defect-2 ~$0.36 per arm; batch bump `c2225c52` |
| E-57170ac9 | 2026-10-27 | 83, 82 (76 closed: shape passed on attempt 2) | P2 shipped `3e84d81a` (bench 80/80); P1 judged accept 3× but settled blocked on a denied extra command (card 85), taken by hand `5c876e67` (teams 1530/1530); cancelled at QA-F1's 11 defects |
| E-7d212456 | 2026-10-27 | 85 | shipped `2abe90b2`; size L, every stage first try; teams 1541/1541; QA's top-level `test/` scratch left out (card 86) |
| E-398db286 | 2026-10-27 | 86, 81 | shipped `db529b9e` by hand (cancelled in Build): P1 (86) accepted on attempt 2; P2 (81, part) judged accept 90 but settled blocked by the installed 0.60.1 engine (card 85 fix not installed yet); teams 1561/1561; ~$19 |
| E-fa84630b | 2026-10-27 | 84 (two defects) | nothing shipped: both PRD cards accepted, critique:3 rejected P1 for carrying the planning card's document criteria the PRD folded into its stories (card 87); $5.97 |
| E-77926c5f | 2026-10-27 | 87, 89 | nothing shipped: both PRD cards accepted; shape failed 3× (P1 and P3 both touch `teams/mcp/taskmanager.mjs`; one owner per path by design). Cards touching the same engine file go in separate Sprints |
| E-22c3af14 | 2026-10-27 | 91 | nothing shipped: pinned L, PRD with one story; shape refused 1 package (fits S) and 2 packages (one claims every story) (card 92); reopened unpinned |
| E-b1aee623 | 2026-10-28 | 91 | shipped `2e72969f`; size S (unpinned); goal gate 95; accept scores only the package's own acceptance (`scopeGaps`, `out_of_scope[]`); teams 1565/1565; ~$3.5 |
| E-861e1089 | 2026-10-28 | 87 (part) | shipped `0d0ec3f7`; size S; document criteria filtered from the PRD stories by exact text; teams 1567/1567; ~$3 |
| E-db523454 | 2026-10-28 | 92 | shipped `4cb97d0d`; size S; goal gate 96; "claims every user story" needs 2+ stories; teams 1568/1568; ~$2 |
| E-8b9c417d | 2026-10-28 | 84 (two defects) | shipped `1babb2bd`; P1 accepted; P2 met its own acceptance but rejected 3× for P3's live look (card 91), taken from its branch; live look done in session; integration branch held QA scratch under `test/` (0.60.1 engine, card 86 fix not installed) — not merged; teams 1570/1570, plugin test 375/375; $27.5 |
| E-0ad09a55 | 2026-10-28 | 88 (part) | shipped `84358723`; size S; goal gate 90; repro gate for QA defects and audit unmet (rerun in the integration tree, a passing one dropped); teams 1577/1577; $3.72 |
| E-11f56074 | 2026-10-29 | 81 rest, 99 (87 check) | partial, size L, ~$24: both packages' gates "blocked: tool denied" (installed engine lacks 8a682c0f); work taken from the worktrees by hand. 99: hook refuses writes only in this repo's common dir, repo-rules 231/231, live: scratch repo pass, repo deny. 81: engine scope verdict recorded on finish. teams 1633/1633. PRD had no document criteria (87) |
| E-f2173f01 | 2026-10-29 | 94 rest | size S; one status word per STORYs row, title shrinks last (≥24 at 86 cols); live look 84-col pane, shot sent; plugin test 399/399, teams 1631/1631; awaiting the user's approval |
| E-fa72c6e8 D11 | 2026-10-28 | 97 rest | taken from the cancelled Sprint's D11 branch (`rescue/fa72c6e8-D11`): a command the project's PreToolUse hook refuses (QA probing `rm -f $QAF1_UNSET/…`) is not a needed denial, so it no longer blocks a node; live probe doc `_repo/docs/2026-10-28-hook-deny-permission-denials.md`; teams 1631/1631 |
| E-75270ef1 | 2026-10-28 | 88 rest, 96 | shipped `a05663b2` (committed by the run); audit unmet items need a runnable repro; a dropped defect stays dropped on rescue/retry; task.base_commit at tm_open; size-S prompt names gateintegrity; teams 1626/1626 |
| E-ca39279f | 2026-10-28 | 97, 98 | size S; one filing holds a defect once (same trimmed title or repro.command); `harnessVerdict` refuses an accept under goal_threshold (the graph's floor-5 band let 85 pass at 90) and the size-S prompt passes the threshold; teams 1618/1618 |
| E-a0b849a2 | 2026-10-28 | 95 | size S; goal gate 85 (under threshold 90, card 98); a QA/audit-filed package records `base_branch` = the filing pass's integration branch and branches from it; teams 1615/1615 |
| E-f69222d8 | 2026-10-28 | 90 rest | size S; goal gate 93; `>|`, absolute repo targets from outside, bare `cd`/`cd -`/`pushd`/`popd`/subshell tracking; repo-rules 217/217; live hook run: 4 deny, 2 pass as listed |
| E-a193d3ec | 2026-10-28 | 94 defects | shipped `a7ec1188`; STORYs reason on its own line, a repackaged story shows its current attempt; teams 1613/1613, plugin test 396/396 |
| E-692f3092 | 2026-10-28 | 94 | shipped `a8d0de16`; teams-status attempts, judge score vs threshold, cost and retry spend, drivers, denials, defects filed/dropped; teams 1610/1610, plugin test 381/381 |
| E-fa72c6e8 | 2026-10-28 | 90 | cancelled by the user in QA round 2, integration-3 taken; `enforcement.md` + repo hook refuses unquoted `rm $VAR` and in-place Bash writes; repo-rules 204/204; rest is card 90, duplicate filing card 97; ~$79 |
| E-f9145f5b | 2026-11-19 | 158-161 (knowledge) | PLAN only, partial on budget ($44.94 of $40; plan-integrate rejected, PLAN-F1 twice on card 165's bug); PRDs kept, then built by hand in a worktree (user: "이거 wt 따서 해줘"), merged `74144298`; knowledge tests 72 → 111; real runs: compose refusal from a cache-shaped copy, capture over stdio and Codex, Docker graph on a 34-note copy with qwen2.5:3b (44 nodes, 2 edges, 16 refused; card 166), migrate to live pgvector 78/44/2 rows matched, search p95 25-1108 ms at 1k-50k |
| E-f27382fa | 2026-10-28 | 89 | shipped `a9212cdb`; size S; goal gate 90; `gateintegrity.mjs` + gate:goal section; real run `--baseline HEAD~30` lists card 85's two replaced tests; teams 1591/1591 |
