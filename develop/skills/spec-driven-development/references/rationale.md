# Rationale and full contract text

Full text of the blocks shortened in SKILL.md.

## Standing Mandates

- NEVER start coding because the request "looks clear". Code written without a spec leaves nothing to count
  against: unrequested changes and missing behaviour both pass unnoticed (teams bench: with no spec, `scope_match`
  could not even be measured). Write the spec first, get it approved, then code.
- A fact the request does not give is marked `[확인 필요: <fact>]`, never guessed; a guessed rule ships as code.
- Code that needs behaviour the spec lacks stops until the spec is amended and re-approved. Never amend the spec
  to match code already written: the spec then proves nothing, because it was bent to fit the code it should judge.

## Process

1. **Specify.** Read the code and docs first; ask one line at most. Write `spec.md`: problem, `US-n` stories,
   `AC-n` criteria in Given/When/Then (each cites its `US-n`), out of scope, `[확인 필요]` items. Before the gate,
   sweep for criteria the request implies but never states — inputs that must count as the same (case, whitespace,
   encoding), resource bounds (growth, retention), behaviour while a state holds — each becomes an AC or a
   `[확인 필요]` (bench: a spec without the sweep let `Bob`/`bob` each get their own lockout counter). **Gate:** show
   the spec and wait for approval. No design or code before it.

2. **Design.** `design.md`: interface contracts, data model, decisions in one line each. Every item names the
   `AC-n` it serves; an item serving none is cut.
3. **Tasks.** `tasks.md`: one task per AC (or a tight group), each with its failing test first and its IDs. Order by
   dependency.
4. **Implement.** Take tasks in order. A needed change the spec lacks goes spec first (amend, re-approve), then code.
   Anything already changed outside the spec is logged, not hidden.
5. **Verify.** For each `AC-n`, run the check and record the test name or output. An AC with no evidence is
   unfinished. List every out-of-spec change. Then write the tally.

## Output Template

Per step, the file named above. The closing report is only what follows — design.md and tasks.md stay files,
never pasted:

Templates: `references/templates.md`. Store under `specs/<feature>/`, or where the project already keeps specs.
