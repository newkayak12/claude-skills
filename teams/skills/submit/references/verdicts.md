# submit — payload kinds, cross-check, other verdicts

A `human_gate: true` card (gate:human — a judging stage the team configured a person into,
e.g. `critique`/`gate`/`gate:goal`): `{accept: true|false, reason?, gaps?}`. This
is the
node's own verdict, not a report on work you did — `accept:false` fails the node exactly
like a model's own rejection would, and `gaps[]` reaches the retry the same way a model
gate's `gaps[]` does. `changed_files`/cross-check do not apply to this kind either.

**The cross-check**: for anything but a decision card, `payload.changed_files` is compared
against what actually changed in that node's own worktree (`git status`, the same check a
vendor's report gets) — not taken on your word. A file you claimed but did not touch there
comes back in `contradicted_files`, `changed_files_verified: false`, and `stage_ok` flips to
`false` regardless of what `payload.stage_ok` said, with `verification_error` naming exactly
which claimed files weren't found changed. This is not a formality: it exists because a prior
version trusted a human's `stage_ok` at face value with no check at all.

A decision card prints just the verdict line — `changed_files_verified` never applies to it:

```
E-a1b2c3d4/P2/ask:1   stage: ask   state: done   stage_ok: true
```

A `human_gate` card prints the same bare verdict line, plus the verdict field the stage judges
on (`accept`/`sound`/`verified`, whichever the stage has) and, on a reject, `gaps`:

```
E-a1b2c3d4/TASK/critique   stage: critique   state: failed   sound: false
gaps: ownership overlap between P1 and P2
```
