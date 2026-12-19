# Templates

## spec.md

```markdown
# <feature> — spec
## Problem
<who is blocked, by what, today>
## User stories
### US-1 — <story>
## Acceptance criteria
- AC-1 (US-1): Given <state>, When <action>, Then <observable result>
## Out of scope
- <thing not built>
## Open
- [확인 필요: <fact>] — who can answer
```

## spec-delta.md

```markdown
# <feature> — spec delta
Base: <path of current spec, or code read>
## ADDED
- AC-4 (US-1): Given <state>, When <action>, Then <observable result>
## MODIFIED
- AC-2: was "<old text>" → now "<new text>"
## REMOVED
- AC-3: <reason>
## Unchanged
- AC-1 (cited, not restated)
## Baseline
- AC-5 (current): Given <state>, When <action>, Then <behaviour the code does today, no spec>
## Open
- [확인 필요: <fact>] — who can answer
```

## design.md

```markdown
# <feature> — design
## Interfaces
- `<signature or endpoint>` — serves AC-1
## Data model
- <entity/field> — serves AC-2
## Decisions
- <choice> over <alternative> because <reason> — AC-1
```

## tasks.md

```markdown
# <feature> — tasks
| Task | AC | Failing test first | Depends on |
|---|---|---|---|
| T1 | AC-1 | `rejects expired token` | — |
```
