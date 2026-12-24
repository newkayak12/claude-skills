import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { embeddingsStub, fixture, jsonl, oneNoteVault, rerankerStub, seed, withCache, write } from './fixtures/engine-kit.mjs';
import { buildIndex, evalQuestions, getDocument, parseArgs, searchIndex } from './sqlite-knowledge.mjs';

test('reorders a shortlist through an attached reranker and stays usable without one', async () => fixture(async (root) => {
  assert.throws(() => parseArgs(['search', 'x', '--rerank-depth', '0']), /--rerank-depth/);
  assert.equal(parseArgs(['search', 'x', '--reranker-url', 'http://localhost:8080']).rerankerUrl, 'http://localhost:8080');

  seed(root);
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const plain = await searchIndex(root, '결제 승인', { limit: 5 });
  assert.equal(plain.reranked, false);
  assert.equal(plain.rerank_error, null);
  const fusedOrder = plain.results.map((item) => item.id);
  assert.ok(fusedOrder.length > 1, 'need at least two candidates to reorder');

  // The stub scores the fused order backwards, so a correct implementation
  // returns the reverse — proving the endpoint's order is what lands, not ours.
  const seen = [];
  const stub = await rerankerStub((body, url) => {
    seen.push({ url, query: body.query, documents: body.documents.length, model: body.model });
    return {
      status: 200,
      body: {
        results: body.documents.map((document, index) => ({
          index,
          relevance_score: index,
        })),
      },
    };
  });
  try {
    const found = await searchIndex(root, '결제 승인', {
      limit: 5,
      rerankerUrl: stub.url,
      rerankerModel: 'bge-reranker-v2-m3',
      rerankDepth: 50,
    });
    assert.equal(found.reranked, true);
    assert.equal(found.rerank_error, null);
    assert.equal(found.rerank_model, 'bge-reranker-v2-m3');
    assert.equal(seen[0].url, '/v1/rerank');
    assert.equal(seen[0].query, '결제 승인');
    assert.equal(seen[0].model, 'bge-reranker-v2-m3');
    assert.deepEqual(found.results.map((item) => item.id), [...fusedOrder].reverse());
    assert.ok(found.results.every((item) => Number.isFinite(item.rerank_score)));
  } finally {
    await stub.close();
  }

  // A reranker that fails must not silently turn the run into a different
  // experiment: order falls back to fusion and the failure is named.
  const broken = await rerankerStub(() => ({ status: 500, body: { error: 'model not loaded' } }));
  try {
    const found = await searchIndex(root, '결제 승인', { limit: 5, rerankerUrl: broken.url });
    assert.equal(found.reranked, false);
    assert.match(found.rerank_error, /rerank failed \(500\)/);
    assert.deepEqual(found.results.map((item) => item.id), fusedOrder);
  } finally {
    await broken.close();
  }
}));

test('overrides the fusion split so the weights can be swept, not guessed', async () => fixture(async (root) => {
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

  const defaults = await searchIndex(root, '결제 승인 재시도', { limit: 3 });
  assert.deepEqual(defaults.fusion_weights, { semantic: 0, lexical: 1 });

  const swept = await searchIndex(root, '결제 승인 재시도', { limit: 3, lexicalWeight: 0.3 });
  assert.deepEqual(swept.fusion_weights, { semantic: 0.7, lexical: 0.3 });

  // A run.json has to record which split produced it, or a sweep cannot be read
  // back afterwards.
  const scored = await evalQuestions(root, { k: 5, lexicalWeight: 0.3 });
  assert.deepEqual(scored.fusion_weights, { semantic: 0.7, lexical: 0.3 });
}));

test('hybrid search returns grounded results and full records by ID', async () => fixture(async (root) => {
  seed(root);
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const found = await searchIndex(root, '결제 승인 재시도', { limit: 3 });
  assert.equal(found.results[0].id, 'payment-retry');
  assert.equal(found.results[0].source_ref, 'notes/payments.md#retry');
  assert.equal(found.results[0].lexical_match, true);

  const fetched = getDocument(root, 'payments', { kind: 'note' });
  assert.equal(fetched.results.length, 1);
  assert.match(fetched.results[0].text, /PaymentService/);
  assert.equal(fetched.results[0].metadata.path, 'notes/payments.md');

  const byOperatorTerm = await searchIndex(root, '결제 승인 화면', { limit: 2 });
  assert.equal(byOperatorTerm.results[0].id, 'payments');
  assert.equal(byOperatorTerm.results[0].lexical_match, true);

  const bySourceSymbol = await searchIndex(root, 'PaymentService.authorize', { limit: 2 });
  assert.equal(bySourceSymbol.results[0].id, 'payments');
  assert.equal(bySourceSymbol.results[0].lexical_match, true);
}));

