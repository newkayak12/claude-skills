import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fixture, jsonl, seed, write } from './fixtures/engine-kit.mjs';
import { buildIndex, evalQuestions, indexStatus, parseArgs, sweepFusionWeights } from './sqlite-knowledge.mjs';

test('scores every fusion weight in one pass and refuses to call a tie a winner', async () => fixture(async (root) => {
  assert.deepEqual(parseArgs(['eval', '--sweep', '0.3,0.5']).sweep, [0.3, 0.5]);
  assert.throws(() => parseArgs(['eval', '--sweep', '0.3,2']), /--sweep/);
  assert.throws(() => parseArgs(['eval', '--sweep', '']), /--sweep/);

  seed(root);
  write(join(root, '_knowledge', 'questions.jsonl'), jsonl([
    { id: 'payment-retry-policy', question: '결제 승인 재시도', required_note_ids: ['payments'] },
    { id: 'shipping-status', question: '배송 추적 상태', required_note_ids: ['shipping'] },
  ]));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const swept = await sweepFusionWeights(root, { k: 5, sweep: [1, 0.5, 0] });
  assert.equal(swept.sweep.length, 3);
  assert.deepEqual(swept.sweep.map((point) => point.lexical_weight), [1, 0.5, 0]);
  assert.equal(swept.sweep[0].reference, true);
  assert.equal(swept.sweep[0].semantic_weight, 0);

  // The first weight is the reference, so every other point reports its moves
  // against it rather than an aggregate that hides which question paid.
  assert.ok(Array.isArray(swept.sweep[1].regressions));
  assert.ok(Array.isArray(swept.sweep[1].improvements));

  // Two questions, three weights: six searches, two query embeddings.
  assert.equal(swept.embedding_queries_cached, 2);

  const flat = await sweepFusionWeights(root, { k: 5, sweep: [1, 1] });
  assert.equal(flat.decisive, false, 'identical weights cannot produce a winner');

  // Two questions cannot separate anything: even if every question moved one
  // way, a paired sign test gives p = 0.5. Any difference is not a decision.
  const wide = await sweepFusionWeights(root, { k: 5, sweep: [1, 0] });
  assert.equal(wide.decisive, false);
  assert.ok(wide.p_value === null || wide.p_value >= 0.5, `p = ${wide.p_value}`);
}));

test('scores answerable competency questions at full recall', async () => fixture(async (root) => {
  seed(root);
  write(join(root, '_knowledge', 'questions.jsonl'), jsonl([
    {
      id: 'payment-retry-policy',
      question: '결제 승인 재시도',
      kind: 'direct',
      required_note_ids: ['payments'],
    },
  ]));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const scored = await evalQuestions(root, { k: 5 });
  assert.equal(scored.total, 1);
  assert.equal(scored.hits, 1);
  assert.equal(scored.recall_at_k, 1);
  assert.equal(scored.mrr, 1);
  assert.equal(scored.questions[0].question_id, 'payment-retry-policy');
  assert.equal(scored.questions[0].hit, true);
  assert.equal(scored.questions[0].first_rank, 1);
  assert.deepEqual(scored.questions[0].required_notes, [{ note_id: 'payments', rank: 1 }]);
  assert.equal(indexStatus(root).stale, false);
}));

test('reports unretrieved required notes as misses in the aggregate scores', async () => fixture(async (root) => {
  seed(root);
  write(join(root, '_knowledge', 'questions.jsonl'), jsonl([
    { id: 'payment-retry-policy', question: '결제 승인 재시도', required_note_ids: ['payments'] },
    { id: 'refund-policy', question: '환불 정책은 무엇인가', required_note_ids: ['refunds'] },
  ]));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const scored = await evalQuestions(root, { k: 5 });
  assert.equal(scored.total, 2);
  assert.equal(scored.hits, 1);
  assert.equal(scored.required_note_ids, 2);
  assert.equal(scored.required_note_ids_found, 1);
  assert.equal(scored.recall_at_k, 0.5);
  assert.equal(scored.mrr, 0.5);
  const missed = scored.questions.find((item) => item.question_id === 'refund-policy');
  assert.equal(missed.hit, false);
  assert.equal(missed.first_rank, null);
  assert.deepEqual(missed.required_notes, [{ note_id: 'refunds', rank: null }]);
}));

