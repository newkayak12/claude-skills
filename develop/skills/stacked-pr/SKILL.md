---
name: stacked-pr
effort: high
description: >-
  Use when a branch's commits should become stacked PRs, each one Issue's size, opened with gh. Not for review (clean-code).
  Triggers: "스택 PR로 쪼개줘", "PR 리뷰 단위로 나눠줘", "split into stacked PRs".
scenarios:
  - "Split my feature branch into stacked PRs reviewers can take one at a time"
  - "This branch has 14 mixed commits — turn it into a PR chain by layer"
  - "이 브랜치 커밋들 리뷰하기 좋게 스택 PR로 나눠줘"
  - "한 PR에 다 몰려 있어, 이슈 하나 크기로 쪼개서 gh로 올려줘"
compatibility:
  recommended:
    - think-tool
  remote_mcp_note: >-
    think-tool이 있으면 PR 단위 경계를 정할 때 관점과 의존 순서를 더 꼼꼼히 따질 수 있습니다.
    Claude 설정 → MCP Servers에서 remote SSE 엔드포인트를 추가하세요.
---
## Standing Mandates

- NEVER rewrite, rebase or force-push the original branch. Run `git branch backup/<branch>-<yyyymmdd> <orig>` first and
  build the units on new branches. The original is the only copy the author trusts, and reviewers may already have it.
- NEVER push a branch or create a PR before the user approves the shown plan (units, titles, files, order). A pushed
  stack is public and notifies people. Headless or no reply: stop at the plan and drafts.
- NEVER call a unit done unless the project's own check ran on that branch alone and passed (command + result). A PR that
  does not build alone cannot be reviewed or merged alone.
- NEVER invent a card key. Take it from the branch name or commit subjects; none found -> a feature-revealing title.
- NEVER cut by reflex: one PR per commit, one giant PR, or a split by file type. Commits record the author's
  working order; reviewers need a reading order.

Goal: units listed with files, check result per unit, original SHA unchanged, top tree equal to the original, stopped at approval.

# Stacked PR

Turns one branch into a chain of PRs, each one Issue's worth, one viewpoint, building on the one below.

**Not for** reviewing what a change says (`develop:clean-code`), writing the Issues or tickets themselves
(`write:plans`), or polishing one PR body's prose (`write:writer-verification`).

## Process

1. **Read the branch.** Record the original HEAD SHA as `<orig>`. `<default>` = `git symbolic-ref -q --short refs/remotes/origin/HEAD`
   if set, else whichever of main/master exists locally, else ask. Base = `git merge-base <default> <orig>`. Working tree not
   clean (`git status --porcelain` non-empty) or no commits ahead of base -> stop and report; never stash, discard or commit
   the user's changes. Run `git log --oneline base..<orig>` and `git diff --stat base..<orig>`. Find the project check (build/test command from
   package.json, build.gradle, Makefile or the CI file); none found -> `[확인 필요: check command]` and stop before step 3.
   Find the card key (`[A-Z][A-Z0-9]+-\d+`) in the branch name, then commit subjects; record where it came from.
2. **Judge units from the diff**, per situation, not a fixed recipe and not by commit boundary. Each rule is a check:
   - one viewpoint: a reviewer reads the unit with one question in mind;
   - one Issue's worth: not trivially small, not "everything";
   - tests travel with the code they test;
   - a tiny piece merges into a neighbour;
   - an oversized piece splits by feature;
   - dependency order: each PR builds on the one below, never on one above.

   Example only (hexagonal): domain (Entity, VO) -> service layer (Service, input port/UseCase, output port) -> output
   adapters (Repository/Client implementing the output port) -> Controller using the input port. It is one possible cut;
   a different codebase gets a different cut. A commit touching several units is split by file
   (`git checkout <orig> -- <paths>`), never by rebasing the original. A file shared by units: the lower unit gets an
   intermediate version written with Edit (only what it needs), the upper unit brings the final one from `<orig>`; no clean
   intermediate -> keep the file whole in the lower unit and say so in the plan.
3. **Back up and rebuild.** `git branch backup/<branch>-<yyyymmdd> <orig>`. For unit i, branch `<branch>-<i>-<slug>` from
   unit i-1 (unit 1 from base), bring in that unit's files from the original HEAD, commit naming the unit (a file deleted on the original: `git rm`, not checkout). Then
   `git diff <orig> <top-unit-branch>` must be empty; anything else means a file was lost or added, fix before moving on.
