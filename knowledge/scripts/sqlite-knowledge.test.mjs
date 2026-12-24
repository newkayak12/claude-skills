import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { vectorLibraryPath } from './knowledge-vector.mjs';
import {
  buildIndex,
  embeddingPrompt,
  evalQuestions,
  getDocument,
  graphNeighbors,
  handleMcpMessage,
  indexStatus,
  listDocuments,
  parseArgs,
  promptById,
  searchIndex,
  sweepFusionWeights,
  textWindows,
} from './sqlite-knowledge.mjs';

// No test reaches the public registry or the real ~/.cache.
process.env.npm_config_registry = 'http://127.0.0.1:9';
process.env.HOME = mkdtempSync(join(tmpdir(), 'sqlite-knowledge-home-'));

// A stand-in for llama.cpp `/v1/rerank`: same wire shape, deterministic order.
function rerankerStub(handler) {
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const payload = handler(JSON.parse(body), request.url);
      response.writeHead(payload.status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(payload.body));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${server.address().port}`,
      close: () => new Promise((done) => server.close(done)),
    }));
  });
}

function fixture(run) {
  const root = mkdtempSync(join(tmpdir(), 'sqlite-knowledge-'));
  return Promise.resolve(run(root)).finally(() => rmSync(root, { recursive: true, force: true }));
}

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function jsonl(records) {
  return `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;
}

function seed(root) {
  write(join(root, 'notes', 'payments.md'), '# Payments\n\n결제 승인은 PaymentService가 담당한다.\n');
  write(join(root, 'notes', 'shipping.md'), '# Shipping\n\n배송 추적과 택배 상태를 설명한다.\n');
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl([
    {
      id: 'payments',
      path: 'notes/payments.md',
      title: 'Payment Authorization',
      summary: '결제 승인 처리',
      aliases: ['payment approval'],
      user_terms: ['결제 승인 화면'],
      source_symbols: ['PaymentService.authorize'],
      source_refs: ['src/PaymentService.ts'],
    },
    {
      id: 'shipping',
      path: 'notes/shipping.md',
      title: 'Shipping Tracking',
      summary: '배송 조회',
      source_refs: ['src/ShippingService.ts'],
    },
  ]));
  write(join(root, '_rag', 'chunks.jsonl'), jsonl([
    {
      id: 'payment-retry',
      note_id: 'payments',
      title: 'Payment retry policy',
      text: '결제 승인 실패는 세 번 재시도한 뒤 수동 검토 큐로 보낸다.',
      source_ref: 'notes/payments.md#retry',
    },
  ]));
  write(join(root, '_graph', 'nodes.jsonl'), jsonl([
    { id: 'checkout', canonical_name: 'CheckoutService', label: 'Service' },
    { id: 'payments-service', canonical_name: 'PaymentService', label: 'Service', aliases: ['결제 서비스'] },
  ]));
  write(join(root, '_graph', 'edges.jsonl'), jsonl([
    {
      id: 'checkout-payments',
      from: 'checkout',
      to: 'payments-service',
      type: 'DEPENDS_ON',
      evidence: 'Checkout delegates authorization.',
      source_refs: ['src/CheckoutService.ts'],
    },
  ]));
}

test('parses commands and validates bounded options', () => {
  assert.deepEqual(
    parseArgs(['search', 'payments', '--limit', '3', '--kind', 'chunk']).command,
    'search',
  );
  assert.throws(() => parseArgs(['index', '--provider', 'remote']), /Unsupported/);
  assert.throws(() => parseArgs(['search', 'x', '--limit', '0']), /--limit/);
  assert.equal(parseArgs(['eval', '--lexical-weight', '0.55']).lexicalWeight, 0.55);
  assert.throws(() => parseArgs(['eval', '--lexical-weight', '1.4']), /--lexical-weight/);
});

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

test('reuses embeddings for unchanged documents and re-embeds the ones that moved', async () => fixture(async (root) => {
  assert.equal(parseArgs(['index']).reuseEmbeddings, true);
  assert.equal(parseArgs(['index', '--no-reuse-embeddings']).reuseEmbeddings, false);

  seed(root);
  const first = await buildIndex(root, { provider: 'hash', dimensions: 128 });
  assert.equal(first.embeddings_reused, 0, 'nothing to reuse on a cold build');
  assert.equal(first.embeddings_computed, first.documents);

  const unchanged = await buildIndex(root, { provider: 'hash', dimensions: 128 });
  assert.equal(unchanged.embeddings_computed, 0);
  assert.equal(unchanged.embeddings_reused, unchanged.documents);

  // Only the edited note misses the cache.
  write(join(root, 'notes', 'shipping.md'), '# Shipping\n\n배송 추적과 반품 회수 절차를 설명한다.\n');
  const edited = await buildIndex(root, { provider: 'hash', dimensions: 128 });
  assert.equal(edited.embeddings_computed, 1);
  assert.equal(edited.embeddings_reused, edited.documents - 1);

  // A different embedding configuration cannot reuse vectors built under the
  // old one, and --no-reuse-embeddings forces a cold rebuild on demand.
  const rebuilt = await buildIndex(root, { provider: 'hash', dimensions: 256 });
  assert.equal(rebuilt.embeddings_reused, 0);
  const forced = await buildIndex(root, { provider: 'hash', dimensions: 256, reuseEmbeddings: false });
  assert.equal(forced.embeddings_reused, 0);
  assert.equal(forced.embeddings_computed, forced.documents);

  // Reuse must not change what search returns.
  const found = await searchIndex(root, '결제 승인 재시도', { limit: 3 });
  assert.equal(found.results[0].id, 'payment-retry');
}));

test('embeds a note past the model context in overlapping windows instead of dropping its tail', async () => fixture(async (root) => {
  assert.deepEqual(textWindows('짧은 노트', 100), ['짧은 노트']);
  assert.deepEqual(textWindows('abcdefghij', 0), ['abcdefghij']);

  const windows = textWindows('x'.repeat(250), 100);
  assert.equal(windows.length, 3);
  assert.equal(windows[0].length, 100);
  // The windows overlap, so a passage sitting on a boundary is whole in one of
  // them rather than split across two.
  assert.ok(windows.reduce((sum, window) => sum + window.length, 0) > 250);
  assert.equal(windows.at(-1), 'x'.repeat(250).slice(-Math.min(100, 250 - 85 * 2)));

  seed(root);
  write(join(root, 'notes', 'long.md'), `# 장기 보관 정책\n\n${'재고 실사 절차 문단. '.repeat(200)}\n\n마지막 문단은 폐기 승인 절차를 설명합니다.`);
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl([
    { id: 'payments', path: 'notes/payments.md', title: 'Payment Authorization', summary: '결제 승인 처리' },
    { id: 'long-policy', path: 'notes/long.md', title: '장기 보관 정책', summary: '장기 보관과 폐기' },
  ]));

  const unbounded = await buildIndex(root, { provider: 'hash', dimensions: 128 });
  assert.equal(unbounded.embedding_context_chars, null);
  assert.equal(unbounded.documents_windowed, 0);

  const windowed = await buildIndex(root, { provider: 'hash', dimensions: 128, embedChars: 300 });
  assert.equal(windowed.embedding_context_chars, 300);
  assert.ok(windowed.documents_windowed >= 1);

  // Pooling has to leave one usable vector per document, so nothing downstream
  // of the embedding changes.
  const found = await searchIndex(root, '폐기 승인 절차', { limit: 3, lexicalWeight: 0 });
  assert.ok(found.results.length > 0);
  assert.ok(found.results.every((item) => item.semantic_score === null || Number.isFinite(item.semantic_score)));
}));

test('gives every window of a long note the document prompt and title, not just the first', async () => fixture(async (root) => {
  // The prompt was glued on before splitting, so windows two onward reached the
  // model as bare text with no title — and were pooled with the prompted one.
  const inputs = [];
  const ollama = await rerankerStub((body) => {
    inputs.push(...body.input);
    return { status: 200, body: { embeddings: body.input.map(() => [1, 0, 0, 0]) } };
  });
  try {
    write(join(root, 'notes', 'long.md'), `# 장기 보관 정책\n\n${'재고 실사 절차 문단. '.repeat(200)}\n`);
    write(join(root, '_knowledge', 'catalog.jsonl'), jsonl([
      { id: 'long-policy', path: 'notes/long.md', title: '장기 보관 정책' },
    ]));
    const built = await buildIndex(root, { provider: 'ollama', model: 'embeddinggemma', ollamaUrl: ollama.url, embedChars: 400 });
    assert.ok(built.documents_windowed >= 1);
    assert.ok(inputs.length > 1);
    for (const input of inputs) {
      assert.ok(input.startsWith('title: 장기 보관 정책 | text: '), JSON.stringify(input.slice(0, 40)));
      assert.ok(input.length <= 400, `window of ${input.length} chars exceeds the budget`);
    }
  } finally {
    await ollama.close();
  }
}));

