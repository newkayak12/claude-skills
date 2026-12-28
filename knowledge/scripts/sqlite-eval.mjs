// Competency-question eval, baseline comparison and the fusion-weight sweep.
import { existsSync, readFileSync } from 'node:fs';
import { findKnowledgeRoot } from './knowledge-paths.mjs';
import { searchIndex } from './sqlite-backend.mjs';
import { resolveDbPath } from './sqlite-db.mjs';
import { DEFAULT_HOLDOUT_RATIO, artifactPath, asStrings, readJsonl } from './sqlite-index.mjs';

function requiredNoteRanks(results, requiredNoteIds) {
  // A required note counts as retrieved when its own record ranks, or when one
  // of its chunks does: both carry note_id, and either answers the question.
  const ranksByNoteId = new Map();
  const aliasRanks = new Map();
  results.forEach((result, index) => {
    const noteId = result.note_id || (result.kind === 'note' ? result.id : null);
    if (noteId && !ranksByNoteId.has(noteId)) ranksByNoteId.set(noteId, index + 1);
    for (const alias of result.aliases_of ?? []) {
      if (!aliasRanks.has(alias.note_id)) aliasRanks.set(alias.note_id, index + 1);
    }
  });
  // An alias rank says where a missing note is folded; it never enters a score.
  return requiredNoteIds.map((noteId) => {
    const rank = ranksByNoteId.get(noteId) ?? null;
    return rank === null && aliasRanks.has(noteId)
      ? { note_id: noteId, rank, alias_rank: aliasRanks.get(noteId) }
      : { note_id: noteId, rank };
  });
}

// A question set that is entirely tuned against is no longer a measurement.
// The bucket is derived from the question id alone, so dev and holdout stay the
// same across runs, machines, and reorderings of questions.jsonl without any
// side file to keep in sync — and a question can never drift between splits
// while vocabulary is being repaired against the dev half.
function splitBucket(questionId) {
  let hash = 2166136261;
  for (let index = 0; index < questionId.length; index += 1) {
    hash ^= questionId.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  // Finalize with an avalanche mix. Without it, ids that differ only in their
  // last characters — question-1 … question-94 — differ only in the low bits
  // FNV touched last, and taking the high bits as the bucket drops the whole
  // set into one split.
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 2246822507);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 3266489909);
  hash ^= hash >>> 16;
  return (hash >>> 0) / 4294967296;
}

function bridgeFieldsByNoteId(root) {
  const catalogPath = artifactPath(root, 'catalog');
  const byNoteId = new Map();
  if (!existsSync(catalogPath)) return byNoteId;
  for (const record of readJsonl(catalogPath)) {
    const id = String(record.id || '').trim();
    if (!id) continue;
    byNoteId.set(id, {
      domain: record.domain ?? null,
      aliases: asStrings(record.aliases).length,
      user_terms: asStrings(record.user_terms).length,
      source_symbols: asStrings(record.source_symbols).length,
    });
  }
  return byNoteId;
}

// Ranks the notes that eval could not retrieve by how many questions they block,
// and states which lookup-vocabulary fields those notes are missing. This turns
// "recall is 0.71" into a specific next edit; a note absent from the catalog is
// an extraction gap, not a vocabulary one, and is reported as such.
function repairTargets(questions, bridges) {
  const targets = new Map();
  const unfolded = new Set(); // notes missed at least once without even an alias
  for (const question of questions) {
    for (const required of question.required_notes) {
      if (required.rank !== null) continue;
      if (required.alias_rank === undefined) unfolded.add(required.note_id);
      const existing = targets.get(required.note_id) ?? {
        note_id: required.note_id,
        in_catalog: bridges.has(required.note_id),
        ...(bridges.get(required.note_id) ?? { domain: null, aliases: 0, user_terms: 0, source_symbols: 0 }),
        blocked_questions: [],
      };
      existing.blocked_questions.push(question.question_id);
      targets.set(required.note_id, existing);
    }
  }
  return [...targets.values()]
    .map((target) => ({
      ...target,
      gap: target.in_catalog
        ? (target.user_terms + target.source_symbols + target.aliases === 0 ? 'no-lookup-vocabulary' : 'ranking')
        : 'missing-note',
    }))
    // Hidden behind its duplicate every time: there is nothing to edit in the note.
    .map((target) => (unfolded.has(target.note_id) ? target : { ...target, gap: 'folded-duplicate' }))
    .sort((a, b) => b.blocked_questions.length - a.blocked_questions.length
      || a.note_id.localeCompare(b.note_id));
}

// A single recall number hides the trade: a vocabulary edit that lifts three
// questions and sinks two reads as progress. Comparing per question against a
// saved run makes the sunk ones the decision, which is the only safe rule when
// the question set is small enough that one question moves recall by points.
function foundCount(question) {
  return Array.isArray(question.required_notes)
    ? question.required_notes.filter((item) => item.rank !== null && item.rank !== undefined).length
    : null;
}

