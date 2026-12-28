import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { fixture, jsonl, write } from './fixtures/engine-kit.mjs';
import { openIndex } from './sqlite-db.mjs';
import { buildIndex, callMcpTool, parseArgs, searchIndex } from './sqlite-knowledge.mjs';
import { DEFAULT_MMR, diversify, mmrSetting } from './sqlite-search.mjs';
import { bufferVector, cosine } from './sqlite-vector.mjs';

const QUERY = '결제 승인 재시도';
// One string, written into both duplicate notes, so their vectors are identical.
const SHARED_TITLE = '결제 승인 재시도';
const SHARED_BODY = '결제 승인 재시도 정책은 세 번까지 재시도한 뒤 수동 검토 큐로 보낸다.';

async function withEnv(value, run) {
  const before = process.env.KNOWLEDGE_MMR;
  if (value === undefined) delete process.env.KNOWLEDGE_MMR;
  else process.env.KNOWLEDGE_MMR = value;
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env.KNOWLEDGE_MMR;
    else process.env.KNOWLEDGE_MMR = before;
  }
}

async function duplicateVault(root) {
  const notes = [];
  const add = (id, title, body) => {
    write(join(root, 'notes', `${id}.md`), `# ${title}\n\n${body}\n`);
    notes.push({ id, path: `notes/${id}.md`, title });
  };
  add('a', SHARED_TITLE, SHARED_BODY);
  add('a2', SHARED_TITLE, SHARED_BODY);
  add('b', '결제 승인 감사', '결제 승인 기록은 감사 로그에 남긴다.');
  add('c', '배송 추적', '택배 상태 조회 화면 설명.');
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(notes));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });
}

test('MMR keeps one of two verbatim duplicates and brings in a distinct match', async () => fixture(async (root) => {
  await duplicateVault(root);
  await withEnv(undefined, async () => {
    const options = { limit: 2, lexicalWeight: 0.3 };
    const off = await searchIndex(root, QUERY, { ...options, mmr: 'off' });
    const offIds = off.results.map((item) => item.id);
    assert.ok(offIds.includes('a') && offIds.includes('a2'), `off top 2: ${offIds}`);

    const on = await searchIndex(root, QUERY, { ...options, mmr: 0.5 });
    const ids = on.results.map((item) => item.id);
    assert.equal(ids.length, 2);
    assert.equal(ids.filter((id) => id === 'a' || id === 'a2').length, 1, `on top 2: ${ids}`);
    assert.ok(ids.includes('b'), `on top 2: ${ids}`);
  });
}));

test('group none: near-duplicate sibling windows no longer fill the window', async () => fixture(async (root) => {
  const paragraph = '결제 승인 재시도 정책은 세 번까지 재시도한 뒤 수동 검토 큐로 보낸다.';
  write(join(root, 'notes', 'long.md'), `# 결제 승인 재시도\n\n${paragraph}\n`);
  write(join(root, 'notes', 'other.md'), '# 결제 승인 감사\n\n결제 승인 기록은 감사 로그에 남긴다.\n');
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl([
    { id: 'long', path: 'notes/long.md', title: '결제 승인 재시도' },
    { id: 'other', path: 'notes/other.md', title: '결제 승인 감사' },
  ]));
  write(join(root, '_rag', 'chunks.jsonl'), jsonl([1, 2, 3].map((index) => ({
    id: `long-w${index}`, note_id: 'long', title: '결제 승인 재시도', text: paragraph, source_ref: `notes/long.md#w${index}`,
  }))));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const { db } = openIndex(root);
  let siblings;
  try {
    siblings = db.prepare("SELECT embedding FROM documents WHERE kind = 'chunk' AND note_id = 'long' ORDER BY rowid").all()
      .map((row) => bufferVector(row.embedding));
  } finally {
    db.close();
  }
  assert.ok(siblings.length >= 2, 'fixture needs two sibling windows');
  assert.ok(cosine(siblings[0], siblings[1]) >= 0.9, `sibling cosine ${cosine(siblings[0], siblings[1])}`);

  await withEnv(undefined, async () => {
    const options = { limit: 3, group: 'none', lexicalWeight: 0.3 };
    const off = await searchIndex(root, QUERY, { ...options, mmr: 'off' });
    assert.deepEqual(off.results.map((item) => item.note_id), ['long', 'long', 'long']);
    const on = await searchIndex(root, QUERY, { ...options, mmr: 0.3 });
    assert.ok(on.results.some((item) => item.note_id === 'other'), `on: ${on.results.map((item) => item.id)}`);
  });
}));

