---
name: submit
description: >-
  Use when a human has finished a card's work and needs to record it via tm_submit({key, payload}) —
  the same worktree cross-check a vendor's submission gets. Triggers: "이 카드 제출할게", "submit my answer",
  "작업 다 했어 제출해줘", "완료 보고할게".
scenarios:
  - "I finished the implement work on E-a1b2c3d4/P2/U1 — submit it"
  - "Answer the decision card with these choices"
  - "이 카드 작업 다 끝냈어, 제출해줘"
  - "E-a1b2c3d4/P2/U1 결과 제출하고 검증까지 보여줘"
compatibility:
  required:
    - teams
related:
  - inbox
  - take
  - board
  - ticket
---

# submit — tm_submit({key}), rendered as a verdict

`tm_submit({task_id, key, payload})` records a human's own answer for a `waiting_human` card —
the flow continues exactly as if a driver had submitted it. This skill calls it with the
payload as given and prints the Output Template below; it never authors or softens that payload.

## Process

1. Do the work first, in the worktree named on the card (`inbox`/`take` gave you its
   `briefing_path` and, for a STORY, the worktree path is on `ticket`). Submitting before the
   work exists on disk is exactly what the cross-check below catches.
2. Take the key (`E-xxxxxxxx/Pn/subgoalId`, or `E-xxxxxxxx/Pn/<node_id>`/`E-xxxxxxxx/TASK/<node_id>`
   for a run/task-level card — `inbox` explains the difference) from `inbox` or `take` — a STORY
   key has no single card to submit.
3. Build `payload` by kind (`inbox` names which one a card is):
   - An authoring stage (implement/draft/cases): the same shape a driver returns — at minimum
     `stage_ok`, plus `changed_files`.
   - A decision card (`stage: "ask"`): `decisions: [{question, chose, because?}]`, one per
     question `inbox` listed — nothing else is accepted for that kind.
   - A `human_gate: true` card: `{accept: true|false, reason?, gaps?}` — the node's own verdict
     (see [references/verdicts.md](references/verdicts.md)).
4. Call `tm_submit({task_id, key, payload})` and render the reply's `result`.
5. **The cross-check**: anything but a decision card has `payload.changed_files` compared with
   the node's worktree, not taken on your word; a claimed-but-untouched file flips `stage_ok` to
   `false` ([references/verdicts.md](references/verdicts.md)).
6. A rejection sends the next attempt back to `waiting_human` for the same human, not to a
   model — no need to `take` it again.

## Output Template

```
E-a1b2c3d4/P2/U1   stage: implement   state: done   stage_ok: true
changed_files_verified: true          change_attribution: isolated
```

On a contradiction:

```
E-a1b2c3d4/P2/U1   stage: implement   state: failed   stage_ok: false
changed_files_verified: false         change_attribution: isolated
verification_error: claimed changed_files not present in the worktree: src/payment/retry.ts
```

Decision and `human_gate` cards print a bare verdict line: [references/verdicts.md](references/verdicts.md).

## What Claude Does / What You Do

| Claude | You |
|--------|-----|
| Calls `tm_submit({task_id, key, payload})` with the key and payload exactly as you give them | Finish the work in the briefed worktree before calling this |
| Never inflates `stage_ok` or edits `changed_files` to make the cross-check pass | Name the TASK key and, for an authoring stage, the files you actually changed |
| Renders the verdict above | The cross-check does the rest |

## Related Skills

- `inbox` — find the TASK key and its briefing before you start
- `take` — claim a card before doing its work
- `board` — every EPIC, or one EPIC's STORY kanban
- `ticket` — one ticket's full detail, EPIC or STORY
