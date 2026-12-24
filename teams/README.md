# teams

**English** · [한국어](KOR.md)

`teams` runs a request the way a small software team would. A request that is too big for one
pass is sized, planned, split into **packages** (one per piece of work), and each package is
handed to its own worker in its own git worktree. Every result is judged before it is accepted,
the accepted branches are merged into one integration tree, QA exercises the merged result, and a
final goal gate decides whether the request was actually met. You get a report either way. A
large (size L) request gets a PRD and user stories first. A small (size S) request skips all of
that and is handed to the development harness, which plans, gates and reports it with its own stages.

Use `teams` when the work splits into parts, is not only code (a design doc, a PRD, a QA pass),
or should keep running after you close the session. Use [`graph`](../graph/README.md) for a
single code change you want to drive in one session.

| | `graph` | `teams` |
|---|---|---|
| Good for | one code request, one run | sized/split requests, documents, PRDs, QA, backlogs |
| MCP servers | `graph-engineering` (`graph_*`) | `teams` (`team_*` + `tm_*` + `wiki_*`) |
| Who drives | your session | a background daemon; your session only watches |
| Run files | `.harness-run/broker/` | `.teams_output/broker/` (runs), `~/.harness/tasks/` (tasks) |
| Version line | 1.x | 0.x |

Both can be enabled in the same project: the tool prefixes and run directories are distinct.

## How it fits together

```mermaid
flowchart TB
  U["You, in a Claude Code session"] --> SK["Entry skill: orchestrate, develop, document, plan, qa, sprint"]
  SK -->|"tm_open / tm_run"| TM["teams MCP server, tm_* tools"]
  CLI["scripts/run.mjs, headless"] -->|"same open and wait"| TM
  TM -->|"spawns, detached"| DM["Task daemon"]
  DM <--> TJ[("task.json and ledger in ~/.harness/tasks")]
  DM -->|"one claude -p call per judging step"| J["Judge: size, areas, accept, plan-integrate, shape, critique, integrate, gate, report"]
  DM -->|"per package: worktree + driver"| P1
  DM -->|"per package: worktree + driver"| P2
  subgraph P1["Package P1: own worktree and branch"]
    D1["claude -p driver"] -->|"team_* tools"| B1["teams MCP server, team_* tools"]
    B1 --> R1["child graph run"]
  end
  subgraph P2["Package P2: own worktree and branch"]
    D2["claude -p driver"] -->|"team_* tools"| B2["teams MCP server, team_* tools"]
    B2 --> R2["child graph run"]
  end
  P1 -->|"accepted branch"| IT["Integration worktree"]
  P2 -->|"accepted branch"| IT
  IT --> RP["Report, retro.json, phase docs"]
```

- **The task manager** (`tm_*` tools of the `teams` server) owns a *task*: its node graph, packages, worktrees
  and verdicts. It never does the work itself, and it reads child run files without ever writing
  them.
- **The daemon** (`mcp/daemon.mjs`) is spawned by `tm_open` and outlives your session. It moves
  the task forward, calls a one-shot `claude -p` judge whenever a step needs judgment, and
  respawns dead or stalled drivers.
- **A driver** is a headless `claude -p` session that drives one package's child run through the
  `teams` server's `team_*` tools (the broker, `mcp/broker.mjs`). The broker is the same engine
  lineage as `graph`.
- **Integration** merges accepted package branches into a separate integration worktree. teams
  never merges into your own branch; that tree is where the delivered work lives.

## One task, start to finish

```mermaid
flowchart TD
  OPEN["tm_open"] --> SIZE{"size"}
  SIZE -->|"S"| SRUN["development harness run in the project directory, its own six stages"]
  SRUN --> SREP["report: the harness run's own goal gate and report, relayed"]
  SIZE -->|"L"| BS["brainstorm"]
  BS --> AREAS["areas: split the request by feature"]
  AREAS --> ACRIT{"areas-critique"}
  ACRIT -->|"coverage, overlap, criterion, granularity"| AREAS
  ACRIT -->|"sound"| PCARDS["planning cards PLAN-F1, PLAN-F2, ...<br/>one per feature area, full run each, in parallel"]
  PCARDS --> PACC{"accept, per card"}
  PACC -->|"rejected"| PCARDS
  PACC -->|"all accepted"| PI{"plan-integrate: merge into 10-prd.md and judge"}
  PI -->|"id collision, contradiction, missing feature"| PCARDS
  PI -->|"resplit: the split itself is wrong"| AREAS
  PI -->|"accepted"| SHAPE["shape: split the stories by ownership into packages"]
  SHAPE --> CRIT{"critique"}
  CRIT -->|"unsound"| SHAPE
  CRIT -->|"sound"| DISP["develop: each package runs the full harness in its own worktree<br/>plan → setgoal → critique → implement → test → gate → gate:goal → report<br/>in parallel where deps allow"]
  DISP --> ACC{"accept, per package"}
  ACC -->|"rejected"| DISP
  ACC -->|"all accepted"| INT{"integrate"}
  INT -->|"not verified"| REPAIR["repair package on the merged tree"]
  REPAIR --> INT
  INT -->|"verified"| QA{"QA cards QA-F1, QA-F2, ...<br/>one per feature area, in parallel"}
  QA -->|"defects found"| FIX["fix STORYs, dispatched like packages"]
  FIX --> INT
  QA -->|"clean"| AUDIT{"planning audit"}
  AUDIT -->|"unmet user stories"| FIX
  AUDIT -->|"all met"| GOAL{"gate:goal"}
  GOAL --> REPORT["report"]
```

