---
name: status
description: >-
  Use when the user wants to read teams state: board, ticket, log or inbox. Read-only, never raw
  JSON. Triggers: "보드 보여줘", "이 티켓 상세", "P2 지금 뭐 하고 있어", "내 할 일 뭐 있어",
  "티켓 현황", "show me the board", "what EPICs are running", "P2 상태가 뭐야",
  "show me ticket E-xxx/P2", "last verdict on this story", "로그 보여줘",
  "tail the log for E-xxx/P2", "what is this story doing", "나 기다리는 카드 있어?",
  "what's waiting on me", "show my inbox".
scenarios:
  - "Show me every EPIC teams knows about and their state"
  - "Tail the log for E-a1b2c3d4/P2 and show only what is new since last time"
  - "What teams work is waiting on a human right now"
  - "E-a1b2c3d4 스토리 칸반 좀 보여줘"
  - "E-a1b2c3d4/P2 티켓 상세 보여줘"
  - "이 EPIC에서 자동으로 결정돼버린 카드도 같이 보여줘"
compatibility:
  required:
    - teams
related:
  - orchestrate
  - take
  - submit
---

# status — every teams view, read-only

Calls one of `tm_board`, `tm_ticket`, `tm_log`, `tm_inbox` and prints the reply. It makes no
decisions and never takes, submits, retries or assigns.

With the mod pane, `/teams-status` is the place to look, with two exceptions the pane does not
show: the EPIC-level log (`tm_log` on `E-xxxxxxxx`) and the auto-decided list (`tm_inbox`
`decided`). This skill answers those two on any host, including one with the mod.

## Process

1. Pick the call:

| The person asks for | Call | Keys accepted | Refused |
|---|---|---|---|
| The EPIC list | `tm_board({})` | none | - |
| One EPIC's STORY board | `tm_board({task_id})` | `E-xxxxxxxx`, a full run id, an id prefix of 8+ characters, a fan-out parent | an unknown or ambiguous prefix |
| One EPIC's or STORY's detail | `tm_ticket({key})` | `E-xxxxxxxx`, `E-xxxxxxxx/Pn` (also `PLAN-F1`, `QA-F1`), `I-<slug>` | a TASK key (use its STORY, or `tm_inbox` if it waits on a person); a fan-out parent |
| What a ticket is doing now, tail, follow | `tm_log({key, tail?, since?})` | `E-xxxxxxxx` (ledger), `E-xxxxxxxx/Pn` (latest driver; `PLAN-F1`, `QA-F1` too), `E-xxxxxxxx/S` (size S) | a TASK key (use its STORY key); `I-<slug>`; a fan-out parent |
| What waits on a person, and what was auto-decided | `tm_inbox({task_id?})` | none, `E-xxxxxxxx`, a full id or prefix | a fan-out parent (the error names its children) |

2. Pass the key as given. `tm_ticket` and `tm_log` take no full run id. A refusal: say what the
   error says.
3. Print the matching Output Template, only from fields the reply carries: no invented columns,
   transition history or `attacks[]`. Never raw JSON.
4. For the long form, name `doc_path` instead of reading the file into the conversation; if it is
   not on disk, `tm_docs({task_id})` first.

**Log**
- Pass `tail` only when the person names a number (default 50, at most 500).
- Print `lines` as they are, in order. Never open the log file directly.
- To follow ("what's new"), call again with `since: <cursor>` from the previous reply.
- `note` set (no dispatch has started): print it instead of an empty block.
- `raw: true` only when the person wants the exact JSON.

**Inbox**
- `cards` first (parked, waiting on a person now), then `decided`, kept apart: it blocks nothing.
- Name each card as one of the three kinds: pinned author stage, `ask`, `human_gate: true`
  ([references/inbox.md](references/inbox.md)).
- A card's `key` goes to `submit` as given.
- Name `briefing_path`; do not open or paste it.
- Empty `cards` and empty `decided` is a normal answer: say "nothing waiting", not an error.

## Output Template

Epic list (`tm_board({})`). A reply to `I-<slug>` or a fan-out parent has no template of its own:
show the returned rows (`epics`, `children`) in this table.

```
| EPIC                         | state       | phase |
|------------------------------|-------------|-------|
| E-a1b2c3d4 · 결제 취소 기능    | IN_PROGRESS | impl  |
```