test('encodes questions and passages with the prompts the model was trained on', async () => fixture(async (root) => {
  const prompt = embeddingPrompt('ollama', 'embeddinggemma:300m');
  assert.equal(prompt.id, 'embeddinggemma-v1');
  assert.equal(prompt.query('출고 취소'), 'task: search result | query: 출고 취소');
  assert.equal(prompt.document('결제', '재시도 정책'), 'title: 결제 | text: 재시도 정책');
  assert.equal(prompt.document('', '재시도 정책'), 'title: none | text: 재시도 정책');

  // An unknown model gets no prompt rather than a guessed one, and the hash
  // provider never gets one.
  assert.equal(embeddingPrompt('ollama', 'nomic-embed-text'), null);
  assert.equal(embeddingPrompt('hash', 'embeddinggemma'), null);

  // An index built before prompts existed records none, and its queries stay
  // unprefixed — prefixing a query its documents never saw moves it away from
  // them.
  assert.equal(promptById(undefined), null);
  assert.equal(promptById('none'), null);
  assert.equal(promptById('embeddinggemma-v1').id, 'embeddinggemma-v1');

  seed(root);
  const built = await buildIndex(root, { provider: 'hash', dimensions: 128 });
  assert.equal(built.embedding_prompt, 'none');
  const found = await searchIndex(root, '결제 승인 재시도', { limit: 2 });
  assert.equal(found.embedding_prompt, 'none');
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

test('builds SQLite from catalog, RAG, and graph artifacts', async () => fixture(async (root) => {
  seed(root);
  const built = await buildIndex(root, { provider: 'hash', dimensions: 128 });
  assert.equal(built.documents, 5);
  assert.equal(built.notes, 2);
  assert.equal(built.chunks, 1);
  assert.equal(built.nodes, 2);
  assert.equal(built.edges, 1);

  const status = indexStatus(root);
  assert.equal(status.exists, true);
  assert.equal(status.stale, false);
  assert.equal(status.counts.chunk, 1);
  assert.equal(status.graph.edges, 1);

  const header = readFileSync(built.database).subarray(0, 15).toString();
  assert.equal(header, 'SQLite format 3');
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

test('queries direct graph relationships by canonical name', async () => fixture(async (root) => {
  seed(root);
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const graph = graphNeighbors(root, 'CheckoutService', { direction: 'out' });
  assert.equal(graph.node.id, 'checkout');
  assert.equal(graph.edges.length, 1);
  assert.equal(graph.edges[0].relationship_type, 'DEPENDS_ON');
  assert.equal(graph.edges[0].target.id, 'payments-service');
}));

test('detects stale source artifacts after indexing', async () => fixture(async (root) => {
  seed(root);
  await buildIndex(root, { provider: 'hash', dimensions: 128 });
  write(join(root, 'notes', 'payments.md'), '# Payments\n\n변경된 결제 정책\n');
  assert.equal(indexStatus(root).stale, true);
}));

test('supports portable knowledge-artifacts graph and RAG directories', async () => fixture(async (project) => {
  const root = join(project, 'knowledge-artifacts');
  write(join(root, 'rag', 'chunks.jsonl'), jsonl([
    { id: 'portable', text: 'portable RAG record', source_ref: 'docs/source.md' },
  ]));
  write(join(root, 'graph', 'nodes.jsonl'), jsonl([
    { id: 'portable-node', canonical_name: 'PortableNode' },
  ]));
  const built = await buildIndex(project, { provider: 'hash', dimensions: 64 });
  assert.equal(built.root, root);
  assert.equal(built.chunks, 1);
  assert.equal(built.nodes, 1);
}));

test('exposes index and retrieval through MCP tool calls', async () => fixture(async (root) => {
  seed(root);
  const initialize = await handleMcpMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' },
  }, { root, db: null });
  assert.equal(initialize.result.serverInfo.name, 'knowledge-local');

  const indexed = await handleMcpMessage({
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'knowledge_index', arguments: { provider: 'hash' } },
  }, { root, db: null });
  assert.equal(indexed.result.structuredContent.documents, 5);

  const searched = await handleMcpMessage({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'knowledge_search', arguments: { query: '배송 추적', limit: 2 } },
  }, { root, db: null });
  assert.equal(searched.result.isError, undefined);
  assert.equal(searched.result.structuredContent.results[0].id, 'shipping');
}));

test('without a fixed root, a tool call uses the Codex workspace from _meta', async () => fixture(async (root) => {
  seed(root);
  const pluginDir = join(root, 'plugin-cache-dir');
  const meta = { 'x-codex-turn-metadata': { workspaces: { [root]: { has_changes: false } } } };
  const call = (context, _meta) => handleMcpMessage({
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'knowledge_status', arguments: {}, ...(_meta ? { _meta } : {}) },
  }, context);

  const codex = await call({ root: pluginDir, rootFixed: false, db: null }, meta);
  assert.equal(codex.result.structuredContent.root, root);

  const fixed = await call({ root: pluginDir, rootFixed: true, db: null }, meta);
  assert.equal(fixed.result.structuredContent.root, pluginDir);

  const noMeta = await call({ root: pluginDir, rootFixed: false, db: null });
  assert.equal(noMeta.result.structuredContent.root, pluginDir);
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

test('recovers inflected Korean matches through the trigram index', async () => fixture(async (root) => {
  write(join(root, 'notes', 'retry.md'), '# 재시도 정책\n\n승인 실패는 세 번 재시도한 뒤 수동 검토 큐로 보낸다.\n');
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl([
    { id: 'retry', path: 'notes/retry.md', title: '재시도 정책' },
  ]));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const found = await searchIndex(root, '재시도', { limit: 2 });
  assert.equal(found.results[0].id, 'retry');
  assert.ok(found.lexical_trigram_matches > 0);
}));

test('refuses to query an index built by an older schema', async () => fixture(async (root) => {
  seed(root);
  const built = await buildIndex(root, { provider: 'hash', dimensions: 64 });
  const db = new DatabaseSync(built.database);
  db.prepare('UPDATE metadata SET value = ? WHERE key = ?').run('0', 'schema_version');
  db.close();
  await assert.rejects(() => searchIndex(root, '결제', {}), /Run knowledge_index to rebuild/);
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

test('ranks a title match above a passing body mention of the same term', async () => fixture(async (root) => {
  // The title-matching note is the long one and never repeats the term in its
  // body; the rival is short and mentions the term twice. Length normalisation
  // alone therefore prefers the rival — only the title weight can flip it.
  write(join(root, 'notes', 'stock-count.md'), `# 분기 점검 절차\n\n${[
    '창고 담당자는 분기마다 정해진 순서로 점검을 수행한다.',
    '점검 대상 구역은 온도와 습도 기준에 따라 구분해 관리한다.',
    '파렛트 라벨을 확인하고 위치 배정을 다시 확인한다.',
    '이상 항목은 사유 코드를 기록한 뒤 검수 큐로 보낸다.',
    '결과는 주간 운영 회의에서 지표로 검토한다.',
    '보고서는 담당 팀장이 승인한 뒤 보관한다.',
    '승인되지 않은 항목은 다음 분기로 이월한다.',
    '이월 항목은 별도 목록으로 관리하고 추적한다.',
  ].join('\n')}\n`);
  write(join(root, 'notes', 'handbook.md'), '# Warehouse Operations Handbook\n\n창고 점검에는 재고 실사 절차가 포함된다. 재고 실사 결과는 보고서로 남긴다.\n');
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl([
    { id: 'stock-count', path: 'notes/stock-count.md', title: '재고 실사', summary: '분기 절차 안내' },
    { id: 'handbook', path: 'notes/handbook.md', title: 'Warehouse Operations Handbook', summary: '창고 운영 안내' },
  ]));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const found = await searchIndex(root, '재고 실사', { limit: 5 });
  const order = found.results.map((item) => item.id);
  assert.ok(order.indexOf('stock-count') < order.indexOf('handbook'), `unexpected order: ${order.join(', ')}`);
  assert.equal(found.results[0].id, 'stock-count');
}));

test('ranks a curated alias or user term above a passing body mention', async () => fixture(async (root) => {
  // Same shape as the title test: the curated note is long and carries the term
  // only in its alias and user term, while the rival repeats it in a short body.
  write(join(root, 'notes', 'ops-digest.md'), `# Quarterly Ops Digest\n\n${[
    '주요 운영 이슈를 분기 단위로 모아 정리한 문서다.',
    '각 이슈는 발생 시점과 영향 범위를 함께 기록한다.',
    '반복되는 민원은 사유 코드별로 집계해 추세를 본다.',
    '계약 갱신 시점에는 단가와 손해 배상 조항을 재검토한다.',
    '주간 스냅샷은 대시보드에 자동으로 반영된다.',
    '이상 징후는 운영 채널로 즉시 공유한다.',
    '분기 종료 후에는 담당 팀장이 요약본을 승인한다.',
    '승인된 요약본은 사내 위키에 보관한다.',
  ].join('\n')}\n`);
  write(join(root, 'notes', 'carrier-report.md'), '# Carrier Performance Report\n\n출고 지연 민원이 늘었다. 출고 지연 원인을 택배사별로 분석한다.\n');
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl([
    {
      id: 'ops-digest',
      path: 'notes/ops-digest.md',
      title: 'Quarterly Ops Digest',
      summary: '분기 운영 요약',
      aliases: ['출고 지연'],
      user_terms: ['출고 지연 리포트'],
    },
    { id: 'carrier-report', path: 'notes/carrier-report.md', title: 'Carrier Performance Report', summary: '택배사 성과' },
  ]));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const found = await searchIndex(root, '출고 지연', { limit: 5 });
  const order = found.results.map((item) => item.id);
  assert.ok(order.indexOf('ops-digest') < order.indexOf('carrier-report'), `unexpected order: ${order.join(', ')}`);
  assert.equal(found.results[0].id, 'ops-digest');
}));

test('matches two-syllable Korean nouns through attached particles on either side', async () => fixture(async (root) => {
  // 재고, 출고, 결제 — the commonest nouns are two syllables. The trigram index
  // cannot see them (it needs three characters) and exact tokens stop at the
  // particle, so "재고" missed "재고가" and "재고를 확인" missed "재고 수불부".
  write(join(root, 'notes', 'cancel.md'), '# 출하 취소\n\n출하를 취소하면 재고가 복원된다.\n');
  write(join(root, 'notes', 'ledger.md'), '# 재고 수불부\n\n기간별 입출고 누적.\n');
  write(join(root, 'notes', 'refund.md'), '# 환불 규정\n\n환불은 7일 이내 접수한다.\n');
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl([
    { id: 'cancel', path: 'notes/cancel.md', title: '출하 취소' },
    { id: 'ledger', path: 'notes/ledger.md', title: '재고 수불부' },
    { id: 'refund', path: 'notes/refund.md', title: '환불 규정' },
  ]));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const bare = await searchIndex(root, '재고', { limit: 3 });
  const bareMatched = bare.results.filter((item) => item.lexical_match).map((item) => item.id).sort();
  assert.deepEqual(bareMatched, ['cancel', 'ledger']);

  const inflected = await searchIndex(root, '재고를 확인', { limit: 3 });
  assert.equal(inflected.results[0].id, 'ledger', inflected.results.map((item) => item.id).join(', '));
  assert.equal(inflected.results[0].lexical_match, true);
  assert.ok(!inflected.results.find((item) => item.id === 'refund')?.lexical_match);
}));

test('still matches an inflected Korean body term the title does not contain', async () => fixture(async (root) => {
  write(join(root, 'notes', 'approval.md'), '# 승인 정책\n\n승인 실패는 세 번 재시도한 뒤 수동 검토 큐로 보낸다.\n');
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl([
    { id: 'approval', path: 'notes/approval.md', title: '승인 정책', summary: '승인 처리 규칙' },
  ]));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const found = await searchIndex(root, '재시도', { limit: 2 });
  assert.equal(found.results[0].id, 'approval');
  assert.equal(found.results[0].lexical_match, true);
  assert.ok(found.lexical_trigram_matches > 0);
}));

test('ranks a long title-and-alias match above many short body mentions', async () => fixture(async (root) => {
  // The fixture-vault geometry: one long note whose title and alias match the
  // query but whose body never repeats it, against many short notes that mention
  // it twice in the body. Scalar bm25() column weights lose this because BM25
  // normalises by the document's total length across every column.
  const notes = [];
  for (let index = 0; index < 20; index += 1) {
    write(join(root, 'notes', `filler-${index}.md`), `# Filler ${index}\n\n반품 회수 절차를 언급한다. 반품 회수 일정은 별도로 관리한다.\n`);
    notes.push({
      id: `filler-${index}`,
      path: `notes/filler-${index}.md`,
      title: `Filler ${index}`,
      summary: `운영 메모 ${index}`,
    });
  }
  write(join(root, 'notes', 'returns.md'), `# 반품 회수\n\n${Array.from({ length: 40 }, (unused, index) => (
    `창고 담당자는 지정된 순서에 따라 구역별 처리 절차를 수행한다 ${index}.`
  )).join('\n')}\n`);
  notes.push({
    id: 'returns',
    path: 'notes/returns.md',
    title: '반품 회수',
    summary: '구역별 처리 절차',
    aliases: ['반품 회수'],
  });
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(notes));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const found = await searchIndex(root, '반품 회수', { limit: 10 });
  const order = found.results.map((item) => item.id);
  assert.equal(found.results[0].id, 'returns', `unexpected order: ${order.join(', ')}`);
  assert.equal(found.results[0].lexical_match, true);
  assert.equal(found.lexical_word_matches, notes.length);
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

function seedStockTables(root, { withRelation = true } = {}) {
  write(join(root, 'notes', 'stock-ledger.md'), `# 재고 수불부\n\n${[
    '재고 수불부는 기간별 입고와 출고 수량을 품목 단위로 누적해 보여준다.',
    '출고 모수는 확정된 출고 지시 기준으로 집계한다.',
    '조회 조건은 창고, 품목, 기간을 조합해 지정한다.',
  ].join('\n')}\n`);
  write(join(root, 'notes', 'stock-change.md'), `# 재고 변동표\n\n${[
    '재고 변동표는 변동 사유를 버킷으로 분해해 증감을 보여준다.',
    '버킷은 입고, 출고, 조정, 폐기로 구분한다.',
    '집계 단위는 일자이며 창고별로 나눈다.',
  ].join('\n')}\n`);
  const notes = [
    {
      id: 'stock-ledger',
      path: 'notes/stock-ledger.md',
      title: '재고 수불부',
      summary: '기간별 입출고 누적',
      source_symbols: ['getStockGoodsListVer2'],
    },
    {
      id: 'stock-change',
      path: 'notes/stock-change.md',
      title: '재고 변동표',
      summary: '사유 버킷 분해',
      source_symbols: ['getStockChangeGridVer2'],
    },
  ];
  if (withRelation) {
    write(join(root, 'notes', 'stock-contrast.md'), `# 재고 보고서 대조\n\n${[
      '두 보고서는 같은 원장에서 나오지만 집계 축이 다르다.',
      '한쪽은 누적 잔고를, 다른 쪽은 사유별 증감을 답한다.',
      '따라서 합계가 어긋나 보여도 오류가 아니다.',
    ].join('\n')}\n`);
    notes.push({
      id: 'stock-contrast',
      path: 'notes/stock-contrast.md',
      title: '재고 보고서 대조',
      type: 'relation',
      relation_type: 'contrast',
      participants: ['stock-ledger', 'stock-change'],
      summary: '집계 축 차이',
    });
  }
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(notes));
}

test('promotes a relation note above its participants when the query names two of them', async () => fixture(async (root) => {
  seedStockTables(root);
  const built = await buildIndex(root, { provider: 'hash', dimensions: 128 });
  assert.equal(built.relations, 1);

  const found = await searchIndex(root, '재고 수불부와 재고 변동표 차이', { limit: 5 });
  const order = found.results.map((item) => item.id);
  assert.equal(found.results[0].id, 'stock-contrast', `unexpected order: ${order.join(', ')}`);
  assert.ok(order.indexOf('stock-contrast') < order.indexOf('stock-ledger'));
  assert.ok(order.indexOf('stock-contrast') < order.indexOf('stock-change'));
  assert.equal(found.relation_promotions, 1);
  assert.deepEqual(found.relation_promoted_ids, ['stock-contrast']);
  assert.equal(found.results[0].relation_promoted, 2);
}));

test('never lets promotion alone put an unmatched relation note on top, at any fusion split', async () => fixture(async (root) => {
  // The query names both sides but not a word of the contrast note. Promotion
  // may lift it into the window; it may not outrank the notes that matched.
  // The bonus is measured against the lexical signal, so a semantic-heavy split
  // must shrink it too — at 0.7 / 0.3 a fixed bonus outweighed a top lexical hit.
  seedStockTables(root);
  await buildIndex(root, { provider: 'hash', dimensions: 128 });
  for (const lexicalWeight of [null, 0.3]) {
    const found = await searchIndex(root, '수불부 변동표', { limit: 5, lexicalWeight });
    const order = found.results.map((item) => item.id);
    assert.equal(found.relation_promotions, 1);
    assert.notEqual(order[0], 'stock-contrast', `lexical ${lexicalWeight}: ${order.join(', ')}`);
  }
}));

test('leaves a relation note unpromoted when the query reaches only one participant', async () => fixture(async (root) => {
  seedStockTables(root);
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const found = await searchIndex(root, '수불부 누적 잔고', { limit: 5 });
  const order = found.results.map((item) => item.id);
  assert.equal(found.relation_promotions, 0);
  assert.deepEqual(found.relation_promoted_ids, []);
  assert.equal(found.results[0].id, 'stock-ledger', `unexpected order: ${order.join(', ')}`);
  const promoted = order.indexOf('stock-contrast');
  assert.ok(promoted === -1 || promoted > order.indexOf('stock-ledger'), `unexpected order: ${order.join(', ')}`);
}));

test('leaves ordering untouched in a vault that declares no relation notes', async () => fixture(async (root) => {
  seedStockTables(root, { withRelation: false });
  const built = await buildIndex(root, { provider: 'hash', dimensions: 128 });
  assert.equal(built.relations, 0);

  // The unpromoted baseline ordering: with no relation rows to join, the two
  // participants must come back in exactly the order lexical fusion alone gives.
  const found = await searchIndex(root, '재고 수불부와 재고 변동표 차이', { limit: 5 });
  assert.deepEqual(found.results.map((item) => item.id), ['stock-change', 'stock-ledger']);
  assert.equal(found.relation_promotions, 0);
  assert.deepEqual(found.relation_promoted_ids, []);
  assert.deepEqual(found.results.map((item) => item.relation_promoted), [0, 0]);
}));

// The participants are named only in code vocabulary, so a question phrased in
// the language of the contrast reaches the relation note and nothing else.
function seedContrastOnly(root) {
  const notes = [];
  for (const [id, symbol] of [['stock-ledger', 'getStockGoodsListVer2'], ['stock-change', 'getStockChangeGridVer2']]) {
    write(join(root, 'notes', `${id}.md`), `# ${symbol}\n\n${symbol}는 창고별 집계를 반환한다.\n`);
    notes.push({ id, path: `notes/${id}.md`, title: symbol, summary: '창고별 집계', source_symbols: [symbol] });
  }
  write(join(root, 'notes', 'stock-contrast.md'), '# 재고 보고서 대조\n\n두 보고서는 집계 축이 다르다.\n');
  notes.push({
    id: 'stock-contrast',
    path: 'notes/stock-contrast.md',
    title: '재고 보고서 대조',
    type: 'relation',
    relation_type: 'contrast',
    participants: ['stock-ledger', 'stock-change'],
    summary: '집계 축 차이',
  });
  for (let index = 0; index < 12; index += 1) {
    const id = `filler-${index}`;
    write(join(root, 'notes', `${id}.md`), `# 주문 정산 ${index}\n\n주문 정산 화면 ${index} 처리 절차.\n`);
    notes.push({ id, path: `notes/${id}.md`, title: `주문 정산 ${index}`, summary: '정산 화면' });
  }
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(notes));
}

test('pulls the declared participants in when only the relation note matches', async () => fixture(async (root) => {
  seedContrastOnly(root);
  await buildIndex(root, { provider: 'hash', dimensions: 128 });
  write(join(root, '_knowledge', 'questions.jsonl'), jsonl([{
    id: 'stock-table-differences',
    question: '재고 보고서 대조',
    kind: 'comparison',
    required_note_ids: ['stock-contrast', 'stock-ledger', 'stock-change'],
  }]));

  const found = await searchIndex(root, '재고 보고서 대조', { limit: 5 });
  const order = found.results.map((item) => item.id);
  assert.equal(order[0], 'stock-contrast', `unexpected order: ${order.join(', ')}`);
  assert.equal(found.relation_participant_promotions, 2);
  assert.deepEqual(
    [...found.relation_participant_promoted_ids].sort(),
    ['stock-change', 'stock-ledger'],
  );
  // Inherited, not matched: the participants carry no lexical hit of their own
  // and must still stay below the relation note that vouched for them.
  for (const id of ['stock-ledger', 'stock-change']) {
    const item = found.results.find((result) => result.id === id);
    assert.equal(item.lexical_match, false);
    assert.equal(item.relation_promotion, 'relation-matched');
    assert.ok(item.score < found.results[0].score);
    assert.ok(order.indexOf(id) > order.indexOf('stock-contrast'));
  }

  // The comparison question needs every side, so this is the whole point:
  // without the reverse promotion only one of three required notes is retrieved.
  const scored = await evalQuestions(root, { k: 5 });
  assert.equal(scored.questions[0].hit, true);
  assert.equal(scored.recall_at_k, 1);
}));

test('does not let a relation note the query never reached vouch for its sides', async () => fixture(async (root) => {
  // In a small vault a zero-score relation note still sits inside the top eight
  // by tie order. It did not match the query, so it has nothing to vouch with.
  seedContrastOnly(root);
  write(join(root, 'notes', 'refund.md'), '# 환불 규정\n\n환불은 7일 이내 접수한다.\n');
  const catalog = readFileSync(join(root, '_knowledge', 'catalog.jsonl'), 'utf8').trim().split('\n')
    .map((line) => JSON.parse(line))
    .filter((record) => !record.id.startsWith('filler-'));
  catalog.push({ id: 'refund', path: 'notes/refund.md', title: '환불 규정', summary: '환불 접수 기한' });
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(catalog));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const found = await searchIndex(root, '환불 규정', { limit: 5 });
  assert.equal(found.results[0].id, 'refund');
  assert.equal(found.relation_participant_promotions, 0,
    `promoted: ${found.relation_participant_promoted_ids.join(', ')}`);
  assert.ok(found.results.every((item) => item.relation_promotion !== 'relation-matched'));
}));

test('promotes a participant that matched only weakly, below a wall of distractors', async () => fixture(async (root) => {
  // The case a "did it match at all" guard gets wrong: the sides do match, and
  // are still unreachable. Every distractor answers more of the query's words
  // than the vendor notes do, so lexical rank alone buries them.
  const notes = [];
  write(join(root, 'notes', 'box-size-contrast.md'), '# 택배사별 박스 사이즈 코드가 다른 이유\n\n계약 시점의 운임표를 그대로 쓰기 때문이다.\n');
  notes.push({
    id: 'box-size-contrast',
    path: 'notes/box-size-contrast.md',
    title: '택배사별 박스 사이즈 코드가 다른 이유',
    type: 'relation',
    relation_type: 'contrasts',
    participants: ['hanjin', 'cj'],
    summary: '계약 부록 차이',
  });
  for (const [id, name] of [['hanjin', '한진'], ['cj', '씨제이']]) {
    write(join(root, 'notes', `${id}.md`), `# ${name} 벤더\n\n송장 채번과 정산 주기. 박스 사이즈 코드는 계약 부록에 있다.\n`);
    notes.push({ id, path: `notes/${id}.md`, title: `${name} 벤더`, summary: '벤더 연동 규격' });
  }
  for (let index = 0; index < 12; index += 1) {
    const id = `distractor-${index}`;
    write(join(root, 'notes', `${id}.md`), `# 택배사 코드 매핑 ${index}\n\n택배사 코드 체계와 사이즈 구분, 택배사별 차이 ${index}.\n`);
    notes.push({ id, path: `notes/${id}.md`, title: `택배사 코드 매핑 ${index}`, summary: '코드 매핑' });
  }
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(notes));
  write(join(root, '_knowledge', 'questions.jsonl'), jsonl([{
    id: 'box-size-code',
    question: '택배사별 박스 사이즈 코드가 왜 다른가',
    kind: 'comparison',
    required_note_ids: ['box-size-contrast', 'hanjin', 'cj'],
  }]));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const found = await searchIndex(root, '택배사별 박스 사이즈 코드가 왜 다른가', { limit: 5 });
  const order = found.results.map((item) => item.id);
  assert.equal(order[0], 'box-size-contrast', `unexpected order: ${order.join(', ')}`);
  for (const id of ['hanjin', 'cj']) {
    assert.ok(order.includes(id), `${id} missing: ${order.join(', ')}`);
  }
  // The sides did match, just too weakly to survive the wall, and they enter at
  // the tail of the window — retrievable, not ranked second. (Leaving a side
  // alone when it would come back on its own is covered by the cap test below.)
  const promoted = found.results.filter((item) => item.relation_promotion === 'relation-matched');
  assert.ok(promoted.length >= 1);
  assert.equal(found.relation_participant_promotions, promoted.length);
  for (const item of promoted) {
    assert.equal(item.lexical_match, true, `${item.id} did match, just too weakly`);
  }
  assert.deepEqual(order.slice(-promoted.length), promoted.map((item) => item.id), `unexpected order: ${order.join(', ')}`);

  const scored = await evalQuestions(root, { k: 5 });
  assert.equal(scored.questions[0].hit, true);
}));