test('off, KNOWLEDGE_MMR=off and no setting are the same path with no mmr key', async () => fixture(async (root) => {
  await duplicateVault(root);
  const options = { limit: 3, lexicalWeight: 0.3 };
  assert.equal(DEFAULT_MMR, 'off');
  const none = await withEnv(undefined, () => searchIndex(root, QUERY, options));
  const explicit = await withEnv(undefined, () => searchIndex(root, QUERY, { ...options, mmr: 'off' }));
  const env = await withEnv('off', () => searchIndex(root, QUERY, options));
  assert.equal('mmr' in none, false);
  assert.deepEqual(explicit, none);
  assert.deepEqual(env, none);

  const on = await withEnv(undefined, () => searchIndex(root, QUERY, { ...options, mmr: 0.9 }));
  assert.ok(on.mmr.lambda >= 0 && on.mmr.lambda <= 1);
  assert.equal(on.mmr.lambda, 0.9);
  assert.ok(Number.isInteger(on.mmr.pool));
}));

test('diversify never demotes the top item and keeps ties in input order', () => {
  const vector = (...values) => Float32Array.from(values);
  const items = [
    { rowid: 1, score: 1 }, { rowid: 2, score: 0.9 }, { rowid: 3, score: 0.5 }, { rowid: 4, score: 0.1 },
  ];
  const vectors = new Map([[1, vector(1, 0)], [2, vector(1, 0)], [3, vector(0, 1)], [4, vector(1, 0)]]);
  for (const lambda of [0, 0.3, 0.5, 0.9, 1]) {
    assert.equal(diversify(items, vectors, lambda, 4)[0].rowid, 1, `lambda ${lambda}`);
  }
  // The near-duplicate of the top item gives way to the distinct one.
  assert.deepEqual(diversify(items, vectors, 0.5, 4).map((item) => item.rowid), [1, 3, 2, 4]);
  // Lambda 1 is pure relevance: the input order stands.
  assert.deepEqual(diversify(items, vectors, 1, 4).map((item) => item.rowid), [1, 2, 3, 4]);
  // Missing vectors count as no similarity: nothing is penalised, order stands.
  assert.deepEqual(diversify(items, new Map(), 0.5, 4).map((item) => item.rowid), [1, 2, 3, 4]);
  // Equal scores, equal vectors: ties keep input order.
  const equal = [{ rowid: 7, score: 0.4 }, { rowid: 8, score: 0.4 }, { rowid: 9, score: 0.4 }];
  const same = new Map(equal.map((item) => [item.rowid, vector(1, 0)]));
  assert.deepEqual(diversify(equal, same, 0.5, 3).map((item) => item.rowid), [7, 8, 9]);
  // Items past the pool keep their place after it.
  assert.deepEqual(diversify(items, vectors, 0.5, 2).map((item) => item.rowid), [1, 2, 3, 4]);
});

test('mmrSetting: option over env over default, and bad values throw', () => {
  assert.deepEqual(mmrSetting({}, {}), { applied: false, lambda: null });
  assert.deepEqual(mmrSetting({}, { KNOWLEDGE_MMR: '0.4' }), { applied: true, lambda: 0.4 });
  assert.deepEqual(mmrSetting({ mmr: 'off' }, { KNOWLEDGE_MMR: '0.4' }), { applied: false, lambda: null });
  assert.deepEqual(mmrSetting({ mmr: 0.7 }, { KNOWLEDGE_MMR: 'off' }), { applied: true, lambda: 0.7 });
  assert.deepEqual(mmrSetting({ mmr: '0.7' }, {}), { applied: true, lambda: 0.7 });
  assert.deepEqual(mmrSetting({ mmr: null }, { KNOWLEDGE_MMR: '' }), { applied: false, lambda: null });
  for (const bad of [2, -0.1, 'abc', '', '1.5', {}, NaN]) {
    assert.throws(() => mmrSetting({ mmr: bad }, {}), /mmr/, String(bad));
  }
  assert.throws(() => mmrSetting({}, { KNOWLEDGE_MMR: 'abc' }), /KNOWLEDGE_MMR/);
  assert.throws(() => mmrSetting({}, { KNOWLEDGE_MMR: '2' }), /KNOWLEDGE_MMR/);
});

test('CLI --mmr is validated', () => {
  assert.throws(() => parseArgs(['search', 'x', '--mmr', '2']), { message: '--mmr must be off or a ratio from 0 to 1' });
  assert.equal(parseArgs(['search', 'x', '--mmr', 'off']).mmr, 'off');
  assert.equal(parseArgs(['search', 'x', '--mmr', '0.7']).mmr, 0.7);
});

test('MCP knowledge_search takes mmr as a string', async () => fixture(async (root) => {
  await duplicateVault(root);
  await withEnv(undefined, async () => {
    const args = { query: QUERY, limit: 3 };
    const on = await callMcpTool(root, null, 'knowledge_search', { ...args, mmr: '0.7' });
    assert.equal(on.mmr.lambda, 0.7);
    const off = await callMcpTool(root, null, 'knowledge_search', { ...args, mmr: 'off' });
    assert.equal('mmr' in off, false);
    await assert.rejects(() => callMcpTool(root, null, 'knowledge_search', { ...args, mmr: 'abc' }), /mmr/);
  });
}));
