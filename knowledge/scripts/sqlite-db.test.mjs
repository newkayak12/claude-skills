import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fixture, jsonl, noLibrary, seed, vectorSeed, withCache, write } from './fixtures/engine-kit.mjs';
import { buildIndex, searchIndex } from './sqlite-knowledge.mjs';

test('refuses to query an index built by an older schema', async () => fixture(async (root) => {
  seed(root);
  const built = await buildIndex(root, { provider: 'hash', dimensions: 64 });
  const db = new DatabaseSync(built.database);
  db.prepare('UPDATE metadata SET value = ? WHERE key = ?').run('0', 'schema_version');
  db.close();
  await assert.rejects(() => searchIndex(root, '결제', {}), /Run knowledge_index to rebuild/);
}));

function addNote(root, id, title) {
  write(join(root, '_rag', 'chunks.jsonl'), jsonl([{ id, title, text: `${title} 본문` }]));
}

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