One EPIC's STORY board. Reading the rows: [references/board.md](references/board.md).

```
## E-a1b2c3d4 · 결제 취소 기능              state: IN_PROGRESS   phase: impl   daemon: pid 4121 alive

| key     | role     | state         | tasks | last verdict |
|---------|----------|---------------|-------|--------------|
| PLAN-F1 | planning | DONE          | 1/1   | accept 92    |
| P1      | develop  | DONE          | 3/3   | accept 94    |
| P3      | develop  | WAITING_HUMAN | —     | —            |

doc: .teams_output/team/E-a1b2c3d4/INDEX.md
```

EPIC card (`kind: "EPIC"`):

```
E-a1b2c3d4  결제 취소 기능              state: IN_PROGRESS   phase: impl   daemon: pid 4121 alive
doc: .teams_output/team/E-a1b2c3d4/INDEX.md
```

STORY card (`kind: "STORY"`):

```
E-a1b2c3d4/P2  결제 취소 API              state: IN_REVIEW
tasks: 2/5
worktree: /proj/.worktrees/P2 @ team/E-a1b2c3d4/P2
last verdict: accept 94                 (or: rejected; gaps: <gap, gap>; or —)
reporter: planning (origin: shape)
human: U1 -> shkim
doc: .teams_output/team/E-a1b2c3d4/40-stories/P2.md
```

- `daemon` prints `none`; `worktree` and `tasks` print `—` before a dispatch.
- `human:` lists `human_assignments`, one `subgoal_id -> who` each (joined with `, `); omit the
  line when empty. A `WAITING_HUMAN` STORY with no entry is unclaimed: point at `take`.
- `links` (`blocked_by`/`blocks` with the sibling's current state, `implements`, `filed_by`): show
  when a STORY's detail is asked for, or when something is waiting on something else.

Log tail:

```
E-a1b2c3d4/P2  driver  dispatch:P2:1  alive      (EPIC: E-a1b2c3d4  ledger)
log: ~/.harness/tasks/<task_id>/drivers/dispatch_P2_1.stream.jsonl
--- last 3 of more (truncated) ---
assistant -> Bash npm test
<- ERROR 1 failing
result success turns=7 cost=$0.5000: done
cursor: 184213   (pass as since: to continue)
```

`alive` is the driver's (for an EPIC, the daemon's) pid liveness, `dead`/`—` otherwise. Print
`(truncated)` only when `truncated` is true. Driver lines read like `init model=...`,
`assistant says: <text>`, `assistant -> <Tool> <what>`, `<- [ERROR] <result>`,
`result <subtype> turns=N cost=$X: <text>`, `rate_limit <status>`. Ledger lines read
`HH:MM:SS <event> k=v ...` (UTC).

Inbox:

```
## Waiting on a human

| key                          | title                    | who   | since |
|------------------------------|--------------------------|-------|-------|
| E-a1b2c3d4/P2/ask:U1:1       | ask: which retry policy  | shkim | 10:32 |
| E-a1b2c3d4/P3/U2             | implement: payment retry | —     | 09:58 |
| E-a1b2c3d4/TASK/critique:1   | human_gate: critique     | —     | 10:40 |

E-a1b2c3d4/P2/ask:U1:1
  acceptance:
    - <criterion>
  briefing: <briefing_path>

## Auto-decided (not interactive)

| key              | title               | who | reason                                   |
|------------------|---------------------|-----|------------------------------------------|
| E-a1b2c3d4/P4/U3 | assignee: human pin | —   | run not interactive; dispatched to codex |
```

One `acceptance`/`briefing` block for every row in `cards`. `who` is `—` when unclaimed. Omit a
section's header when its list is empty. Next steps: `take` claims a card, `submit` answers it, and
a `decided` entry can be objected to with `take`
([which keys `take` accepts](references/inbox.md)).

## What Claude Does / What You Do

| Claude | You |
|--------|-----|
| Picks the call, passes the key as given, prints the template | Ask in your own words; give a key when you mean one ticket |
| Continues a log from the last cursor | Say "more" or "what's new" |
| Names `doc_path` and `briefing_path` | Open them yourself |
| Changes nothing | Claim with `take`, answer with `submit` |

## Related Skills

- `orchestrate` — drives the run these views report on
- `take` — claim a waiting card or an unassigned subgoal
- `submit` — record your answer once the work is done