4. **Check each unit alone.** Run the project check on each unit branch; record command, pass/fail, test count. Failure
   -> move the boundary: the failing unit usually needs a file from the unit above; MOVE that file (its minimal part) down
   into the failing unit, or merge the two units if that file is the upper unit's core. Rebuild the branches above from it,
   re-check them and rerun the step 3 tree check. At most 2 moves per unit, then merge it into its neighbour and say so in the plan.
5. **Draft PRs.** Write drafts outside the repo (`$TMPDIR/stacked-pr-<branch with / as ->/<n>.md`), never in the tree. Draft files hold the body only; the title goes in `--title`: `<CARD-KEY> - <summary>` when a key exists, else a title that reveals the feature. Body by
   viewpoint, naming its focus:
   - domain: invariants and rules;
   - service: use-case flow and transactions;
   - adapters: external integration and errors;
   - controller: API contract.

   Every body carries the stack position `n/m`, links to the PR below and above (placeholders until numbers exist),
   review points, and the tests in this unit. A cut that is not hexagonal names its own viewpoints the same way.
6. **Show the plan and stop.** Run `git checkout <orig>` so the user is left on their branch. Pick the stacking method now with `gh extension list | grep -q gh-stack` (read-only, allowed before approval).
   Print the Output Template and the final summary line, and ask for approval. No reply, or headless: the run ends here
   and opens nothing.
7. **Open the stack, after approval only.** Use the method picked at step 6.
   - Push each unit (checking it out only if needed): `git push -u <remote> <unit>`; `<remote>` is `origin` unless the project says otherwise.
   - Create PRs bottom-up: `gh pr create --base <previous unit branch> --head <unit> --title "<drafted title>" --body-file <draft>`
     (unit 1 uses the default branch's local name as `--base`, without the `origin/` prefix).
   - gh-stack installed: then `gh stack link <pr1> ... <prm>` to register the stack over the PRs just made. Not
     installed: the `--base` chain alone is the stack.
   - Fill the neighbour links: replace the placeholders with the real PR numbers, then `gh pr edit <n> --body-file <draft>`.
   - Do not use `gh stack submit --auto`: it generates titles and would overwrite the drafted ones.

   Report each PR URL, then `git checkout <orig>` again.

Bound: a failed push or `gh` call is reported with its message, not retried around.

## Output Template

```
## Stacked PR plan — <branch> -> <base>   (<m> units from <k> commits)
Original: <branch> @ <sha> (unchanged) · Backup: backup/<branch>-<yyyymmdd>
Card key: <KEY> (from <branch name|commit abc123>) | none — titles describe the feature
Check: `<command>`

| n/m | Branch | Title | Viewpoint | Files | Check |
|-----|--------|-------|-----------|-------|-------|
| 1/4 | <branch>-1-<slug> | SHOP-123 - <summary> | domain | 3 | pass (12 tests) |
<!-- Viewpoint: domain|service|adapters|controller; Files: count of files in the unit; Check: pass + test count -->

Boundary moves: <unit — why> | none   ·   Tree check: top == original (empty git diff)
Stacking: gh stack link | gh pr create --base chain

### PR 1/4 — <title>
<body draft: viewpoint focus, review points, tests in this unit, below/above links>

Approve to push and open <m> PRs? (nothing pushed yet)
```

The final summary line, printed at the approval stop: `<m> units · <p> pass · <f> boundary moves · original SHA unchanged`.

## What Claude Does / What You Do

| Claude | You |
|--------|-----|
| Reads the diff, judges units and viewpoints | Name the base if it is not the default; confirm or move unit boundaries |
| Backs up, rebuilds units on new branches, runs the check per unit | Supply the check command when the repo does not show one |
| Drafts titles and bodies with the card key's source shown | Give the card key when none is in the branch or commits |
| Opens the chain only after approval | Approve before anything is pushed; review and merge bottom-up |

## Related Skills

- `develop:clean-code` — review each PR once the stack exists.
- `write:plans` — write the Issues or tickets a unit maps to.
- `write:writer-verification` — polish a PR body's prose.
- `develop:clean-architecture` — when the layer cut itself is in doubt.