// A contrast note that the query reaches only weakly on its own words, but that
// forward promotion lifts to the top through its participants.
function seedForwardPromotedContrast(root) {
  const notes = [];
  const filler = '계약 시점 운임표를 승계하고 정산 조건과 반품 규정, 집화 스케줄, 부피 계수를 다르게 적용한다. '.repeat(6);
  write(join(root, 'notes', 'box-size-contrast.md'), `# 계약 부록 승계 문제\n\n택배사별 박스 사이즈 코드가 왜 다른가에 대한 답이다. ${filler}\n`);
  notes.push({
    id: 'box-size-contrast',
    path: 'notes/box-size-contrast.md',
    title: '계약 부록 승계 문제',
    type: 'relation',
    relation_type: 'contrasts',
    participants: ['hanjin', 'cj', 'lotte'],
    summary: '계약 부록 차이',
  });
  for (const [id, name] of [['hanjin', '한진'], ['cj', '씨제이'], ['lotte', '롯데']]) {
    write(join(root, 'notes', `${id}.md`), `# ${name} 벤더 연동\n\n${name} 벤더 연동 규격. 박스 사이즈 코드는 계약 부록에 있다. ${'송장 채번과 집화, 반품 회수, 정산 주기, 에러 매핑, 주소 정제. '.repeat(5)}\n`);
    notes.push({ id, path: `notes/${id}.md`, title: `${name} 벤더 연동`, summary: '벤더 연동 규격' });
  }
  for (let index = 0; index < 30; index += 1) {
    const id = `distractor-${index}`;
    write(join(root, 'notes', `${id}.md`), `# 택배사 박스 사이즈 코드 매핑 ${index}\n\n택배사별 박스 사이즈 코드가 다른 규칙 ${index}.\n`);
    notes.push({ id, path: `notes/${id}.md`, title: `택배사 박스 사이즈 코드 매핑 ${index}`, summary: '코드 매핑' });
  }
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(notes));
  write(join(root, '_knowledge', 'questions.jsonl'), jsonl([{
    id: 'box-size-code',
    question: '택배사별 박스 사이즈 코드가 왜 다른가',
    kind: 'comparison',
    required_note_ids: ['box-size-contrast', 'hanjin', 'cj', 'lotte'],
  }]));
}