function compareQuestionSets(questions, priorQuestions) {
  const before = new Map((priorQuestions ?? []).map((item) => [item.question_id, item]));
  const improvements = [];
  const regressions = [];
  let compared = 0;
  for (const question of questions) {
    const prior = before.get(question.question_id);
    if (!prior) continue;
    compared += 1;
    const priorRank = prior.first_rank ?? null;
    const rank = question.first_rank ?? null;
    // A question that needs several notes can lose one while its hit stays false
    // and its first rank stays put, so the retrieved count is compared too. A
    // baseline written before required_notes existed has no count to compare.
    const priorFound = foundCount(prior);
    const found = foundCount(question);
    const move = {
      question_id: question.question_id,
      first_rank_before: priorRank,
      first_rank_after: rank,
      hit_before: prior.hit === true,
      hit_after: question.hit === true,
      found_before: priorFound,
      found_after: found,
    };
    const fewer = priorFound !== null && found !== null && found < priorFound;
    const more = priorFound !== null && found !== null && found > priorFound;
    if (prior.hit === true && question.hit !== true) regressions.push(move);
    else if (fewer) regressions.push(move);
    else if (priorRank !== null && (rank === null || rank > priorRank)) regressions.push(move);
    else if (prior.hit !== true && question.hit === true) improvements.push(move);
    else if (more) improvements.push(move);
    else if (rank !== null && (priorRank === null || rank < priorRank)) improvements.push(move);
  }
  return {
    compared,
    unmatched: questions.length - compared,
    improvements,
    regressions,
    verdict: regressions.length ? 'regressed' : improvements.length ? 'improved' : 'unchanged',
  };
}

// Depth, split, and holdout ratio change what is being measured: a k=50
// baseline against a k=1 run regresses by construction, and a different ratio
// moves questions between dev and holdout. Those block the verdict. Provider,
// fusion, and reranker changes are the experiments the loop exists to judge, so
// they are named rather than refused. A field the baseline predates is skipped.
const BASELINE_MUST_MATCH = ['k', 'split', 'holdout_ratio'];
const BASELINE_NAMED = ['fusion_weights', 'reranker', 'embedding'];
// Present only when set, so a side without one ran the default.
const BASELINE_NAMED_WHEN_SET = ['span', 'trigram_share', 'calibration'];

function baselineFieldDiffs(fields, current, prior) {
  return fields
    .filter((field) => (field in prior || BASELINE_NAMED_WHEN_SET.includes(field)) && JSON.stringify(prior[field] ?? null) !== JSON.stringify(current[field] ?? null))
    .map((field) => ({ field, baseline: prior[field] ?? null, current: current[field] ?? null }));
}

function compareToBaseline(questions, baselinePath, conditions = {}) {
  const raw = JSON.parse(readFileSync(baselinePath, 'utf8'));
  const compared = compareQuestionSets(questions, raw.questions);
  const mismatches = baselineFieldDiffs(BASELINE_MUST_MATCH, conditions, raw);
  return {
    path: baselinePath,
    ...compared,
    verdict: mismatches.length ? 'incomparable' : compared.verdict,
    mismatches,
    differences: baselineFieldDiffs([...BASELINE_NAMED, ...BASELINE_NAMED_WHEN_SET], conditions, raw),
  };
}

