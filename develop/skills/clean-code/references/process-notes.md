# Process notes — full step text

Full text of steps that SKILL.md states in short form.

1. **G1 Fix the bar.** List the acceptance items you judge against (from the caller, the
   PR, or the request). None supplied → blocking is reserved for correctness defects; say so.
   Interactive with no caller acceptance: look up the spec the change claims — issue refs in
   commit messages (Closes/Fixes #N, ticket keys), a spec/plan path the user names, a docs/
   file matching the issue number or branch name. Read it; its items become the acceptance
   list and its out-of-scope lines count too. None found or the ref dangles → say so in the
   output and continue as above; never ask. Caller-supplied acceptance or headless: skip the
   lookup, read nothing beyond the diff.

4. **I4 Names.** Domain words from the requirement; predicates for booleans; named
   constants for every literal with meaning. *Leaves:* symbol names.
5. **I5 Function boundaries.** One thing per function, one level of abstraction, under ~20
   lines, ≤3 parameters, no flag arguments, guard clauses for errors. *Leaves:* function list.
6. **I6 Error handling.** Typed errors carrying context; no null returns, no empty catch,
   no silent default; wrap third-party calls. *Leaves:* error type(s) + a test asserting each.

## When to Use / When Not to Use

| Use | Skip |
|-----|------|
| Quality gate or PR review of a diff | Architectural layer decisions (use clean-architecture) |
| Refactoring legacy code | Domain modeling (use domain-driven-design) |
| Implementing a stated requirement others will maintain | Performance optimization (profile first) |
| Naming variables, functions, classes | Infrastructure or deployment config |

## Reference Files

- [review-framework.md](review-framework.md) — six dimensions, quick diagnostic, optional score
- [modes.md](modes.md) — severity rubric, finding/gaps examples, implement walkthrough
- [naming-conventions.md](naming-conventions.md)
- [functions-and-methods.md](functions-and-methods.md)
- [comments-formatting.md](comments-formatting.md)
- [error-handling.md](error-handling.md)
- [testing-principles.md](testing-principles.md)
- [code-smells.md](code-smells.md)

## Related Skills (full)

- `develop:clean-architecture` — architectural layer structure and dependency rule
- `develop:domain-driven-design` — domain modeling and ubiquitous language

## Full text of shortened steps

- A refactor request is implement mode with "behaviour unchanged" as the requirement: pin
  current behaviour with tests (step I2), then restructure.
- A caller's required output always overrides this skill's Output Template. When nobody
  can answer, an open point becomes a recorded assumption, never a question.

Pick the mode from the stage you were called in and the output the caller asks for.

4. **G4 Verdict.** FAIL iff any blocking finding; otherwise PASS, majors and minors listed.
   A 0–10 score is never the verdict.
5. **G5 Map onto the caller's contract** when one is given (teams `gate`: `accept`,
   `match_pct`, `checks`, `gaps`, `observations`, `reason`):
   - each blocking finding → one `gaps[]` entry
     `"<id> <file>:<line> — <severity> — <origin> — threatens <acceptance> — <fix>"`;
   - each major/minor finding → one `observations[]` entry in the same shape;
   - `accept: false` iff any blocking finding;
   - every other required field is still filled as the caller defines it — `match_pct`
     (0–100, share of acceptance met), `checks` (what you ran or read → what it showed),
     `reason`, `evidence`. Dropping the 0–10 score is not a reason to drop or zero them.
6. **G6 Interactive only:** add before/after snippets for each fix; give a 0–10 score only
   if asked (rubric in references/review-framework.md).
7. **I7 GREEN, then tidy.** Make the tests pass; remove duplication, magic numbers and
   "what" comments. *Leaves:* passing test output.
8. **I8 Self-gate.** Run gate mode G2–G4 over your own diff; fix every blocking and major
   finding. *Leaves:* no blocking findings.

Each step names what it leaves in the tree. Worked example: references/modes.md.

In an implement **stage** these steps are how you do the work: edit the files, then return
the caller's shape (`changed_files` = files you actually changed, `checks` = test output).
Returning the steps instead of the code is a failed stage.

2. **G2 Read the diff, dimension by dimension.** For each of the six dimensions, check the
   changed lines and the code they call. Read every comment the change added: one that
   states behaviour the code does not have is a finding. Run any check you can run (tests,
   linters) and keep what it printed.
3. **G3 Record findings.** One row per defect: `file:line`, dimension, severity
   (blocking / major / minor — rubric in references/modes.md), verdict `fail`, the
   acceptance item it threatens (required when blocking), and the concrete fix. A dimension
   checked clean gets one `pass` row with its line range. Unclear intent → a finding
   `assumption: … — what would settle it`, blocking if an acceptance item turns on it.
   Scope finding: a changed behaviour no spec item asks for, or one the spec puts out of
   scope — quote the spec line; blocking if the spec explicitly excludes it, major otherwise.
   **Origin.** Every finding carries `introduced` or `pre-existing`. introduced = on lines the
   diff adds or changes, or made reachable by it; pre-existing = present at base, checked with
   `git blame` or `git show <base>:<file>`. The label is informational: G4 severity rules are
   unchanged and a pre-existing finding is rated by the same rubric.
   **Guard drop.** Before recording a candidate, look for an existing guard: a type or schema
   check, upstream validation, a failing test, a lint rule or hook, a DB constraint. If one
   already blocks it, drop the candidate and note `dropped: <defect> — guarded by <file:line>`.
   A guard that cannot be cited is not a guard.
1. **I1 Pin the requirement.** List the behaviours, the acceptance items and the error
   cases. Ambiguity → write the assumption into the handoff. *Leaves:* case list +
   assumptions (handoff / notes).
2. **I2 Cases first.** Derive cases with expected results (`develop:test-master` reference
   mode) and write the test file FIRST, before any implementation file — even when no test
   runner is available here; the test file is still the first artifact. Where a runner
   applies, run them and watch them fail for the predicted reason
   (`develop:test-driven-development`); otherwise leave the RED proof to the test stage.
   *Leaves:* test file path + test names, RED output (or "not run").
3. **I3 Structure.** Decide the file/module and the public surface — only what the
   requirement names is exported; one responsibility per module. *Leaves:* paths + exported
   symbols.

## Output Template

Used when no caller fixes the output shape (inside a contract, Process G5 / the implement
stage note apply instead).

**Gate / review**

| ID | file:line | Dimension | Severity | Origin | Verdict | Threatens | Fix |
|----|-----------|-----------|----------|--------|---------|-----------|-----|
| F1 | path:line | errors | blocking | introduced | fail | A2 … | … |
| P1 | path:start-end | names | — | — | pass | — | — |

Verdict: PASS | FAIL — `<n>` blocking (`<ids>`); assumptions: `<list or none>`.

**Implement**

| # | Step | What to do | Leaves in tree (path / symbol / test) | Check |
|---|------|------------|----------------------------------------|-------|
| I1 | Pin requirement | … | … | every acceptance item has a case |

Then: files changed, test command → output.
