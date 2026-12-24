import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { embeddingsStub, fixture, jsonl, oneNoteVault, rerankerStub, seed, write } from './fixtures/engine-kit.mjs';
import {
  buildIndex,
  embeddingPrompt,
  parseArgs,
  promptById,
  searchIndex,
  textWindows,
} from './sqlite-knowledge.mjs';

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
    // The build also embeds the evidence probes, which are queries, not windows.
    const windows = inputs.filter((input) => !input.startsWith('task: search result'));
    assert.ok(windows.length > 1);
    for (const input of windows) {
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

test('e5 prompt family is selected for openai e5 models only', () => {
  const prompt = embeddingPrompt('openai', 'intfloat/multilingual-e5-base');
  assert.equal(prompt.id, 'e5-v1');
  assert.equal(prompt.query('환불'), 'query: 환불');
  assert.equal(prompt.document('결제', '재시도'), 'passage: 결제\n재시도');
  assert.equal(promptById('e5-v1').id, 'e5-v1');
  assert.equal(embeddingPrompt('openai', 'text-embedding-3-small'), null);
  assert.equal(embeddingPrompt('hash', 'intfloat/multilingual-e5-base'), null);
});