test('nominates participants off the fused order, not the lexical one', async () => fixture(async (root) => {
  // The relation note is buried in the lexical list — thirty distractors answer
  // more of the query's words — and reaches the top only because its own
  // participants promoted it. Judging it by lexical rank would disqualify it
  // from vouching for those same participants.
  seedForwardPromotedContrast(root);
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const found = await searchIndex(root, '택배사별 박스 사이즈 코드가 왜 다른가', { limit: 10 });
  const order = found.results.map((item) => item.id);
  assert.equal(order[0], 'box-size-contrast', `unexpected order: ${order.join(', ')}`);
  assert.equal(found.results[0].relation_promotion, 'participants-matched');
  assert.equal(found.relation_participant_promotions, 3);
  for (const id of ['hanjin', 'cj', 'lotte']) {
    assert.ok(order.includes(id), `${id} missing: ${order.join(', ')}`);
    assert.ok(found.results.find((item) => item.id === id).score < found.results[0].score);
  }

  const scored = await evalQuestions(root, { k: 10 });
  assert.equal(scored.recall_at_k, 1);
  assert.equal(scored.questions[0].hit, true);
}));

test('caps promotion at half the window and leaves retrievable sides alone', async () => fixture(async (root) => {
  seedForwardPromotedContrast(root);
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  // Three declared sides, a window of four: promotion may claim two slots.
  const capped = await searchIndex(root, '택배사별 박스 사이즈 코드가 왜 다른가', { limit: 4 });
  const promoted = capped.results.filter((item) => item.relation_promotion === 'relation-matched');
  assert.equal(promoted.length, 2);
  assert.equal(capped.results[0].id, 'box-size-contrast');
  assert.deepEqual(
    capped.results.slice(0, 2).map((item) => item.relation_promotion),
    ['participants-matched', null],
    'promotion must not take the top slots',
  );

  // A side that ranks on its own evidence is not moved to the tail.
  const found = await searchIndex(root, '한진 벤더 연동 규격', { limit: 5 });
  const hanjin = found.results.find((item) => item.id === 'hanjin');
  assert.equal(found.results[0].id, 'hanjin', `unexpected order: ${found.results.map((item) => item.id).join(', ')}`);
  assert.equal(hanjin.relation_promotion, null);
}));