test('ranks an exact title match above unrelated notes and bodyless graph nodes', async () => fixture(async (root) => {
  // Reproduces the 583-note vault failure: the note whose title matched the
  // query verbatim was pushed past rank 50 by graph-node records with no body.
  const notes = [];
  for (let index = 0; index < 60; index += 1) {
    write(join(root, 'notes', `filler-${index}.md`), `# Filler ${index}\n\n창고 운영 관련 일반 설명 문단 ${index}.\n`);
    notes.push({
      id: `filler-${index}`,
      path: `notes/filler-${index}.md`,
      title: `Filler ${index}`,
      summary: `창고 운영 문서 ${index}`,
    });
  }
  write(join(root, 'notes', 'defect-index.md'), '# 결함 색인 — 69건\n\n출고 결함 69건을 유형별로 모아둔 색인 문서다.\n');
  notes.push({
    id: 'defect-index',
    path: 'notes/defect-index.md',
    title: '결함 색인 — 69건',
    summary: '출고 결함 색인',
    aliases: ['결함 색인'],
  });
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(notes));
  write(join(root, '_graph', 'nodes.jsonl'), jsonl(
    Array.from({ length: 60 }, (unused, index) => ({ id: `bare-${index}`, canonical_name: `Bare${index}` })),
  ));

  await buildIndex(root, { provider: 'hash', dimensions: 128 });
  const found = await searchIndex(root, '결함 색인', { limit: 5 });
  assert.equal(found.results[0].id, 'defect-index');
  assert.equal(found.results[0].lexical_match, true);
  assert.equal(found.embedding_quality, 'lexical-baseline');
  assert.ok(found.lexical_candidates > 0);
}));

test('keeps the best lexical match ahead of a semantically closer rival', async () => fixture(async (root) => {
  // Each target is long and generic, so its hash vector is diluted and it sits
  // near the bottom of the semantic ranking; every filler is short and
  // dominated by one term, so fillers hold the semantic top. The note that won
  // on lexical evidence must still come first — one rank of lexical advantage
  // has to outweigh any semantic contribution the hash provider can make, and
  // the gap only bites once the corpus is large enough to push the target far
  // down the semantic list.
  const terms = ['대표송장', '부피중량', '결함 색인', '반품 회수', '출고 검수'];
  const body = Array.from({ length: 30 }, (unused, line) => `운영 절차 상세 설명 문단 ${line}. 담당자는 정해진 순서를 따른다.`).join('\n\n');
  const notes = [];
  terms.forEach((term, index) => {
    write(join(root, 'notes', `target-${index}.md`), `# ${term} 처리\n\n${body}\n`);
    notes.push({
      id: `target-${index}`,
      path: `notes/target-${index}.md`,
      title: `${term} 처리`,
      aliases: [term],
    });
  });
  for (let index = 0; index < 60; index += 1) {
    const term = terms[index % terms.length];
    write(join(root, 'notes', `log-${index}.md`), `# 작업 로그 ${index}\n\n${term} 관련해서 ${term} 확인 요청 있었음.\n`);
    notes.push({ id: `log-${index}`, path: `notes/log-${index}.md`, title: `작업 로그 ${index}` });
  }
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(notes));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const found = await searchIndex(root, '대표송장', { limit: 3 });
  assert.ok(found.results[0].semantic_score < found.results[1].semantic_score, 'fixture must pit a weak-vector target against a strong-vector rival');
  assert.equal(found.results[0].id, 'target-0', `unexpected order: ${found.results.map((item) => item.id).join(', ')}`);
}));

