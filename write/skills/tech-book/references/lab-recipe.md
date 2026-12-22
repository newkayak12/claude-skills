# Lab recipe — running a chapter's labs

For the stage-4 fact check, the stage-5 reviser, the closure re-check, and stage 6b. Book values (engine, image tag,
version) come from `brief.md`, never from this file.

- **NEVER run `docker * prune`, `docker system …`, or any host-wide cleanup. Copy this line into every subagent brief.**
  A reader check once ran `docker volume prune -f` and deleted 7.98 GB of volumes it did not own.
- Lab dir `$HOME/<slug>-chNN-<role>-rK/` (role: fact, reader, reviser, closure, 6b) — not `/tmp`: snap docker cannot
  mount it; when the book dir is not under `/tmp`, `<book dir>/labs/<slug>-chNN-<role>-rK/` works. Tear down by the same exact path. `export COMPOSE_PROJECT_NAME=<slug>-chNN-<role>-rK` (lowercase letters, digits, `-`); every container,
  volume, and network carries that name.
- Every lab script runs `trap … EXIT` that removes its own containers, volumes and networks by exact name; every name starts with the `<slug>-chNN-` prefix. At the end, `docker ps -a --filter name=<slug>-` lists 0.
- No host port publish (`-p N:N`, `--publish`, `ports:`); connect through `docker exec` / `docker compose exec`. Two
  runners on one fixed port collided.
- Labs without containers keep the same dir, naming, and exact-name teardown for every process and file they create.
- Start from N-1's `artifacts/chNN-1/rebuild-end-state.sh` in an empty chapter artifact dir; a stale `artifacts/chNN/`
  from an earlier round is deleted first. Chapter 1 starts from an empty chapter artifact dir (no N-1 script).
- `rebuild-end-state.sh` and the body code disagree: body wins (printed code + output are the reference); the script adapts to the reader's commands, names included (the runner substitutes its own lab name for the reader-facing name printed in `## 부록: 실습 준비`); fix the script to match and re-run the chain.
- Run each block by the method the text gives the reader — interactive or piped, as printed — and say which. Record
  command, exit code, and observed output beside the printed output; printed ≠ observed is 🔴. Body statements are run by
  the method printed in `## 부록: 실습 준비`, and the fact check also runs the printed 부록 way back and compares its result with the script's `장 끝 상태`; shell wrappers (`docker exec … mysql -e`) live there only, never in the body.
- Helper scripts and labs record the full output; the body may leave columns out, never one a judgment or the final task needs (e.g. `possible_keys`). A schema filter (`WHERE table_schema = …`) is required on every `information_schema` / `performance_schema` / system-table query.
- Any lab, code, or output change → re-run the whole chain in one script from the rebuild script, not only the changed
  block.
- Teardown only by exact name: `docker compose -p <name> down -v`, `docker rm -fv <name>`, `rm -rf $HOME/<name>/`.
  List what carries that name first; touch nothing else.
- Official docs unreachable = any fetch failure (timeout, 403, empty page); record URL and error in the review file,
  then apply the archive rule of SKILL.md stage 4.
- Theory with no official docs (an algorithm, a paper's model): cite a named textbook edition + section, else
  `[확인 필요]`.
