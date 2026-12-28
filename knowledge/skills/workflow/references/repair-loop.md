# Retrieval Repair Loop

Detail for Phases B-E of `knowledge:workflow`; the lever table and stop conditions are in
[SKILL.md](../SKILL.md#process). This is a measurement loop, not an editing loop: the danger is not
a failed question, it is a fix that scores well because it was tuned against the same questions
used to judge it.

If `CLAUDE_PLUGIN_ROOT` is unavailable, resolve `../../../scripts/sqlite-knowledge.mjs` from this file.

## Phase B — Split and baseline (once)

`eval --split holdout` scores the reserved share of the question set (35% by default,
`--holdout`); `--split dev` scores the rest. Buckets are derived from each question id, so they are
stable across runs and cannot drift while vocabulary is being edited. Record the holdout number
first — a holdout measured after the repair proves nothing — then repair against `dev` only.

```bash
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/sqlite-knowledge.mjs" eval \
  --root <vault> --k 10 --split holdout          # record this number, then leave it alone
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/sqlite-knowledge.mjs" eval \
  --root <vault> --k 10 --split dev > /tmp/round-0.json
```

Record the reranker ceiling once too, before attaching any reranker. A cross-encoder can only
reorder what retrieval already returned, so its maximum gain is `recall@50 − recall@10` for every
note that is not a relation participant (a reranker that lifts a relation note into the top eight
also appends its sides from any depth). Score `eval --k 10` and `eval --k 50` on the same index:
required notes missing at both depths are a retrieval or catalog problem that no reranker can fix.
When the headroom is real and the user has an endpoint, pass `--reranker-url` and re-score — and
record in the report that the run had a reranker attached, because it is not comparable to one
without.

## Phase C — Diagnose

Read, in this order: `repair_targets`, the per-`kind` hit breakdown, then
`relation_participant_evicted_ids` on any comparison question that lost a sibling note. Read
`repair_targets` before proposing an edit.

Each `repair_targets` entry names an unretrieved required note, how many questions it blocks, and
its `gap`: `missing-note` means the note is absent from the catalog and this is an extraction job
for `knowledge:base-builder`; `no-lookup-vocabulary` means the note carries no aliases, user terms,
or source symbols; `ranking` means the vocabulary exists and something else is outranking it. Start
with the note blocking the most questions, not the note that is easiest to edit.

**Alias leads for a `no-lookup-vocabulary` or `ranking` gap.** Run `suggest-aliases`. It reads
`_knowledge/question-results.jsonl`, not `eval` output, and writes the words missed non-holdout
questions used that the required note does not contain to `_knowledge/alias-suggestions.jsonl`.
Nothing is applied. The candidates are leads: a person keeps one only after finding it in the
source, meaning the material behind the note (its `source_refs`), not the note itself, and adds what
is kept for one note to its catalog `aliases` as this round's one change. Phase E still applies: a
`dev` regression reverts the change. A `dev` gain is not evidence, because the candidates come from
`dev` question wording; only the holdout, scored once after `dev` is stable, shows the effect. Pass
the same `--holdout` as `eval`.

```bash
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/sqlite-knowledge.mjs" suggest-aliases --root <vault>
```

When a comparison question retrieves its relation note but none of the sides, check the relation
record's `participants` before touching vocabulary: search pulls declared participants in on its
own, so an undeclared side is a catalog defect, not a lookup one.

Re-indexing between rounds is cheap: an unchanged document reuses its stored embedding, so a round
that edits two notes re-embeds two documents. `embeddings_computed` far above the number of edited
notes means the cache was rejected — usually because the provider or model changed, which makes the
round a provider change, not a corpus one.
An index also installs the pinned sqlite-vector extension when it is missing (one warning line
on failure and the JavaScript path, retried on the next index; `KNOWLEDGE_SQLITE_VECTOR=off` skips it).

## Phase D — One change

Apply exactly one, then re-index and re-score against the saved run. A batch of edits cannot be
attributed or reverted. Ground every added term in the source, never in the question set — copying
a question's words into a note is test-set leakage that scores well and retrieves nothing new. See
the vocabulary-bridge repair rules in
[answerability-contract.md](../../base-builder/references/answerability-contract.md#repairing-bridges-after-a-failed-lookup).

**Sweep the fusion split before accepting a semantic provider's losses.** With a real embedding the
default is `semantic 0.7 / lexical 0.3`, which is a guess. Questions that quote an exact screen
label back at the index are the ones it loses: meaning similarity dilutes an exact term match.
`eval --sweep 0.3,0.4,0.5` scores every weight in one pass without re-indexing, comparing each
against the first weight per question. Judge a sweep on the whole question set, not on the label
questions that motivated it, and treat `decisive: false` as a tie — adopting a winner that cannot
be separated from the reference is how a guess becomes a default. `decisive` needs the winner's
per-question moves to pass a paired sign test (`p_value` < 0.05), and even then the winner was
picked on the same questions: confirm it on the holdout before changing a default.

## Phase E — Re-measure

```bash
# after the one change, index again, then score against the saved run
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/sqlite-knowledge.mjs" eval \
  --root <vault> --k 10 --split dev --baseline /tmp/round-N.json
# fusion sweep — one pass, no re-index, shared query embeddings
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/sqlite-knowledge.mjs" eval \
  --root <vault> --split dev --k 10 --sweep 0.3,0.4,0.5
```

The `baseline` block reports `improvements`, `regressions`, and a `verdict`. A multi-note question
that retrieves fewer required notes than before is a regression even while it still fails
(`found_before` / `found_after`). `verdict: incomparable` means the baseline was scored at a
different `k`, split, or holdout ratio — re-score the baseline under the same conditions rather
than reading the moves; `differences` names provider, fusion, and reranker changes, which are
comparable experiments.

**Corpus and vocabulary edits: revert on any regression**, even when `recall_at_k` rose.
Competency sets are small enough that one question moves recall by several points, so an aggregate
gain routinely hides a question that stopped working; `regressions` names it. This rule scopes to
vocabulary and catalog edits at a fixed engine and provider, where a regression means the edit broke
something. **Engine, provider, and reranker changes are judged differently**: they move every
question at once, so weigh net movement and holdout together and name the regressions instead of
reverting on their existence.

Only after `dev` is stable, score `--split holdout` once and report both numbers. A holdout that did
not move means the repair generalized to nothing — report that plainly instead of citing the dev
gain.

Retrieval scores say nothing about the answers written from those notes, so once retrieval is
settled, or when answers cite wrong notes or claim more than their notes say, save one JSON line per
answered question and run `answer-eval`. Fields: `question_id` (from `_knowledge/questions.jsonl`),
`answer`, `cited_paths` (array), and optional `coverage` (`complete`, `partial`, `unanswerable`;
reported as `unstated` when missing). `answer` is the answer prose only, without a source list: a
titled source line is scored as a claim, and a bracketed 1-3 digit number such as `[99]` is read as
a citation marker and not checked. Citation recall and precision follow
[answerability-contract.md](../../base-builder/references/answerability-contract.md); read recall
together with precision, since either alone can be raised by citing more or less. Faithfulness is
word overlap against the best single cited note, not understanding, so a sentence joining several
notes may be rejected. Adding `--judge <claude-model>` also has Claude check the sentences, which
sends answer and note text to Claude. A failed `--judge` call still prints the JSON but exits 1.

```bash
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/answer-eval.mjs" \
  --root <vault> --answers <answers.jsonl>
```