test('keeps one result per note so chunks do not crowd out sibling notes', async () => fixture(async (root) => {
  // A multi-note question needs its siblings in the top k; without grouping,
  // one heavily chunked note fills the slots with copies of itself.
  const notes = [];
  const chunks = [];
  ['ledger', 'status', 'change'].forEach((name) => {
    write(join(root, 'notes', `stock-${name}.md`), `# 재고 ${name} 표\n\n재고 집계 기준 설명.\n`);
    notes.push({ id: `stock-${name}`, path: `notes/stock-${name}.md`, title: `재고 ${name} 표`, user_terms: ['재고 집계'] });
  });
  for (let index = 0; index < 12; index += 1) {
    chunks.push({ id: `ledger-c${index}`, note_id: 'stock-ledger', text: `재고 집계 기준 세부 ${index}. 재고 집계 재고 집계.`, source_ref: `notes/stock-ledger.md#${index}` });
  }
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(notes));
  write(join(root, '_rag', 'chunks.jsonl'), jsonl(chunks));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const grouped = await searchIndex(root, '재고 집계', { limit: 5 });
  assert.equal(grouped.group, 'note');
  assert.equal(grouped.distinct_notes, 3);
  const noteIds = new Set(grouped.results.map((item) => item.note_id));
  assert.ok(['stock-ledger', 'stock-status', 'stock-change'].every((id) => noteIds.has(id)), `missing siblings: ${[...noteIds].join(', ')}`);

  const raw = await searchIndex(root, '재고 집계', { limit: 5, group: 'none' });
  assert.ok(raw.distinct_notes < raw.results.length, 'ungrouped results should repeat a note across chunks');
}));

test('search stays lexical, and says so, when the query embedding server is down', async () => fixture(async (root) => {
  const stub = await embeddingsStub();
  oneNoteVault(root);
  await buildIndex(root, { provider: 'openai', model: 'intfloat/multilingual-e5-base', embedUrl: stub.url });
  await stub.close();
  const result = await searchIndex(root, '결제 승인', { embedUrl: stub.url });
  assert.equal(result.query_embedding.applied, false);
  assert.ok(result.query_embedding.error);
  assert.deepEqual(result.fusion_weights, { semantic: 0, lexical: 1 });
  assert.equal(result.results[0].id, 'pay');
}));

// ---- query embedding cache ----

// An ollama stand-in; `asked` lists the requests made after the build.
async function cachedVault(root, run) {
  const asked = [];
  const stub = await rerankerStub((body) => {
    asked.push(body.model);
    return { status: 200, body: { embeddings: body.input.map(() => [1, 0, 0, 0]) } };
  });
  const options = { ollamaUrl: stub.url };
  try {
    oneNoteVault(root);
    await buildIndex(root, { provider: 'ollama', ...options });
    asked.length = 0;
    await withCache(undefined, () => run({ asked, options, stop: stub.close }));
  } finally {
    await stub.close();
  }
}

test('query cache: two equal searches make one query request and give equal results', () => fixture((root) => cachedVault(root, async ({ asked, options }) => {
  const first = await searchIndex(root, '결제 승인', options);
  const second = await searchIndex(root, '결제 승인', options);
  assert.equal(asked.length, 1);
  assert.deepEqual(second, first);
})));

test('query cache: KNOWLEDGE_CACHE=off asks the server every time', () => fixture((root) => cachedVault(root, async ({ asked, options }) => {
  await withCache('off', async () => {
    await searchIndex(root, '결제 승인', options);
    await searchIndex(root, '결제 승인', options);
  });
  assert.equal(asked.length, 2);
})));

test('query cache: a cache file that cannot be opened still answers', () => fixture((root) => cachedVault(root, async ({ asked, options }) => {
  mkdirSync(join(root, '.knowledge', 'query-embeddings.sqlite'));
  for (let index = 0; index < 2; index += 1) {
    const found = await searchIndex(root, '결제 승인', options);
    assert.equal(found.query_embedding.applied, true);
    assert.equal(found.results[0].id, 'pay');
  }
  assert.equal(asked.length, 2);
})));

test('query cache: an index rebuilt under another model asks again', () => fixture((root) => cachedVault(root, async ({ asked, options }) => {
  await searchIndex(root, '결제 승인', options);
  await buildIndex(root, { provider: 'ollama', model: 'other-model', ...options });
  asked.length = 0;
  const found = await searchIndex(root, '결제 승인', options);
  assert.equal(found.embedding_model, 'other-model');
  assert.deepEqual(asked, ['other-model']);
})));

test('query cache: with the server down an asked question stays semantic and an unseen one falls back', () => fixture((root) => cachedVault(root, async ({ options, stop }) => {
  const first = await searchIndex(root, '결제 승인', options);
  await stop();
  assert.deepEqual(await searchIndex(root, '결제 승인', options), first);
  const unseen = await searchIndex(root, '재시도 정책', options);
  assert.equal(unseen.query_embedding.applied, false);
  assert.deepEqual(unseen.fusion_weights, { semantic: 0, lexical: 1 });
})));