async function evalQuestions(inputRoot, options = {}) {
  const root = findKnowledgeRoot(inputRoot);
  const questionsPath = artifactPath(root, 'questions');
  if (!existsSync(questionsPath)) {
    throw new Error(`No competency questions found at ${questionsPath}. Declare them before running eval.`);
  }
  const k = Math.min(50, Math.max(1, Number(options.k) || 10));
  const split = options.split || 'all';
  const holdoutRatio = Number.isFinite(options.holdout) ? options.holdout : DEFAULT_HOLDOUT_RATIO;
  const records = readJsonl(questionsPath);
  const bridges = bridgeFieldsByNoteId(root);

  const questions = [];
  let requiredTotal = 0;
  let requiredFound = 0;
  let reciprocalSum = 0;
  let skipped = 0;
  let fusionUsed = null;
  let embeddingUsed = null;
  let setUsed = {};
  let rerankApplied = 0;
  let rerankError = null;
  for (const [index, record] of records.entries()) {
    const id = String(record.id || '').trim();
    const question = String(record.question || '').trim();
    if (!id) throw new Error(`${questionsPath}:${index + 1}: missing id`);
    if (!question) throw new Error(`${questionsPath}:${index + 1}: missing question`);
    const bucket = splitBucket(id) < holdoutRatio ? 'holdout' : 'dev';
    if (split !== 'all' && bucket !== split) {
      skipped += 1;
      continue;
    }
    const requiredNoteIds = asStrings(record.required_note_ids);
    const found = await searchIndex(root, question, { ...options, limit: k });
    fusionUsed = found.fusion_weights;
    setUsed = {
      ...(found.span_options ? { span: found.span_options } : {}),
      ...(found.trigram_share === undefined ? {} : { trigram_share: found.trigram_share }),
      ...(found.calibration ? { calibration: found.calibration } : {}),
    };
    embeddingUsed = { provider: found.embedding_provider, model: found.embedding_model, prompt: found.embedding_prompt };
    if (found.reranked) rerankApplied += 1;
    if (found.rerank_error && !rerankError) rerankError = found.rerank_error;
    const required = requiredNoteRanks(found.results, requiredNoteIds);
    const ranks = required.map((item) => item.rank).filter((rank) => rank !== null);
    const firstRank = ranks.length ? Math.min(...ranks) : null;
    requiredTotal += required.length;
    requiredFound += ranks.length;
    reciprocalSum += firstRank === null ? 0 : 1 / firstRank;
    questions.push({
      question_id: id,
      question,
      kind: record.kind ?? null,
      split: bucket,
      required_notes: required,
      hit: required.length > 0 && ranks.length === required.length,
      first_rank: firstRank,
      distinct_notes: found.distinct_notes,
      retrieval: found.retrieval,
      results_returned: found.results.length,
      evidence_weak: found.evidence?.weak ?? null,
    });
  }

  const conditions = {
    k,
    split,
    holdout_ratio: holdoutRatio,
    fusion_weights: fusionUsed,
    ...setUsed,
    // A run scored with a reranker attached is not comparable to one without,
    // so the baseline comparison has to be able to see which it was.
    reranker: options.rerankerUrl
      ? { model: options.rerankerModel || null, depth: options.rerankDepth ?? null, applied: rerankApplied, error: rerankError }
      : null,
    embedding: embeddingUsed,
  };
  return {
    root,
    database: resolveDbPath(root, options.db),
    questions_path: questionsPath,
    kind: options.kind || null,
    ...conditions,
    evaluated: questions.length,
    skipped_by_split: skipped,
    total: questions.length,
    hits: questions.filter((item) => item.hit).length,
    required_note_ids: requiredTotal,
    required_note_ids_found: requiredFound,
    recall_at_k: requiredTotal ? Number((requiredFound / requiredTotal).toFixed(6)) : 0,
    mean_distinct_notes: questions.length
      ? Number((questions.reduce((sum, item) => sum + item.distinct_notes, 0) / questions.length).toFixed(2))
      : 0,
    mrr: questions.length ? Number((reciprocalSum / questions.length).toFixed(6)) : 0,
    repair_targets: repairTargets(questions, bridges),
    baseline: options.baseline ? compareToBaseline(questions, options.baseline, conditions) : null,
    questions,
  };
}

// A sweep is not three eval runs pasted together: the question set, the split,
// and the index are identical across weights, so the only honest comparison is
// per question against the first weight in the list. The query vectors are
// shared, so the extra weights cost SQL and arithmetic, not embeddings.
async function sweepFusionWeights(inputRoot, options = {}) {
  const weights = options.sweep;
  const cache = new Map();
  const runs = [];
  for (const lexicalWeight of weights) {
    runs.push(await evalQuestions(inputRoot, {
      ...options,
      sweep: null,
      baseline: null,
      lexicalWeight,
      embeddingCache: cache,
    }));
  }

  const [reference] = runs;
  const points = runs.map((run, index) => ({
    lexical_weight: run.fusion_weights?.lexical ?? weights[index],
    semantic_weight: run.fusion_weights?.semantic ?? null,
    hits: run.hits,
    recall_at_k: run.recall_at_k,
    mrr: run.mrr,
    ...(index === 0
      ? { reference: true }
      : compareQuestionSets(run.questions, reference.questions)),
  }));

  // Rank by hits, then MRR — a tie on answered questions is broken by how high
  // the first correct answer sits.
  const best = [...points].sort((left, right) => right.hits - left.hits || right.mrr - left.mrr)[0];
  const pValue = best.reference ? null : signTestPValue(best.improvements.length, best.regressions.length);
  return {
    root: reference.root,
    database: reference.database,
    questions_path: reference.questions_path,
    k: reference.k,
    split: reference.split,
    holdout_ratio: reference.holdout_ratio,
    evaluated: reference.evaluated,
    embedding_queries_cached: cache.size,
    sweep: points,
    best_lexical_weight: best.lexical_weight,
    p_value: pValue,
    // A sweep that names a winner it cannot separate from the reference is a
    // tie, and reporting it as a win is how a guess becomes a default. "Differs"
    // is not "separable": one question out of sixty moving is noise, so the
    // winner's per-question moves against the reference must pass a paired
    // sign test. The winner is still picked on the same questions, so this is
    // a floor, not a guarantee — confirm on the holdout once.
    decisive: pValue !== null && pValue < DECISIVE_P,
  };
}

const DECISIVE_P = 0.05;

// Exact two-sided sign test: under "no difference" each moved question is a
// fair coin. Questions that did not move carry no information and are dropped.
function signTestPValue(wins, losses) {
  const n = wins + losses;
  if (!n) return null;
  const tail = Math.min(wins, losses);
  let probability = 0;
  let term = 0.5 ** n;
  for (let index = 0; index <= tail; index += 1) {
    if (index > 0) term = term * (n - index + 1) / index;
    probability += term;
  }
  return Math.min(1, Number((2 * probability).toFixed(6)));
}

export { compareToBaseline, evalQuestions, splitBucket, sweepFusionWeights };