test('does not re-promote participants the query already matched', async () => fixture(async (root) => {
  seedStockTables(root);
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const found = await searchIndex(root, '재고 수불부와 재고 변동표 차이', { limit: 5 });
  assert.equal(found.relation_promotions, 1);
  assert.equal(found.relation_participant_promotions, 0);
  assert.deepEqual(found.relation_participant_promoted_ids, []);
  assert.deepEqual(
    found.results.map((item) => item.relation_promotion),
    ['participants-matched', null, null],
  );
}));

function seedSettlementChunk(root, chunk) {
  write(join(root, 'notes', 'settlement.md'), '# 정산 정책\n\n정산은 일 단위로 처리한다.\n');
  write(join(root, 'notes', 'shipping.md'), '# 배송\n\n배송 추적.\n');
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl([
    { id: 'settlement', path: 'notes/settlement.md', title: '정산 정책', user_terms: ['정산 마감 화면'], source_symbols: ['SettlementJob.close'] },
    { id: 'shipping', path: 'notes/shipping.md', title: '배송' },
  ]));
  write(join(root, '_rag', 'chunks.jsonl'), jsonl([{ id: 'settlement#cutoff', note_id: 'settlement', text: '매일 23시에 확정하고 이후 수정은 익일 반영한다.', ...chunk }]));
}

test('lets a chunk be found by its parent note vocabulary and its own', async () => fixture(async (root) => {
  // A chunk is a passage cut out of a note, and the words that name the note —
  // the screen label, the job symbol — are rarely repeated inside the passage.
  // Contextual BM25 puts that context back; the catalog already holds it.
  seedSettlementChunk(root, { user_terms: ['야간 확정'] });
  await buildIndex(root, { provider: 'hash', dimensions: 128 });
  for (const query of ['정산 마감 화면', 'SettlementJob.close', '야간 확정']) {
    const found = await searchIndex(root, query, { limit: 5, group: 'none' });
    const chunk = found.results.find((item) => item.id === 'settlement#cutoff');
    assert.ok(chunk?.lexical_match, `${query}: ${found.results.map((item) => `${item.id}:${item.lexical_match}`).join(', ')}`);
  }
}));