What each step does:

| Step | What happens | Switch |
|---|---|---|
| `size` | A judge decides S (one run is enough) or L (split it). You can pin it with `size`. A size-S task stops here in teams: it is handed to the development harness (the graph MCP, or the harness skill's Agent Team fallback), claude and codex taking part, which plans, sets goals, critiques, implements, tests and gates it with its own stages. No planning card, split, shape, worktree or QA card. The run is tagged with the task id; its own goal gate decides `complete` or `partial`, and its report is relayed. Known limits: a task opened from a session started before teams 0.62.0 records no own writes, so `scope_verdict` shows `own_record:false` (restart the session); under a real Codex (0.170.0, 2026-11-22) an `apply_patch` write is recorded and a gated one is refused, the file left unwritten. | — |
| `brainstorm` | Restates intent, scope and approach; asks you questions only when `interactive`. Skipped when your session already passed `decisions`. | `brainstorm` |
| `areas` | The EPIC's plan stage splits the request by **feature**: what a user must be able to do, grouped into feature areas. Each area becomes a planning card. | — |
| `areas-critique` | **New.** A judge attacks the split before any card runs: a feature in no area, two areas planning the same feature, an area cut by module or layer instead of by what a user does, padded or merged areas. A refusal splits again with the defects as feedback. | `max_retries`, `human_gates` |
| planning cards | One STORY card per feature area (`PLAN-F1`, `PLAN-F2`, ...), each a full run in its own worktree, in parallel. Each writes its PRD section - goal, scope and non-goals, user stories with acceptance criteria (ids prefixed by the area, `F1-US-1`), open questions - and returns its user stories. A card is rejected when it wrote no PRD, a section is missing, it has no user stories, a story has no acceptance criteria, or a story id lacks the card's prefix; a rejected card is retried with the reasons. With acceptance already declared in the request each card runs a lighter chain. | `roles.planning` (`true`, `"light"`, `"auto"`; `false` is refused) |
| `plan-integrate` | Merges every card's section into one `10-prd.md`, then a judge checks it: story ids that collide, areas that contradict each other, a feature the request names that no card covers. A rejection sends the offending cards back with the gaps (or opens a card for the missing feature). When the split itself is wrong it returns `resplit`: the cards are retired (kept as history, out of the PRD) and `areas` splits again. | `max_retries`, `human_gates` |
| `shape` → `critique` | `shape` splits the merged user stories again, this time by **ownership**, into packages with `touches[]` and `deps`; every story must be implemented by some package. `critique` checks the split. An unsound shape is reshaped. | — |
| develop (dispatch) | The actual development. Each package gets its own git worktree and a driver session that runs the package's child run through the full harness: `plan → setgoal → critique → implement → test → gate → gate:goal → report`. `plan` is a build plan for that one package (files, interfaces, order of work, test plan, risks), not a re-split; `setgoal` carries the package's acceptance verbatim and `critique` checks the plan against it. A document package uses `draft → review → gate` in place of `implement → test → gate`. Packages whose `deps` are met run in parallel. See [Inside one package](#inside-one-package). | `max_parallel_teams`, `vendor` |
| accept | When a package's run finishes, a judge accepts or rejects its result. A rejection retries the package with the reasons attached. | `max_retries` |
| `integrate` | Merges the accepted branches and runs the checks. A seam no single package can see gets a repair package that works on the merged tree. | — |
| QA | One QA card per feature area (`QA-F1`, `QA-F2`, ...), each a full run on the merged tree, in parallel, exercising its area's user stories. Once every card of the round has settled, their defects are filed together as fix STORYs, and the loop re-integrates and reopens every QA card. A card that runs out of retries is dropped from the round, not the round with it: its siblings' defects are still filed and the goal gate is told which area QA did not verify. | `roles.qa`, `qa_rounds` |
| audit | Planning checks the merged result against the merged PRD. Unmet stories are filed like QA defects. | `roles.audit` |
| `gate:goal` | Judges the whole result against the original request (`goal_threshold`, default 90%). | `goal_threshold` |
| `report` | Always runs once the goal gate settles, pass or fail. Also writes `retro.json` for the next Sprint, including the user stories that did not ship - a story ships only when every package implementing it is in the final integration, and that integrate passed; there is no sub-EPIC, so unfinished work carries into the next Sprint (`tm_open({context_from})` returns them as `carryover_candidates`). Its open questions include the ones a headless task decided for nobody, a package's `contradicts_decision` first, so the next Sprint's planning takes up a spec a package found could not hold. The session that opened the Sprint picks the carry-over and opens the next one; that is the long loop. | — |

Every loop has a budget (`max_retries`, `qa_rounds`, `upstream_fix_rounds`). When one runs out,
the failure is *settled*: what depends on it is marked unreachable and the task goes on to its
report instead of hanging. That holds before shape too: a split, a planning card or a planning
integrate out of retries closes the task to a report and `retro.json` (with whatever PRD the
cards wrote) instead of leaving it blocked with neither. A budget or timebox stop works the same way: nothing new is
dispatched, the accepted packages are integrated, and the rest is listed as "Next backlog".

Two more loops exist but are left out of the diagram: an integrate *conflict* (two packages
editing the same thing) needs `tm_retry({repackage})`, and a package that finds a bug in a
package it depends on files an **upstream fix** there and waits for it (`upstream_fix_rounds`).

### A backlog fans out

`tm_open({requests})` with more than one item and no `size` opens one size-S task per item, in
parallel, under one parent. Each child has its own worktree, branch, driver, daemon and
`80-report.md`, and takes its item's text and its own acceptance. The reply carries `parent_id` and
`task_ids` (plus `parent_key` and a `children` list), and no `task_id`.

- **Roll-up.** `tm_status` and `tm_board` on the parent key (or `parent_id`) report every child's
  state, cost and report path, the parent's own state (`running`, then `complete` or `partial`) and
  any merge conflict. `tm_wait`, `tm_cancel`, `tm_clean` and `tm_retry` take a child `task_id`, not the parent.
- **Concurrency.** The machine-wide `max_live_drivers` bounds the drivers of every child together.
  A child over the cap waits (`waiting_cap` in its ledger) and starts when a slot frees. Its
  `timebox_minutes` clock starts at its own open, so the wait counts against it.
- **Budget.** The parent's `budget_usd` is split evenly across the children, except a child whose
  item sets its own `budget_usd`. `timebox_minutes` applies to each child unchanged.
- **Merge.** Each child merges like any size S. If its change collides with a sibling that landed
  first, the merge is parked, not resolved: the child's `80-report.md` has a `## Merge` section
  naming the files, the parent roll-up lists it under `conflicts`, and the branch and tree are kept.
- **One boxed task instead.** Pass `size: "L"` to keep the whole backlog as one L task (a Sprint
  does), or `size: "S"` for one S task carrying all items. One item never fans out.

## Inside one package

Every package runs the full harness inside its own child run, the same four steps the task
runs around it (plan, set a goal, check it, build and judge). Planning cards (`PLAN-F1`, ...), QA cards (`QA-F1`, ...), the audit,
and repair packages run the same shape:

```mermaid
flowchart LR
  PLN["plan"] --> SG["setgoal"] --> CR["critique"] --> CH["one chain per subgoal"] --> RD["reduce, if more than one subgoal"] --> GG["gate:goal"] --> RE["report"]
```

For a develop package, `shape` has already split the EPIC and `critique` has already checked
that split, so the package's own `plan` is a **build plan** for this package: the files and
modules to touch, the interfaces and data shapes, the order of work, the test plan and the
risks. It does not split the EPIC again. `setgoal` usually keeps one subgoal and copies the
package's acceptance into the spec word for word; `critique` judges the plan and spec against
the package's brief and acceptance. The package's `gate:goal` verdict and `report` handoff are
what the manager's `accept` reads. A human pin on the STORY (`tm_assign`, or `assignee` in the
shape) applies to every subgoal the package's `setgoal` produces.

Each subgoal expands into a node chain chosen by its **kind** (`KINDS` in `mcp/graph.mjs`).
The author of a stage is never the one who judges it.

```mermaid
flowchart LR
  subgraph code["subgoal: code"]
    C1["implement"] --> C2["test"] --> C3["gate"]
  end
  subgraph doc["document"]
    D1["draft"] --> D2["review"] --> D3["gate"]
  end
  subgraph pl["planning"]
    P1["investigate"] --> P2["draft"] --> P3["revise"] --> P4["gate"]
  end
  subgraph pll["planning-light"]
    L1["investigate"] --> L2["template-fill"] --> L3["gate"]
  end
  subgraph qa["qa"]
    Q1["cases"] --> Q2["execute"] --> Q3["gate"]
  end
  subgraph au["planning-audit"]
    A1["audit"] --> A2["gate"]
  end
```

A rejected `gate` retries its subgoal with the gate's gaps as feedback. An interactive planning
run can stop after `investigate` with an `ask` card for you.

Which chain a subgoal gets depends on the run's **flow**: `develop` → code, `document` →
document, `plan` → planning (or planning-light), `qa` → qa, and the post-QA audit →
planning-audit.

Writing skills mount by stage: planning `investigate` mounts `write:requirements`; planning `draft`
and template-fill mount `write:prd`; document `draft` mounts `write:prd` by default and `write:adr`
when the setgoal names it.

Planning and QA run on cards, and every card is a full run like this one: a planning card
(`PLAN-F1`, ...) in a worktree of its own, a QA card (`QA-F1`, ...) on the integration tree. The
task itself runs the same six stages around its cards - `areas` is its plan, `plan-integrate`,
`accept` and `gate:goal` are its gates - so no team runs a chain without a plan before it and a
gate after it (design: [`_repo/docs/plans/2026-09-28-teams-cards-everywhere.md`](../_repo/docs/plans/2026-09-28-teams-cards-everywhere.md)).

## How a task ends

```mermaid
stateDiagram-v2
  [*] --> running: tm_open
  running --> waiting_human: a card needs a person
  waiting_human --> running: tm_submit or ask_timeout
  running --> blocked: stopped with work left and nothing runnable
  blocked --> running: tm_retry or resume-on-limit
  running --> complete: report written, everything delivered
  running --> partial: report written, something missing
  complete --> [*]
  partial --> running: tm_retry (reopen)
  partial --> [*]
```

| State | Meaning |
|---|---|
| `running` | The daemon is working on it. |
| `waiting_human` | A card needs you: an `ask` question, a stage you took with `teams:take`, or a `human_gates` verdict. See `/teams-status`, or `teams:status` without the pane. |
| `blocked` | It stopped with work left and nothing it can run on its own, for example a spent retry budget, a driver that kept dying, or a usage limit. `tm_retry` opens a fresh attempt. When the task daemon itself died and used up its restarts (`driver_restarts`), a bare `tm_retry({task_id})` resets the budget and starts the daemon again on the same run: nothing is re-planned and no shape is re-run. |
| `complete` | The report is written and everything was delivered. |
| `partial` | **New.** The report is written but something was not delivered: a package not accepted or never dispatched, integrate failed, QA or audit gave no verdict, `gate:goal` did not pass, or nodes were settled/unreachable. `partial_reasons: [...]` says what. A bare `tm_retry({task_id})` reopens it on the same run and worktree: size S gets a repair round over its last goal gate with the gaps as feedback and a fresh driver; size L continues the packages, integrate or goal gate that did not pass with one more retry round. A cancelled task, a `tm_clean`'ed task (even if its directory remains) or a size-S task whose worktree is gone is refused. The push hold holds again until the new attempt's report. |

## Quick start

> **trophy rides along.** From this version, the first interactive session after you install or update this plugin installs [trophy](../trophy/README.md) (achievements) once, in user scope, if you don't have it. Nothing is sent until you say yes; uninstalling trophy is respected (it is never reinstalled). To opt out beforehand: `mkdir -p ~/.claude/plugins/.newkayak12-trophy-ride.done`. Needs `sh` (Windows without one is not covered).

**Install.** Install `teams@newkayak12-claude-skills`; that registers its one `teams` MCP server (reload
Claude Code if the `tm_*`/`team_*`/`wiki_*` tools do not show). `teams:install` is optional. It pins
project defaults in `.claude/team.json`, adds a dispatch gate, and adds `.claude/conventions/`
(optionally filled from a reference project via `develop:like-my-code`). Without it, the built-in
defaults apply. Details:
[docs/configuration.md#install](docs/configuration.md#install).

**Run.** Pick the entry skill that matches the work. All of them open the same kind of task.

| Skill | Use for |
|---|---|
| `teams:orchestrate` | Anything; the engine picks the flow. |
| `teams:develop` | Code. |
| `teams:document` | A design doc, guide or other written artifact. |
| `teams:plan` | A PRD. |
| `teams:qa` | Writing and running test cases against existing work. |
| `teams:sprint` | A prioritized backlog under a budget or timebox, ending in a retro; its last step runs `agents:worktree-cleanup`. |

Maintenance skills: `teams:install` and `teams:remove` (project setup), `teams:patch` (release
bump for this repository's source).

**Watch.** You do not need to drive anything. Watch with:

| To see | Use |
|---|---|
| The one view: EPICs, STORYs, STORY logs, reports, what waits on you | `/teams-status` (the mod pane) |
| The same state where there is no mod (Codex, `claude -p`): boards, tickets, logs, what waits on you | `teams:status` (`tm_board`, `tm_ticket`, `tm_log`, `tm_inbox`) |
| With the pane: the EPIC-level log and the auto-decided list, which it does not show | `teams:status` |
| Answer or claim what waits on you | answer with `teams:submit`; claim a card with `teams:take` |
| Status as text, without the pane | `node teams/scripts/view.mjs --once` (pipeline, tickets and resources views; prints a text tree) |

Tickets follow `Initiative (optional) > EPIC > STORY > TASK`: `I-<slug>`, `E-xxxxxxxx` (the
task), `E-xxxxxxxx/Pn` (a package; also `E-xxxxxxxx/PLAN-F1` for a planning card and
`E-xxxxxxxx/QA-F1` for a QA card), `E-xxxxxxxx/Pn/<subgoal>` (a node chain).

**Headless / CI.** `scripts/run.mjs` opens a task and waits for it with no session in the loop:

```
node teams/scripts/run.mjs "<request>" [--kind auto|develop|document] [--size S|L]
  [--budget-usd <n>] [--timebox-minutes <n>] [--json] [--resume-on-limit]
node teams/scripts/run.mjs --resume <task_id>
```

| Exit | Meaning |
|---|---|
| `0` | `complete` |
| `3` | `partial`: report written, not everything delivered |
| `2` | `waiting_human`: the question is printed; answer it with `tm_submit`, then `--resume` |
| `1` | anything else that stopped (`blocked`, a usage limit it could not wait out) |
| `64` | bad arguments |
| `130` | Ctrl-C: the task keeps running in its daemon; the CLI only stops watching |

All flags, the `--resume-on-limit` behaviour and the `--json` event stream:
[docs/configuration.md#headless](docs/configuration.md#headless).

## Configuration

Put project defaults in `.claude/team.json`. The order is built-in default < `team.json` <
an argument of the same name on `tm_open`/`team_open`. An unknown key or a bad value is ignored
and noted in `tm_status`. The schema is `TEAM_DEFAULTS` in `mcp/teamconfig.mjs`. The full
explanation of every key is in [docs/configuration.md](docs/configuration.md#configuration).

| Key | Default | What it does |
|---|---|---|
| `vendor` | `"auto"` | Which model vendor runs the nodes. |
| `allocation` | `"ordered"` | How nodes are routed across vendors (`"ordered"` or `"balanced"`). |
| `goal_threshold` | `90` | Minimum match % for a goal gate to accept. |
| `max_retries` | `2` | Retries per package, shape and subgoal before the failure is settled. |
| `retry_policy` | `"continue"` | Whether a retry builds on the failed attempt's worktree or rolls it back first. |
| `roles` | `{planning:"auto", qa:true, audit:true}` | Which chain the planning cards run (`true` full, `"light"`, `"auto"` light when acceptance is declared), and whether the QA cards and the audit run. `planning: false` is refused with a note: planning always runs. |
| `brainstorm` | `true` | Runs the engine's own brainstorm step when no `decisions` were passed. |
| `interactive` | `false` | Whether questions, pins and human gates wait for a person or are decided by default. |
| `human_gates` | `[]` | Judging stages (`"critique"`, `"accept"`, `"gate:goal"`, `"areas-critique"`, `"plan-integrate"`, ...) that a person decides instead of a model. A person refusing `plan-integrate` may pass `resplit: true`. Needs `interactive: true`: otherwise the listed gates auto-pass, and `tm_open` warns in `notes`. |
| `ask_timeout` | `null` | Milliseconds before an unanswered `ask` card takes its default answer; `null` waits forever. |
| `max_parallel_teams` | `"auto"` | How many develop packages run at once; `"auto"` adapts to rate limits and crashes. |
| `max_parallel_ceiling` | `null` | Upper limit for the `"auto"` controller; `null` derives one from the CPU count. |
| `driver_restarts` | `2` | How many times a dead driver is respawned before its dispatch is marked blocked. |
| `restart_period_minutes` | `0` | Counts `driver_restarts` in a sliding window of this many minutes; `0` counts forever. |
| `stall_minutes` | `20` | A driver idle this long is flagged, and after 3x this long it is killed and respawned; `0` disables this. |
| `budget_usd` | `null` | Spend cap for the whole task; at 100% nothing new is dispatched and the task closes to its report. With a fan-out it is the parent's cap, split evenly across the children that set none. |
| `timebox_minutes` | `null` | The same stop, measured in minutes since `tm_open`. |
| `budget_grace_usd` | `null` | Extra spend a running dispatch may use after the stop before it is killed (10% of `budget_usd` when unset). |
| `budget_grace_minutes` | `5` | Extra time a running dispatch may use after the stop before it is killed. |
| `qa_rounds` | `2` | How many QA or audit rounds may file fix STORYs; further defects go to `unresolved_defects`. |
| `upstream_fix_rounds` | `2` | How many upstream fixes may be filed against one package. |
| `docs_dir` | `.teams_output/team` | Where the phase documents (`INDEX.md`, per-STORY pages, report) are written. |
| `plugin_dirs` | `[]` | Extra `--plugin-dir` paths for every driver and judge session. |
| `initiative` | `null` | A label that groups several EPICs on the board; display only. |

`goal_judges` and `auto_reassign` are call arguments only, not `team.json` keys.

## Wiki memory (wiki tools)

The `wiki_*` tools of the `teams` MCP server are the place where subagents (claude and codex node
workers and drivers) communicate through documents in the main project's `.teams_wiki`, and project memory that
outlives a session. The server works without the task engine; the engine uses it as described under
"In the task engine".

```mermaid
flowchart LR
  subgraph PRJ["Main project (task.cwd)"]
    W[(".teams_wiki/&lt;space&gt;/&lt;slug&gt;.md")]
  end
  subgraph WORK["Workers: investigate, plan, implement, draft ... (claude and codex)"]
    N1["node in package worktree P1"]
    N2["node in package worktree P2"]
    N3["node of a later task"]
  end
  N1 -->|"wiki_write: findings, decisions, contracts, pitfalls"| W
  N2 -->|"wiki_search / wiki_get when it needs context"| W
  W -->|"read on their own"| N3
  subgraph JUDGE["Judging: review, gate, accept, critique, test, audit, qa execute, manager judges"]
    G["no wiki tools, prompt: the wiki is not evidence"]
  end
  JUDGE -.-x W
  W -->|"pages modified while the task ran"| RP["Report: Wiki 변경"]
```

**What goes in.** Only what someone will need later and cannot get from the code or git: a fact with its source, a decision with its reason, an interface or contract another package relies on, a pitfall. Pages link with `[[space/slug]]`, so one page leads to the next. Progress logs, task status and verdicts do not go in; the report and the ledger already hold those.

Pages are markdown under `.teams_wiki/<space>/<slug>.md`, git-tracked and hand-editable; that is the
source. `.teams_wiki/.index.sqlite` (FTS5 search plus the `[[link]]` graph) is disposable: delete it
and the next call rebuilds it from the md files. Search has two modes: `fts5` when `node:sqlite` with
FTS5 exists, otherwise `scan` (it reads the md files directly; no index file). Same results either
way. Node 18+ is enough; `wiki_status`, `tm_status` and the report show the mode.

| Tool | What it does |
|---|---|
| `wiki_search` | Search pages (Korean and English). |
| `wiki_get` | One page with its links and backlinks. |
| `wiki_resume` | The most recent `log/*` pages and the pages they link to. The engine no longer writes `log/*`; pages there are ones people or workers wrote. |
| `wiki_list` | Pages grouped by space. |
| `wiki_write` | Save a page directly, no approval. Same `space/slug` again updates it. |
| `wiki_propose` | Write a proposal to `_proposed/`; never a page. |
| `wiki_accept` | Turn a proposal into a page. |
| `wiki_reject` | Move a proposal to `_rejected/` with the reason. |
| `wiki_status` | Page count, pending proposals, index freshness, broken links. |

There are 9 tools. Subagents write with `wiki_write`, which needs no approval; `wiki_propose` /
`wiki_accept` / `wiki_reject` stay for people who want a review step. The wiki root is always the main
project (`task.cwd`), also for workers running in a worktree.

**In the task engine.** The engine does not write the wiki and does not inject it into the task context.
Claude and codex node workers and drivers get the wiki tools (through a wiki-only entry of the same server, `server.mjs --only wiki`; codex through `-c mcp_servers.teams`
overrides): they search it with `wiki_search` / `wiki_get` when they need context, and write with
`wiki_write` while working, only what is worth remembering later. The judging stages (review, gate, accept,
critique, test, audit, qa execute) and the manager's judges do not see the wiki, for any vendor. The
report gets a "Wiki 변경" section: the mode and the pages under the project's `.teams_wiki` modified
while the task ran (`id — title (source)`), in every report variant. No `.teams_wiki`, no section.

## Mod (Claude Code live UI)

teams ships a small mod: a band above the prompt, a status line that appears only when you must act, toasts and a pane for the runs of the current session. It is early access and optional. Nothing in teams depends on it.

**Version.** Modules load on Claude Code 2.1.292 and newer. The module API is early access and may change between releases. An older build skips the module: 2.1.284 was checked, it prints one stderr line (`hooks module not loaded: …`) and the command hooks, MCP server and CLIs work unchanged. If a build says modules are not turned on for installed plugins, set `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1`.

| Where it runs | Mod |
|---|---|
| Interactive terminal | on |
| Desktop app, Code tab | on |
| `claude -p` and headless adapters | off (no UI surface), except the `team_status` guard below, which runs headless too |
| Codex, or no plugin | not applicable, nothing is lost |

**Features**

- **Band.** One row above the prompt, shown only while a run in this repo is running: title, what it is doing now, a short progress bar with `<done>/<total>`, and the buttons `board` (opens the pane) and `needs you <n>` (shown when `<n>` nodes wait for you). Other mods' bands stay visible below it.
- **Status line.** Shown only when you must act: `needs you: <n> waiting - open /teams-status`. The engine adds the `teams: ` prefix and draws it as a notice. Otherwise there is no status line.
- **`/teams-status`** opens the pane in a rounded frame on **HOME**; `q` or `/teams-status` again closes it. HOME lists what waits on you (`⚑`) first, then each open EPIC of this repo with its running and waiting STORYs (main checkout and linked worktrees; a task from another worktree is marked `⑂ <worktree>`). With none, `No teams run in this session.` A finished STORY is not listed, and a finished EPIC leaves the list. An EPIC row reads `E-xxxxxxxx · <name>`, a short natural-language name taken from its request. The Claude app over Remote Control is not attached as a surface (Claude Code 2.1.310, checked 2026-10-26: `$.session.surfaces()` reads `terminal` only), so a phone there is not told apart. On terminal, desktop and vscode `/teams-status` opens the pane and answers with one line (`pane opened`), no board text. On a mobile surface, a headless run, an unknown surface or a pane that was not seated it answers with the board as text: EPIC, progress bar, tiles, stages, what waits on you, lanes and the last four events. Known gap: over Remote Control a phone beside a terminal gets the one line; read the board with `node teams/scripts/view.mjs --once` or open the pane.
- **Pages.** Every page is reached by mouse click as well as by keys: each row a key opens is also clickable.

  | Page | Shows | Opened from |
  |---|---|---|
  | `HOME` | flags and open EPICs | `/teams-status`, or `board` on the band |
  | `FLOOR` | one EPIC: summary, timeline, one row per Phase | an EPIC row |
  | `PHASE` | one Phase: who is running, hand-offs, decisions | a Phase row (1-5) of `FLOOR` |
  | `ENTRY` | one hand-off or decision in full | its row in `PHASE` |
  | `STORY` | one STORY: flow, attempts, now, verdicts, messages | a STORY row |
  | `LOG` | the STORY's events | the `Log` row of `STORY` |
  | `STORY_REPORT` | what a passed STORY delivered and its score | the `Report` row of `STORY` |
  | `EPIC_REPORT` | the run's `80-report.md` | the `6 Report` row of `FLOOR` |
  | `ANSWER` | a question and its options | an ask flag on `HOME`, or the `needs you` row of `STORY` |

- **Keys.** `w` `s` move the selection, or scroll on `LOG`, `STORY_REPORT` and `EPIC_REPORT`. `d` or `⏎` opens, `a` goes back, `n` selects the next `⚑` flag on `HOME` (`⏎` then opens it), `q` closes, `l` switches the language. `Esc` closes the pane on `HOME` only and goes back on other pages. On `ANSWER` letters are typed as text and an empty `⏎` cancels; there, in the terminal session checked (Claude Code 2.1.358), `Esc` only handed the keys back to the prompt and the page stayed.
- **Mouse controls.** `back`, `next ⚑` and `close` are at the bottom of every page (mobile labels `next ⚑` just `⚑`). On terminal, desktop and vscode `▲` `▼` are drawn on `LOG`, `STORY_REPORT`, `EPIC_REPORT` and `PHASE` (on `PHASE` they move the selected row). Mobile draws `▲` `▼` on every page, plus an `open` button for the selected row.
- **Answering.** The options of a question are clickable; a click sends that answer at once and discards typed text (a card with several questions moves to the next one and sends them all after the last). Mobile has no text Input, so a free-text ask is answered on terminal, desktop or vscode.
- **Verdict ledger.** Every judge node that settles writes a `verdict` line to the task ledger (`node_id`, `stage`, `actor` vendor·model when known, `verdict`, `score`, `reason` up to 300 characters), so a re-judge keeps the earlier verdict. A person's `tm_submit` answer is recorded with its text (up to 300 characters). `view.mjs --once --format teams|decisions` prints what the pane draws.
- **End-of-run card.** When a run of this session ends (finished or blocked), the band shows one card in place of the running row: the verdict, `failed <n>`, up to three things that need you (`+<n> more` for the rest), a `report` button and `×`. A blocked run shows the card without the button until `80-report.md` exists. `report` opens the pane aimed at that run's `FLOOR` page with the `6 Report` row selected; pressing it, or `×`, clears the card. Known gap: a finished EPIC has left the list, so the pane shows `HOME` instead (seen live); read the report in the chat or in the file. A run that ended before the session started gets no card.
- **EPIC report.** `EPIC_REPORT` shows the verdict, the file path of `80-report.md`, then (when the file is longer than 20000 characters) a notice with the number of lines left out, then the report text. Because a finished EPIC leaves the list, this page serves an EPIC that is still listed, for example a reopened one; with no file it says so. The file is read again only while the page is open. Chatting the report back to you is unchanged.
- **Interactive only, nothing lost without it.** The card and the report page need an interactive surface. Without one, or with the `modules` line removed, the report is still written and still relayed in chat.
- **Language.** English by default; Korean when Claude Code's `language` setting is Korean.
- **Toasts** for events after the session started (`<id8>` is the first 8 characters of the task id):
  - `E-<id8> <node_id> failed`
  - `E-<id8> needs you: <node_id>`
  - `E-<id8> paused: provider limit`
  - `E-<id8> finished: <state>`
  - `E-<id8> stopped: daemon restarts used up`
  - `E-<id8> <package>: fix rounds used up`
- **`team_status` guard.** `team_status` with `full: true` and no `node_id` is denied with `team_status full:true dumps every node; pass node_id or read detail_path (teams:orchestrate NEVER rule)`. This runs in headless sessions too.

Known limitation: a session that started with no UI surface (headless or SDK-hosted) keeps the mod off even if a client attaches later; start a new session to get it (a reload of an unchanged mod does not re-fire session.start).

### Screenshots

The `/teams-status` page images were captured in a live Claude Code 2.1.358 terminal session over invented demo tasks; the mobile, desktop and vscode renders of these pages are not captured. The band, end card, toast, gate and guard images are older captures.

![status-band](docs/images/status-band.png)
The band while a run is going: title, what it is doing now and progress; select it to open `/teams-status`.
A question forwarded to the person waits until someone answers it; with nobody attached it waits indefinitely (decision U-5).

![status-band-ask](docs/images/status-band-ask.png)
The band when a running STORY's question is forwarded to you (live capture, fixture repo): the question leads the row with a `⚑` and the EPIC key until you answer it with `tm_submit`, and the STORY's driver is parked, at no cost, until then.

![status-band-message](docs/images/status-band-message.png)
The band when a message to you is unread (live capture, fictional repo): a `✉ <who> -> you: <text>` row sits under the run row, cut with `…` when long. It stays until you post or submit later than the message; opening the pane does not clear it.

![pane-home](docs/images/pane-home.png)
`HOME`, the first thing you see: the question waiting on you on top, then each open EPIC with its STORYs, progress, time and cost.

![pane-floor](docs/images/pane-floor.png)
`FLOOR`, when you want one EPIC at a glance: STORY count, cost by Phase, the timeline and which Phase needs you.

![pane-floor-110](docs/images/pane-floor-110.png)
`FLOOR` at 110 columns, for a narrow window: the same rows, with text that no longer fits ending in `…`.

![pane-phase](docs/images/pane-phase.png)
`PHASE`, when a Phase is running or looks stuck: who is working or waiting, what was handed over and what the judges decided.

![pane-phase-110](docs/images/pane-phase-110.png)
`PHASE` at 110 columns: the same three sections, shortened.

![pane-entry](docs/images/pane-entry.png)
`ENTRY`, when a row in `PHASE` is cut short: the whole verdict or hand-off with its time, judge and reason.

![pane-story](docs/images/pane-story.png)
`STORY`, when you follow one STORY: its flow and attempts, what it is doing now, why the last attempt was rejected, and the question it asks you.

![pane-story-110](docs/images/pane-story-110.png)
`STORY` at 110 columns: long lines end in `…`.

![pane-threads](docs/images/pane-threads.png)
The Messages section of a `STORY` page: who told whom what and when, the STORY's own thread first and broadcasts (`all`) after it. Read it to see what a STORY was answered; `node teams/scripts/view.mjs --once` prints the same threads.

![pane-log](docs/images/pane-log.png)
`LOG`, when you need the order of events: the STORY's attempts and questions with their times.

![pane-story-report](docs/images/pane-story-report.png)
`STORY_REPORT`, after a STORY you have open passes its gate: what it delivered, the judge's score, and the calls to look again.

![pane-report](docs/images/pane-report.png)
`EPIC_REPORT`, to read a listed EPIC's `80-report.md` (here the first attempt of a reopened one): verdict, file path and text, with `▲` `▼`.

![pane-answer](docs/images/pane-answer.png)
`ANSWER`, when a `⚑` waits on you: the question, a box for your own words and the offered options to click.

![pane-floor-app](docs/images/pane-floor-app.png)
The timeline and the packages chart as drawn where the surface carries an Svg (desktop, mobile, vscode); the terminal draws the same facts with a strip and text. Rendered from the Svg this surface receives; not yet seen in the Claude desktop app itself.

![end-card](docs/images/end-card.png)
The end-of-run card: verdict, what needs you, `report` and `×`.

![toast](docs/images/toast.png)
A toast when a run of this session ends.

**Push.** A reject (a failed node, spent fix rounds), a node that needs you, and the end of a run also send a PushNotification, `teams <task>: rejected — <what>`, so you hear about it away from the terminal. The toast above stays; a push that is not sent (you are at the terminal, or push is off) leaves just the toast. Only events after the session started, once each; a failed push is silent.

![gate](docs/images/gate.png)
The dispatch gate denying a direct edit under `.claude/teams-dispatch.json` while no task is open.

![status-guard](docs/images/status-guard.png)
The `team_status` guard denying `full: true` with no `node_id`.

The mod also publishes how a task ended (`pass` on `complete`, `reject` on `partial`, `fail` on `blocked` or daemon restarts used up; no ids) as the state value `teams.outcome`, for the `trophy` plugin's opt-in counts.

## More

- [CHANGELOG.md](CHANGELOG.md): every release, newest first.
- [docs/configuration.md](docs/configuration.md): full per-key reference, Sprint mechanics
  (`requests`, acceptance, budget, `retro.json`, `context_from`), `view.mjs` views, headless
  details.
- Design docs in [`_repo/docs/plans/`](../_repo/docs/plans/): start with
  [`2026-09-11-teams-taskmanager.md`](../_repo/docs/plans/2026-09-11-teams-taskmanager.md) and
  [`2026-09-21-teams-server-owns-the-loop.md`](../_repo/docs/plans/2026-09-21-teams-server-owns-the-loop.md);
  the current principles are in
  [`2026-09-28-teams-cards-everywhere.md`](../_repo/docs/plans/2026-09-28-teams-cards-everywhere.md).
- [`graph/README.md`](../graph/README.md): the shared broker internals (tools, routing,
  adjudication, vendors, capacity recovery, the ledger). Fixes to that engine are ported
  between the two plugins. teams plugs into [`harness`](../harness/README.md)'s runtime gate
  protocol the same way any project can; it is not a beta of either plugin.

## Changelog

Every release, newest first: [CHANGELOG.md](CHANGELOG.md).
