# Loop and hypotheses — full text

Full base text of the blocks shortened in `SKILL.md`.

## Standing Mandates, 1

- NEVER propose a cause or edit code before one repro command has been run and gone red on the user's exact symptom.
  Reading code first anchors on whatever looks wrong; a `FIXME: off by one?` over correct code is the classic trap,
  and "fixing" it ships a second bug while the first stays. (mattpocock `diagnosing-bugs`: "jumping straight to a
  hypothesis is the exact failure this skill prevents.")

## Process 1 — Build the loop

1. **Build the loop.** Find one command that drives the real code path and asserts the user's symptom. Try in order:
   failing test at the nearest seam → script against the running app (curl, CLI with a fixture input) → replay a
   captured payload → throwaway harness around the one function → loop the trigger N× for non-deterministic bugs →
   `git bisect run` when it worked at a known commit. Done when the command is:
   - **red-capable** — fails on *this* symptom, not "runs without error";
   - **already run once**, invocation and (redacted) output shown;
   - **deterministic**, or a pinned reproduction rate high enough to debug against (raise it: repeat, parallelise, narrow timing);
   - **fast** (seconds) and **unattended**.
   Cannot build one → stop. List what you tried and ask one line: access to the reproducing environment, a redacted
   artifact (log, HAR, payload), or permission for temporary instrumentation. No hypotheses without the loop.

## Process 2 and 4

2. **Reproduce and minimise.** Confirm the red is the user's failure, not a neighbour. Cut inputs, config, callers, and
   steps one at a time, re-running after each cut. Stop when every remaining element is load-bearing.

4. **Probe.** One variable per probe, each mapped to one prediction. Debugger or a tagged log at the boundary that
   separates two hypotheses; never "log everything". Record each result as falsified / supported.

## Standing Mandates, 2

- NEVER show a secret in a command or output — write `<REDACTED>`; build loops against env vars. Commands and output
  end up in transcripts and commit messages.

## Stop rule

**Stop rule.** Two rounds in which every hypothesis is falsified (three failed fixes count as a round) → stop. Report
what was ruled out and why the loop or the architecture is now the suspect; do not start a third round of guesses.

## Process 3 — Hypothesise

3. **Hypothesise.** Rank hypotheses — usually 3–5, never padded — each with a prediction:
   "If X is the cause, changing Y makes the symptom vanish." No prediction, no hypothesis. Recent changes
   (`git log -p` over the touched files) are a source. Show the ranked list before testing; the user may re-rank it.

## Process 5 — Fix and lock

5. **Fix and lock.** Write the regression test before the fix, at a seam that exercises the real call pattern (the
   multi-caller chain if that is what fails). No such seam → report that as a finding; do not fake one with a shallow
   test. Apply the smallest fix; the loop and the test go green; re-run the original, un-minimised scenario.

## Process 6 — Clean up

6. **Clean up.** `grep -rn "DEBUG-"` returns nothing; throwaway harnesses deleted; the confirmed hypothesis goes into
   the commit message. Recount the hypothesis table and the cleanup line; fix the output if either differs.
