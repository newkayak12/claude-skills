import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fixture, noLibrary, vectorSeed, withLibrary, write } from './fixtures/engine-kit.mjs';
import { buildIndex, indexStatus, searchIndex } from './sqlite-knowledge.mjs';

// ---- sqlite-vector: the extension path and its JS fallback ----

// [id, score, semantic_score] as the 29462a33 engine answered on vectorSeed(), hash
// provider, lexical weight 0.3. Recorded from that engine, never from this one.
const RECORDED = {
  '결제 승인': [['payments', 0.01639344, 0.487786], ['shipping', 0.01111111, 0.005261], ['checkout', 0.0109375, 0]],
  'shipping tracking status': [['shipping', 0.01639344, 0.568536], ['checkout', 0.01129032, 0.045436], ['payment-retry', 0.01111111, -0.003727]],
};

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