test('partitions questions into a stable dev and holdout split', async () => fixture(async (root) => {
  assert.equal(parseArgs(['eval', '--split', 'holdout']).split, 'holdout');
  assert.throws(() => parseArgs(['eval', '--split', 'test']), /--split/);
  assert.throws(() => parseArgs(['eval', '--holdout', '0.9']), /--holdout/);

  seed(root);
  write(join(root, '_knowledge', 'questions.jsonl'), jsonl(
    Array.from({ length: 24 }, (unused, index) => ({
      id: `q${index}`,
      question: '결제 승인 재시도',
      required_note_ids: ['payments'],
    })),
  ));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const dev = await evalQuestions(root, { k: 5, split: 'dev' });
  const holdout = await evalQuestions(root, { k: 5, split: 'holdout' });
  // Ids differing only in their last characters must still spread across both
  // buckets; an unmixed hash drops the whole set into one split.
  assert.equal(dev.evaluated + holdout.evaluated, 24);
  assert.ok(holdout.evaluated >= 4 && holdout.evaluated <= 14, `holdout ${holdout.evaluated}`);
  assert.equal(holdout.skipped_by_split, dev.evaluated);
  assert.ok(dev.questions.every((item) => item.split === 'dev'));

  const devIds = new Set(dev.questions.map((item) => item.question_id));
  const again = await evalQuestions(root, { k: 5, split: 'dev' });
  assert.deepEqual(new Set(again.questions.map((item) => item.question_id)), devIds);
  const all = await evalQuestions(root, { k: 5 });
  assert.equal(all.evaluated, 24);
  assert.equal(all.questions.filter((item) => item.split === 'holdout').length, holdout.evaluated);
}));

test('ranks unretrieved required notes as repair targets with their vocabulary gap', async () => fixture(async (root) => {
  seed(root);
  write(join(root, '_knowledge', 'questions.jsonl'), jsonl([
    { id: 'refund-window', question: '환불 가능 기간', required_note_ids: ['refunds'] },
    { id: 'refund-owner', question: '환불 담당자', required_note_ids: ['refunds'] },
    { id: 'retry-owner', question: '결제 승인 재시도 담당 팀', required_note_ids: ['shipping'] },
  ]));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const scored = await evalQuestions(root, { k: 1 });
  const [first, second] = scored.repair_targets;
  assert.equal(first.note_id, 'refunds');
  assert.equal(first.in_catalog, false);
  assert.equal(first.gap, 'missing-note');
  assert.deepEqual(first.blocked_questions, ['refund-window', 'refund-owner']);
  assert.equal(second.note_id, 'shipping');
  assert.equal(second.in_catalog, true);
  assert.equal(second.gap, 'no-lookup-vocabulary');
}));

test('calls a run regressed when any question loses ground against a baseline', async () => fixture(async (root) => {
  seed(root);
  write(join(root, '_knowledge', 'questions.jsonl'), jsonl([
    { id: 'payment-retry-policy', question: '결제 승인 재시도', required_note_ids: ['payments'] },
    { id: 'courier-status', question: '택배 추적 상태', required_note_ids: ['shipping'] },
  ]));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });
  const baselinePath = join(root, 'baseline.json');

  writeFileSync(baselinePath, JSON.stringify({
    questions: [
      { question_id: 'payment-retry-policy', hit: false, first_rank: null },
      { question_id: 'courier-status', hit: true, first_rank: 1 },
      { question_id: 'retired-question', hit: true, first_rank: 2 },
    ],
  }));
  const improved = await evalQuestions(root, { k: 5, baseline: baselinePath });
  assert.equal(improved.baseline.verdict, 'improved');
  assert.equal(improved.baseline.compared, 2);
  assert.equal(improved.baseline.regressions.length, 0);
  assert.deepEqual(improved.baseline.improvements.map((item) => item.question_id), ['payment-retry-policy']);

  writeFileSync(baselinePath, JSON.stringify({
    questions: [
      { question_id: 'payment-retry-policy', hit: true, first_rank: 1 },
      { question_id: 'courier-status', hit: true, first_rank: 1 },
      { question_id: 'refund-window', hit: true, first_rank: 1 },
    ],
  }));
  const regressed = await evalQuestions(root, { k: 5, baseline: baselinePath, domain: 'billing' });
  assert.equal(regressed.baseline.verdict, 'regressed');
  assert.ok(regressed.baseline.regressions.some((item) => item.question_id === 'courier-status'));
  assert.equal(regressed.baseline.unmatched, 0);
}));