test('prepends a chunk context and names the parent note as its embedding title', async () => fixture(async (root) => {
  const inputs = [];
  const ollama = await rerankerStub((body) => {
    inputs.push(...body.input);
    return { status: 200, body: { embeddings: body.input.map(() => [1, 0, 0, 0]) } };
  });
  try {
    seedSettlementChunk(root, { context: '정산 정책 중 일 마감 시각을 정한 부분이다.' });
    await buildIndex(root, { provider: 'ollama', model: 'embeddinggemma', ollamaUrl: ollama.url });
    const chunkInput = inputs.find((input) => input.includes('23시'));
    assert.ok(chunkInput.startsWith('title: 정산 정책 | text: '), chunkInput);
    assert.ok(chunkInput.indexOf('일 마감 시각') < chunkInput.indexOf('23시'), chunkInput);
  } finally {
    await ollama.close();
  }
  await buildIndex(root, { provider: 'hash', dimensions: 128 });
  const lexical = await searchIndex(root, '마감 시각', { limit: 5, group: 'none' });
  assert.ok(lexical.results.find((item) => item.id === 'settlement#cutoff')?.lexical_match);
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

test('filters search and list by domain, doc_type, section, and path prefix', async () => fixture(async (root) => {
  write(join(root, 'notes', 'a.md'), '# 상품 정책 A\n\n상품 등록 규칙.\n');
  write(join(root, 'notes', 'b.md'), '# 상품 사건 B\n\n상품 장애 기록.\n');
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl([
    { id: 'a', path: 'notes/a.md', title: '상품 정책 A', domain: 'goods', doc_type: '정책' },
    { id: 'b', path: 'notes/b.md', title: '상품 사건 B', domain: 'goods', doc_type: '사건' },
  ]));
  write(join(root, '_rag', 'chunks.jsonl'), jsonl([
    { id: 'a-claim', note_id: 'a', text: '상품 코드가 아니라 표시명을 키로 쓴다.', source_ref: 'notes/a.md#claim', metadata: { section: '주장', doc_type: '정책', domain: 'goods' } },
  ]));
  await buildIndex(root, { provider: 'hash', dimensions: 64 });

  const policy = await searchIndex(root, '상품', { docType: '정책', group: 'none' });
  assert.deepEqual(policy.results.map((item) => item.id).sort(), ['a', 'a-claim']);
  const claim = await searchIndex(root, '상품', { section: '주장' });
  assert.deepEqual(claim.results.map((item) => item.id), ['a-claim']);

  const listed = listDocuments(root, { domain: 'goods', kind: 'note' });
  assert.deepEqual(listed.results.map((item) => item.id), ['a', 'b']);
  assert.equal(listed.results[0].doc_type, '정책');
  assert.throws(() => listDocuments(root, {}), /at least one filter/);

  const status = indexStatus(root);
  assert.ok(status.filters.metadata_keys_seen.includes('doc_type'));
}));

// A stand-in for an OpenAI-compatible `/v1/embeddings`: records each request and
// answers with a fixed 4-d vector per input, listed in reverse `index` order.
function embeddingsStub(status = 200) {
  const requests = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      requests.push({ url: request.url, auth: request.headers.authorization, body: JSON.parse(body) });
      response.writeHead(status, { 'content-type': 'application/json' });
      if (status !== 200) return response.end('{"error":"nope"}');
      const data = JSON.parse(body).input.map((_, index) => ({ index, embedding: [1, index, 0, 0] })).reverse();
      return response.end(JSON.stringify({ data }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${server.address().port}`,
      requests,
      close: () => new Promise((done) => server.close(done)),
    }));
  });
}

function oneNoteVault(root) {
  write(join(root, 'notes', 'pay.md'), '# 결제 승인\n\n결제 승인 재시도 정책.\n');
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl([{ id: 'pay', path: 'notes/pay.md', title: '결제 승인' }]));
}

function readMeta(root) {
  const db = new DatabaseSync(join(root, '.knowledge', 'knowledge.sqlite'), { readOnly: true });
  const metadata = Object.fromEntries(db.prepare('SELECT key, value FROM metadata').all().map((row) => [row.key, row.value]));
  db.close();
  return metadata;
}

test('openai provider posts to /v1/embeddings with e5 prompts and records the prompt id only', async () => fixture(async (root) => {
  const stub = await embeddingsStub();
  try {
    oneNoteVault(root);
    const built = await buildIndex(root, {
      provider: 'openai', model: 'intfloat/multilingual-e5-base', embedUrl: `${stub.url}/v1/`, embedApiKey: 'secret-key',
    });
    assert.equal(built.embedding_provider, 'openai');
    const [request] = stub.requests;
    assert.equal(request.url, '/v1/embeddings');
    assert.equal(request.auth, 'Bearer secret-key');
    assert.equal(request.body.model, 'intfloat/multilingual-e5-base');
    for (const input of request.body.input) assert.ok(input.startsWith('passage: '), input);

    const metadata = readMeta(root);
    assert.equal(metadata.embedding_prompt, 'e5-v1');
    assert.equal(metadata.embedding_provider, 'openai');
    assert.ok(!JSON.stringify(metadata).includes('secret-key'));
    assert.ok(!JSON.stringify(metadata).includes(stub.url));

    stub.requests.length = 0;
    await searchIndex(root, '결제 승인', { embedUrl: stub.url, embedApiKey: 'secret-key' });
    assert.equal(stub.requests[0].body.input[0], 'query: 결제 승인');
  } finally {
    await stub.close();
  }
}));

test('openai provider parses data[].embedding in index order and errors on non-2xx', async () => {
  const stub = await embeddingsStub();
  try {
    await fixture(async (root) => {
      oneNoteVault(root);
      // No key: no Authorization header; a model without e5 gets no prefix.
      await buildIndex(root, { provider: 'openai', model: 'plain-model', embedUrl: stub.url });
      assert.equal(stub.requests[0].auth, undefined);
      assert.ok(!stub.requests[0].body.input[0].startsWith('passage: '));
      const db = new DatabaseSync(join(root, '.knowledge', 'knowledge.sqlite'), { readOnly: true });
      const row = db.prepare('SELECT embedding FROM documents WHERE embedding IS NOT NULL ORDER BY rowid LIMIT 1').get();
      db.close();
      const bytes = Buffer.from(row.embedding);
      const vector = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      // input 0 was answered [1,0,0,0] though the stub listed it last; the vector is unit-length.
      assert.equal(vector.length, 4);
      assert.ok(Math.abs(vector[0] - 1) < 1e-6 && vector[1] === 0);
    });
  } finally {
    await stub.close();
  }
  const failing = await embeddingsStub(503);
  try {
    await fixture(async (root) => {
      oneNoteVault(root);
      await assert.rejects(buildIndex(root, { provider: 'openai', model: 'm', embedUrl: failing.url }), /503/);
    });
  } finally {
    await failing.close();
  }
});

test('embed.* in _knowledge/config.json drives the openai provider with no env', async () => fixture(async (root) => {
  const stub = await embeddingsStub();
  const saved = ['KNOWLEDGE_EMBED_PROVIDER', 'KNOWLEDGE_EMBED_URL', 'KNOWLEDGE_EMBED_API_KEY', 'KNOWLEDGE_EMBED_MODEL']
    .map((key) => [key, process.env[key]]);
  for (const [key] of saved) delete process.env[key];
  try {
    oneNoteVault(root);
    write(join(root, '_knowledge', 'config.json'), JSON.stringify({
      embed: { provider: 'openai', url: stub.url, api_key: 'file-key', model: 'intfloat/multilingual-e5-base' },
    }));
    // parseArgs leaves provider unset so the file can supply it.
    assert.equal(parseArgs(['index']).provider, null);
    const built = await buildIndex(root, parseArgs(['index']));
    assert.equal(built.embedding_provider, 'openai');
    assert.equal(stub.requests[0].url, '/v1/embeddings');
    assert.equal(stub.requests[0].auth, 'Bearer file-key');

    // Env outranks the file.
    process.env.KNOWLEDGE_EMBED_API_KEY = 'env-key';
    stub.requests.length = 0;
    await buildIndex(root, { reuseEmbeddings: false });
    assert.equal(stub.requests[0].auth, 'Bearer env-key');
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await stub.close();
  }
}));

test('an e5 model behind an openai endpoint gets windows that fit its 512 tokens', async () => fixture(async (root) => {
  const stub = await embeddingsStub();
  try {
    write(join(root, 'notes', 'long.md'), `# 긴 노트\n\n${'결제 승인 재시도 정책을 설명한다. '.repeat(120)}\n`);
    write(join(root, '_knowledge', 'catalog.jsonl'), jsonl([{ id: 'long', path: 'notes/long.md', title: '긴 노트' }]));
    const built = await buildIndex(root, { provider: 'openai', model: 'intfloat/multilingual-e5-base', embedUrl: stub.url });
    assert.equal(built.embedding_context_chars, 460);
    assert.equal(built.documents_windowed, 1);
    const inputs = stub.requests.flatMap((request) => request.body.input);
    assert.ok(inputs.length > 1);
    for (const input of inputs) assert.ok(input.length <= 460, `${input.length} chars`);
  } finally {
    await stub.close();
  }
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

test('e5 prompt family is selected for openai e5 models only', () => {
  const prompt = embeddingPrompt('openai', 'intfloat/multilingual-e5-base');
  assert.equal(prompt.id, 'e5-v1');
  assert.equal(prompt.query('환불'), 'query: 환불');
  assert.equal(prompt.document('결제', '재시도'), 'passage: 결제\n재시도');
  assert.equal(promptById('e5-v1').id, 'e5-v1');
  assert.equal(embeddingPrompt('openai', 'text-embedding-3-small'), null);
  assert.equal(embeddingPrompt('hash', 'intfloat/multilingual-e5-base'), null);
});

// ---- sqlite-vector: the extension path and its JS fallback ----

const LIBRARY = vectorLibraryPath();
const noLibrary = LIBRARY && existsSync(LIBRARY) ? false : 'sqlite-vector library absent: set KNOWLEDGE_SQLITE_VECTOR to it';

// [id, score, semantic_score] as the 29462a33 engine answered on vectorSeed(), hash
// provider, lexical weight 0.3. Recorded from that engine, never from this one.
const RECORDED = {
  '결제 승인': [['payments', 0.01639344, 0.487786], ['shipping', 0.01111111, 0.005261], ['checkout', 0.0109375, 0]],
  'shipping tracking status': [['shipping', 0.01639344, 0.568536], ['checkout', 0.01129032, 0.045436], ['payment-retry', 0.01111111, -0.003727]],
};

function vectorSeed(root) {
  write(join(root, 'notes', 'payments.md'), '# Payments\n\n결제 승인은 PaymentService가 담당한다.\n');
  write(join(root, 'notes', 'shipping.md'), '# Shipping\n\n배송 추적과 택배 상태를 설명한다.\n');
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl([
    { id: 'payments', path: 'notes/payments.md', title: 'Payment Authorization', summary: '결제 승인 처리' },
    { id: 'shipping', path: 'notes/shipping.md', title: 'Shipping Tracking', summary: '배송 조회' },
  ]));
  write(join(root, '_rag', 'chunks.jsonl'), jsonl([
    { id: 'payment-retry', note_id: 'payments', title: 'Payment retry policy', text: '결제 승인 실패는 세 번 재시도한 뒤 수동 검토 큐로 보낸다.' },
  ]));
  // `bare-node` has no body: it must never get a semantic score.
  write(join(root, '_graph', 'nodes.jsonl'), jsonl([{ id: 'checkout', canonical_name: 'CheckoutService' }, { id: 'bare-node' }]));
}

function addNote(root, id, title) {
  write(join(root, '_rag', 'chunks.jsonl'), jsonl([{ id, title, text: `${title} 본문` }]));
}

async function withLibrary(value, run) {
  const before = process.env.KNOWLEDGE_SQLITE_VECTOR;
  const set = (next) => {
    if (next === undefined) delete process.env.KNOWLEDGE_SQLITE_VECTOR;
    else process.env.KNOWLEDGE_SQLITE_VECTOR = next;
  };
  set(value);
  try {
    return await run();
  } finally {
    set(before);
  }
}

const brief = (found) => found.results.map((item) => [item.id, item.score, item.semantic_score]);

async function assertRecorded(root, options, path) {
  for (const [query, expected] of Object.entries(RECORDED)) {
    const found = await searchIndex(root, query, { lexicalWeight: 0.3, ...options });
    assert.deepEqual(brief(found), expected, query);
    assert.equal(found.vector_path, path);
  }
}

for (const [name, library, state] of [
  ['switched off', () => 'off', /is off/],
  ['a missing path', (dir) => join(dir, 'missing', 'absent.bin'), /not installed/],
  ['a file that is not a library', (dir) => join(dir, 'junk.so'), /failed to load/],
]) {
  test(`with the extension ${name}, build and search answer through JS as before`, () => fixture(async (root) => {
    vectorSeed(root);
    write(join(root, 'junk.so'), 'not a library');
    await withLibrary(library(root), async () => {
      const built = await buildIndex(root, { provider: 'hash' });
      assert.equal(built.vector.state, 'js');
      assert.match(built.vector.reason, state);
      assert.deepEqual(indexStatus(root).vector, built.vector);
      await assertRecorded(root, {}, 'js');
      const found = await searchIndex(root, '결제 승인');
      assert.equal(typeof found.vector_error, name.startsWith('a file') ? 'string' : 'undefined');
      assert.ok(!('vector' in found));
      await assert.rejects(searchIndex(root, '결제 승인', { vectorPath: 'vec0' }), (error) => /sqlite-vector/.test(error.message) && state.test(error.message));
      assert.equal(built.vector.install, null);
    });
  }));
}

test('the extension answers as recorded and equals JS at every limit, filter and grouping', { skip: noLibrary }, () => fixture(async (root) => {
  vectorSeed(root);
  const built = await buildIndex(root, { provider: 'hash' });
  assert.deepEqual(built.vector, { state: 'sqlite-vector', reason: null, install: null });
  assert.deepEqual(indexStatus(root).vector, built.vector);
  await assertRecorded(root, { vectorPath: 'vec0' }, 'sqlite-vector');
  await assertRecorded(root, {}, 'sqlite-vector');
  await assertRecorded(root, { vectorPath: 'js' }, 'js');
  for (const limit of [5, 8, 50]) {
    for (const extra of [{}, { kind: 'note' }, { group: 'none' }]) {
      for (const query of Object.keys(RECORDED)) {
        const options = { limit, lexicalWeight: 0.3, ...extra };
        const { vector_path: fast, ...left } = await searchIndex(root, query, { ...options, vectorPath: 'vec0' });
        const { vector_path: slow, ...right } = await searchIndex(root, query, { ...options, vectorPath: 'js' });
        assert.deepEqual([fast, slow], ['sqlite-vector', 'js']);
        assert.deepEqual(left, right);
      }
    }
  }
  const all = await searchIndex(root, 'bare-node', { vectorPath: 'vec0', limit: 50 });
  assert.equal(all.results.find((item) => item.id === 'bare-node').semantic_score, null);
  assert.ok(all.results.filter((item) => item.id !== 'bare-node').every((item) => item.semantic_score !== null));
}));

test('only documents holds float vectors; the added vector data is int8', { skip: noLibrary }, () => fixture(async (root) => {
  vectorSeed(root);
  const built = await buildIndex(root, { provider: 'hash' });
  const db = new DatabaseSync(built.database, { readOnly: true });
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%vector%'").all().map((row) => row.name);
  assert.deepEqual(tables.sort(), ['_sqliteai_vector', 'vector0_documents_embedding']);
  const bytes = db.prepare('SELECT * FROM vector0_documents_embedding').all()
    .flatMap((row) => Object.values(row)).reduce((sum, value) => sum + (value?.byteLength ?? 0), 0);
  db.close();
  assert.ok(bytes > 0 && bytes < built.documents * (384 + 16), `${bytes} bytes`);

  // A rebuild without the extension leaves none of it behind.
  await withLibrary('off', () => buildIndex(root, { provider: 'hash' }));
  const after = new DatabaseSync(built.database, { readOnly: true });
  assert.deepEqual(after.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%vector%'").all(), []);
  after.close();
}));

test('an index built with the extension answers without it, and the reverse', { skip: noLibrary }, () => fixture(async (root) => {
  vectorSeed(root);
  await buildIndex(root, { provider: 'hash' });
  await withLibrary('off', () => assertRecorded(root, {}, 'js'));
  await withLibrary('off', () => buildIndex(root, { provider: 'hash' }));
  await assertRecorded(root, {}, 'js');
  const found = await searchIndex(root, '결제 승인');
  assert.ok(!('vector_error' in found));
  assert.match(indexStatus(root).vector.reason, /run index again/);
  await assert.rejects(searchIndex(root, '결제 승인', { vectorPath: 'vec0' }), /sqlite-vector.*run index again/);
}));

test('an index laid out as the 29462a33 engine made it still answers through JS', () => fixture(async (root) => {
  vectorSeed(root);
  // A build without the extension stands in for that engine: the tables and metadata
  // keys below were read from an index it wrote.
  const { database } = await withLibrary('off', () => buildIndex(root, { provider: 'hash' }));
  const db = new DatabaseSync(database, { readOnly: true });
  const names = (sql) => db.prepare(sql).all().map((row) => row.name);
  assert.deepEqual(names("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'documents_*' ORDER BY name"),
    ['document_relations', 'documents', 'graph_edges', 'graph_nodes', 'metadata']);
  assert.deepEqual(names('SELECT key AS name FROM metadata ORDER BY key'), [
    'embedding_context_chars', 'embedding_dimensions', 'embedding_model', 'embedding_prompt', 'embedding_provider',
    'indexed_at', 'knowledge_root', 'schema_version', 'source_fingerprint',
  ]);
  db.close();
  await assertRecorded(root, {}, 'js');
}));

test('a quantize failure still leaves a searchable index',{ skip: noLibrary }, () => fixture(async (root) => {
  vectorSeed(root);
  // Vectors of two sizes: the extension cannot quantize them, JS skips the odd ones.
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => response.end(JSON.stringify({
      embeddings: JSON.parse(body).input.map((text) => (text.includes('Shipping') ? [1, 0, 0] : [1, 0, 0, 0])),
    })));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const ollamaUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const built = await buildIndex(root, { provider: 'ollama', ollamaUrl });
    assert.equal(built.vector.state, 'js');
    assert.match(built.vector.reason, /quantize failed/);
    const found = await searchIndex(root, 'Payment', { ollamaUrl });
    assert.equal(found.vector_path, 'js');
    assert.equal(found.results[0].note_id, 'payments');
  } finally {
    server.close();
  }
}));

const usual = noLibrary ? 'js' : 'sqlite-vector';
const ids = async (root, query, options) => {
  const found = await searchIndex(root, query, { limit: 50, ...options });
  assert.equal(found.vector_path, usual);
  assert.ok(!('vector_error' in found), found.vector_error);
  return found.results.filter((item) => item.semantic_score !== null).map((item) => item.id);
};

test('a kept connection answers from the new content after every kind of rebuild', () => fixture(async (root) => {
  vectorSeed(root);
  const { database } = await buildIndex(root, { provider: 'hash' });
  assert.ok((await ids(root, 'ledger')).includes('payment-retry'));

  addNote(root, 'same-process', 'ledger one');
  await buildIndex(root, { provider: 'hash' });
  assert.ok(!existsSync(`${database}-wal`) || statSync(`${database}-wal`).size === 0);
  assert.ok((await ids(root, 'ledger')).includes('same-process'));

  addNote(root, 'child-process', 'ledger two');
  execFileSync(process.execPath, ['--no-warnings', fileURLToPath(new URL('./sqlite-knowledge.mjs', import.meta.url)), 'index', '--root', root, '--provider', 'hash']);
  const after = await ids(root, 'ledger');
  assert.ok(after.includes('child-process') && !after.includes('same-process'));

  addNote(root, 'other-dimension', 'ledger three');
  await buildIndex(root, { provider: 'hash', dimensions: 128 });
  assert.ok((await ids(root, 'ledger')).includes('other-dimension'));

  for (const suffix of ['', '-wal', '-shm']) rmSync(`${database}${suffix}`, { force: true });
  await assert.rejects(searchIndex(root, 'ledger'), /not found/);
  addNote(root, 'recreated', 'ledger four');
  await buildIndex(root, { provider: 'hash' });
  assert.ok((await ids(root, 'ledger')).includes('recreated'));
}));

test('every search answers while another process rebuilds the index', () => fixture(async (root) => {
  // Enough rows that writing them is most of a rebuild.
  write(join(root, '_rag', 'chunks.jsonl'), jsonl(
    Array.from({ length: 400 }, (unused, index) => ({ id: `c${index}`, title: `ledger ${index}`, text: `ledger 본문 ${index}` })),
  ));
  await buildIndex(root, { provider: 'hash' });
  const stop = join(root, 'stop');
  // Rebuilds until told to stop; the deadline ends it if this process dies first.
  const child = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', `
    import { existsSync } from 'node:fs';
    import { buildIndex } from ${JSON.stringify(new URL('./sqlite-knowledge.mjs', import.meta.url).href)};
    const end = Date.now() + 120_000;
    while (!existsSync(${JSON.stringify(stop)}) && Date.now() < end) {
      await buildIndex(${JSON.stringify(root)}, { provider: 'hash' });
      process.stdout.write('.');
    }
  `], { stdio: ['ignore', 'pipe', 'pipe'] });
  let rebuilds = 0;
  let stderr = '';
  child.stdout.on('data', (chunk) => { rebuilds += chunk.length; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const closed = new Promise((done) => child.on('close', done));
  const failures = [];
  let searches = 0;
  try {
    // Counted in work, not time, so a loaded machine overlaps as much as an idle one.
    while (child.exitCode === null && (rebuilds < 10 || searches < 200)) {
      try {
        const found = await searchIndex(root, 'ledger');
        if (!found.results.length) failures.push('no results');
      } catch (error) {
        failures.push(error.message);
      }
      searches += 1;
      await new Promise((done) => setImmediate(done));
    }
    writeFileSync(stop, '');
    assert.equal(await closed, 0, stderr);
  } finally {
    child.kill('SIGKILL');
    await closed;
  }
  assert.ok(rebuilds >= 10, `${rebuilds} rebuilds`);
  assert.equal(failures.length, 0, `${failures.length} of ${searches} searches failed: ${[...new Set(failures)].join(' | ')}`);
}));

async function withCache(value, run) {
  const before = process.env.KNOWLEDGE_CACHE;
  const set = (next) => {
    if (next === undefined) delete process.env.KNOWLEDGE_CACHE;
    else process.env.KNOWLEDGE_CACHE = next;
  };
  set(value);
  try {
    return await run();
  } finally {
    set(before);
  }
}

// Cache off: both searches must reach the server to be held there.
test('two searches that span a rebuild both answer from the new content',() => withCache('off', () => fixture(async (root) => {
  vectorSeed(root);
  const held = [];
  let hold = false;
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const answer = () => response.end(JSON.stringify({ embeddings: JSON.parse(body).input.map(() => [1, 0, 0, 0]) }));
      if (hold && body.includes('task: search result')) held.push(answer);
      else answer();
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const ollamaUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await buildIndex(root, { provider: 'ollama', ollamaUrl });
    await ids(root, 'ledger', { ollamaUrl });
    hold = true;
    const searches = [ids(root, 'ledger', { ollamaUrl }), ids(root, 'ledger', { ollamaUrl })];
    while (held.length < 2) await new Promise((done) => setTimeout(done, 5));
    addNote(root, 'mid-search', 'ledger');
    await buildIndex(root, { provider: 'hash' });
    held.forEach((answer) => answer());
    for (const found of await Promise.all(searches)) assert.ok(found.includes('mid-search'));
  } finally {
    server.close();
  }
})));

test('a reader that opens before quantizing ends does not stay on JS', { skip: noLibrary }, () => fixture(async (root) => {
  vectorSeed(root);
  const { database } = await buildIndex(root, { provider: 'hash' });
  const other = new DatabaseSync(database);
  const keys = other.prepare("SELECT key, value FROM metadata WHERE key LIKE 'vector%'").all();
  assert.equal(keys.length, 2);
  // The state between the content commit and the end of quantizing: no vector keys yet.
  other.exec("DELETE FROM metadata WHERE key LIKE 'vector%'");
  assert.equal((await searchIndex(root, '결제 승인')).vector_path, 'js');
  for (const { key, value } of keys) other.prepare('INSERT INTO metadata(key, value) VALUES (?, ?)').run(key, value);
  other.close();
  assert.equal((await searchIndex(root, '결제 승인')).vector_path, 'sqlite-vector');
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

// ---- index-time auto-install of sqlite-vector ----

const CLI = fileURLToPath(new URL('./sqlite-knowledge.mjs', import.meta.url));
const LIB_NAME = `vector.${{ darwin: 'dylib', win32: 'dll' }[process.platform] || 'so'}`;

// A registry that counts every request and answers 404.
async function countingRegistry(run) {
  const state = { count: 0 };
  const server = createServer((request, response) => {
    state.count += 1;
    response.writeHead(404);
    response.end('missing');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  state.url = `http://127.0.0.1:${server.address().port}/`;
  try {
    return await run(state);
  } finally {
    await new Promise((done) => server.close(done));
  }
}

// Async, because the stub registry lives in this process.
function cli(args, env) {
  return new Promise((resolve) => {
    execFile(process.execPath, ['--no-warnings', CLI, ...args], { env: { ...process.env, ...env } },
      (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
  });
}

// One MCP request through a `serve` child; resolves with its stdout and stderr.
function mcpCall(root, env, params) {
  const child = spawn(process.execPath, ['--no-warnings', CLI, 'serve', '--root', root], { env: { ...process.env, ...env } });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const closed = new Promise((done) => child.on('close', done));
  child.stdin.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params })}\n`);
  return closed.then(() => ({ stdout, stderr }));
}

test('an index with the library missing tries one install, warns once and searches on JS', () => fixture(async (root) => {
  vectorSeed(root);
  await countingRegistry(async (registry) => {
    const env = { KNOWLEDGE_SQLITE_VECTOR: join(root, 'lib', LIB_NAME), npm_config_registry: registry.url };
    const indexed = await cli(['index', '--root', root, '--provider', 'hash'], env);
    assert.equal(indexed.code, 0, indexed.stderr);
    assert.equal(indexed.stderr.match(/auto-install failed/g).length, 1, indexed.stderr);
    assert.match(indexed.stderr, /Retry: node ".*knowledge-vector\.mjs" install/);
    const result = JSON.parse(indexed.stdout);
    assert.equal(result.vector.state, 'js');
    assert.match(result.vector.reason, /^sqlite-vector auto-install failed: /);
    assert.match(result.vector.install, /knowledge-vector\.mjs" install/);
    assert.equal(registry.count, 1);
    const found = JSON.parse((await cli(['search', '결제 승인', '--root', root], env)).stdout);
    assert.equal(found.vector_path, 'js');
    assert.ok(found.results.length > 0);
  });
}));

test('KNOWLEDGE_SQLITE_VECTOR=off never asks the registry and prints no warning', () => fixture(async (root) => {
  vectorSeed(root);
  await countingRegistry(async (registry) => {
    const indexed = await cli(['index', '--root', root, '--provider', 'hash'],
      { KNOWLEDGE_SQLITE_VECTOR: 'off', npm_config_registry: registry.url });
    assert.equal(indexed.code, 0, indexed.stderr);
    assert.equal(indexed.stderr, '');
    assert.match(JSON.parse(indexed.stdout).vector.reason, /off/);
    assert.equal(registry.count, 0);
  });
}));

test('MCP knowledge_index with a refused registry still answers valid JSON on stdout', () => fixture(async (root) => {
  vectorSeed(root);
  const env = { KNOWLEDGE_SQLITE_VECTOR: join(root, 'lib', LIB_NAME), npm_config_registry: 'http://127.0.0.1:9/' };
  const { stdout, stderr } = await mcpCall(root, env, { name: 'knowledge_index', arguments: { provider: 'hash' } });
  const lines = stdout.trim().split('\n');
  assert.equal(lines.length, 1, stdout);
  assert.equal(JSON.parse(lines[0]).result.structuredContent.vector.state, 'js');
  assert.equal(stderr.match(/auto-install failed/g).length, 1, stderr);
}));

test('status for a misnamed override names the required file and offers no install command', () => fixture(async (root) => {
  vectorSeed(root);
  await withLibrary('off', () => buildIndex(root, { provider: 'hash' }));
  const status = await cli(['status', '--root', root], { KNOWLEDGE_SQLITE_VECTOR: join(root, 'lib', 'other.bin') });
  assert.equal(status.code, 0, status.stderr);
  const { vector } = JSON.parse(status.stdout);
  assert.ok(vector.reason.endsWith(`must name a file called ${LIB_NAME}`), vector.reason);
  assert.equal(vector.install, null);
}));

test('search, status and MCP reads never ask the registry, even with the library missing', () => fixture(async (root) => {
  vectorSeed(root);
  await withLibrary('off', () => buildIndex(root, { provider: 'hash' }));
  await countingRegistry(async (registry) => {
    const env = { KNOWLEDGE_SQLITE_VECTOR: join(root, 'lib', LIB_NAME), npm_config_registry: registry.url };
    const searched = await cli(['search', '결제 승인', '--root', root], env);
    assert.equal(searched.code, 0, searched.stderr);
    assert.equal(JSON.parse(searched.stdout).vector_path, 'js');
    const status = await cli(['status', '--root', root], env);
    assert.equal(status.code, 0, status.stderr);
    assert.match(JSON.parse(status.stdout).vector.reason, /next index tries to install it/);
    assert.ok(JSON.parse(status.stdout).vector.install.includes(fileURLToPath(new URL('./knowledge-vector.mjs', import.meta.url))));
    assert.match(JSON.parse(status.stdout).vector.install, /knowledge-vector\.mjs" install/);
    const { stdout } = await mcpCall(root, env, { name: 'knowledge_search', arguments: { query: '결제 승인' } });
    assert.ok(JSON.parse(stdout.trim()).result.structuredContent.results.length > 0);
    assert.equal(registry.count, 0);
  });
}));