test('sees a multi-note question lose or gain a required note it still fails', async () => fixture(async (root) => {
  // Hit and first rank cannot move while a question that needs four notes goes
  // from three retrieved to two — and those are the questions that score worst.
  seed(root);
  write(join(root, '_knowledge', 'questions.jsonl'), jsonl([
    { id: 'payment-sides', question: '결제 승인 재시도', required_note_ids: ['payments', 'shipping', 'not-written-yet'] },
  ]));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });
  const now = await evalQuestions(root, { k: 1 });
  const question = now.questions[0];
  assert.equal(question.hit, false);
  const found = question.required_notes.filter((item) => item.rank !== null).length;
  const baselinePath = join(root, 'baseline.json');

  const better = structuredClone(now);
  better.questions[0].required_notes = question.required_notes
    .map((item) => (item.rank === null && item.note_id === 'shipping' ? { ...item, rank: 1 } : item));
  writeFileSync(baselinePath, JSON.stringify(better));
  const lost = await evalQuestions(root, { k: 1, baseline: baselinePath });
  assert.equal(lost.baseline.verdict, 'regressed');
  assert.equal(lost.baseline.regressions[0].found_before, found + 1);
  assert.equal(lost.baseline.regressions[0].found_after, found);

  const worse = structuredClone(now);
  worse.questions[0].required_notes = question.required_notes.map((item) => ({ ...item, rank: null }));
  worse.questions[0].first_rank = question.first_rank;
  writeFileSync(baselinePath, JSON.stringify(worse));
  const gained = await evalQuestions(root, { k: 1, baseline: baselinePath });
  assert.equal(gained.baseline.verdict, 'improved');
}));

test('refuses a verdict against a baseline scored under different conditions', async () => fixture(async (root) => {
  // A k=50 baseline against a k=1 run "regresses" by construction. Depth, split,
  // and holdout ratio change what is being measured, so they block the verdict;
  // provider and fusion changes are legitimate experiments and are only named.
  seed(root);
  write(join(root, '_knowledge', 'questions.jsonl'), jsonl([
    { id: 'payment-retry-policy', question: '결제 승인 재시도', required_note_ids: ['payments'] },
  ]));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });
  const baselinePath = join(root, 'baseline.json');

  writeFileSync(baselinePath, JSON.stringify(await evalQuestions(root, { k: 50 })));
  const deeper = await evalQuestions(root, { k: 1, baseline: baselinePath });
  assert.equal(deeper.baseline.verdict, 'incomparable');
  assert.ok(deeper.baseline.mismatches.some((item) => item.field === 'k'));

  writeFileSync(baselinePath, JSON.stringify(await evalQuestions(root, { k: 5 })));
  const swept = await evalQuestions(root, { k: 5, lexicalWeight: 0.4, baseline: baselinePath });
  assert.notEqual(swept.baseline.verdict, 'incomparable');
  assert.ok(swept.baseline.differences.some((item) => item.field === 'fusion_weights'));
  assert.equal(swept.embedding.provider, 'hash');
}));

test('bounds the eval depth and requires a declared question set', async () => fixture(async (root) => {
  assert.equal(parseArgs(['eval', '--k', '3']).k, 3);
  assert.throws(() => parseArgs(['eval', '--k', '99']), /--k/);

  seed(root);
  await buildIndex(root, { provider: 'hash', dimensions: 128 });
  await assert.rejects(() => evalQuestions(root, {}), /No competency questions found at .*questions\.jsonl/);
}));
