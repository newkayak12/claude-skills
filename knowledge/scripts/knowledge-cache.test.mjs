import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { promisify } from 'node:util';
import { cachedQueryEmbedding } from './knowledge-cache.mjs';

delete process.env.KNOWLEDGE_CACHE;

const MODULE = JSON.stringify(new URL('./knowledge-cache.mjs', import.meta.url).href);
const META = {
  embedding_provider: 'ollama',
  embedding_model: 'm',
  embedding_prompt: 'none',
  embedding_dimensions: '4',
};
const VECTOR = Float32Array.from([0.1, 0.2, 0.3, 0.4]);

// A folder standing for the index's; `ask` counts how often the vector is computed.
function fixture(run) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), 'knowledge-cache-'));
    const index = join(dir, 'knowledge.sqlite');
    const file = join(dir, 'query-embeddings.sqlite');
    let computed = 0;
    const ask = (text = 'question', metadata = META) => cachedQueryEmbedding(index, metadata, text, async () => {
      computed += 1;
      return VECTOR;
    });
    try {
      await run({ dir, index, file, ask, computed: () => computed });
    } finally {
      chmodSync(dir, 0o700);
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

function sql(file, run) {
  const db = new DatabaseSync(file);
  try {
    return run(db);
  } finally {
    db.close();
  }
}

const count = (file) => sql(file, (db) => db.prepare('SELECT count(*) AS n FROM embeddings').get().n);
const bytes = (vector) => Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
const node = (script, flags = []) => promisify(execFile)(process.execPath, ['--no-warnings', ...flags, '--input-type=module', '-e', script]);

test('a second call does not compute and returns identical bytes', fixture(async ({ file, ask, computed }) => {
  await ask('secret question');
  const second = await ask('secret question');
  assert.equal(computed(), 1);
  assert.deepEqual(bytes(second), bytes(VECTOR));
  const [row] = sql(file, (db) => db.prepare('SELECT * FROM embeddings').all());
  assert.match(row.key, /^[0-9a-f]{64}$/);
}));

test('a new process gets the stored vector', fixture(async ({ index, ask }) => {
  await ask();
  const { stdout } = await node(`
    import { cachedQueryEmbedding } from ${MODULE};
    const vector = await cachedQueryEmbedding(${JSON.stringify(index)}, ${JSON.stringify(META)}, 'question', () => { throw new Error('computed'); });
    process.stdout.write(Buffer.from(vector.buffer).toString('hex'));
  `);
  assert.equal(stdout, bytes(VECTOR).toString('hex'));
}));

test('provider, model, prompt, dimensions and exact text each separate entries', fixture(async ({ ask, computed }) => {
  await ask();
  for (const [key, value] of [['embedding_provider', 'openai'], ['embedding_model', 'n'], ['embedding_prompt', 'e5-v1'], ['embedding_dimensions', '8']]) {
    await ask('question', { ...META, [key]: value });
  }
  for (const text of ['Question', ' question', 'question ']) await ask(text);
  assert.equal(computed(), 8);
}));

test('KNOWLEDGE_CACHE=off creates no file', fixture(async ({ dir, ask, computed }) => {
  process.env.KNOWLEDGE_CACHE = 'off';
  try {
    await ask();
    await ask();
  } finally {
    delete process.env.KNOWLEDGE_CACHE;
  }
  assert.equal(computed(), 2);
  assert.deepEqual(readdirSync(dir), []);
}));

// Env is set per test and restored; the rest of the suite runs on the default env.
async function withEnv(values, run) {
  const before = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
  const write = process.stderr.write;
  const lines = [];
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  process.stderr.write = (chunk) => { lines.push(String(chunk)); return true; };
  try {
    await run(lines);
  } finally {
    process.stderr.write = write;
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test('KNOWLEDGE_CACHE=redka without a usable redka falls back to the sqlite file with one stderr line', fixture(async ({ dir, file, ask, computed }) => {
  await withEnv({ KNOWLEDGE_CACHE: 'redka', KNOWLEDGE_REDKA: 'off' }, async (lines) => {
    await ask();
    await ask();
    await ask('another');
    assert.equal(computed(), 2);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /KNOWLEDGE_CACHE=redka unavailable/);
  });
  assert.equal(count(file), 2);
  assert.ok(!existsSync(join(dir, 'redka.pid')));
}));

test('unset KNOWLEDGE_CACHE ignores KNOWLEDGE_REDKA: sqlite file, no stderr, no redka files', fixture(async ({ dir, file, ask, computed }) => {
  await withEnv({ KNOWLEDGE_CACHE: undefined, KNOWLEDGE_REDKA: '/nonexistent/redka' }, async (lines) => {
    await ask();
    await ask();
    assert.equal(computed(), 1);
    assert.deepEqual(lines, []);
  });
  assert.equal(count(file), 1);
  assert.deepEqual(readdirSync(dir).sort(), ['query-embeddings.sqlite']);
}));

test('KNOWLEDGE_CACHE=off ignores KNOWLEDGE_REDKA: computes every time, touches no file', fixture(async ({ dir, ask, computed }) => {
  await withEnv({ KNOWLEDGE_CACHE: 'off', KNOWLEDGE_REDKA: '/nonexistent/redka' }, async (lines) => {
    await ask();
    await ask();
    assert.equal(computed(), 2);
    assert.deepEqual(lines, []);
  });
  assert.deepEqual(readdirSync(dir), []);
}));

test('computes when node:sqlite is unavailable', fixture(async ({ index, file }) => {
  const { stdout } = await node(`
    import { cachedQueryEmbedding } from ${MODULE};
    const vector = await cachedQueryEmbedding(${JSON.stringify(index)}, ${JSON.stringify(META)}, 'question', async () => Float32Array.of(1, 2, 3, 4));
    process.stdout.write(vector.join());
  `, ['--no-experimental-sqlite']);
  assert.equal(stdout, '1,2,3,4');
  assert.ok(!existsSync(file));
}));

test('computes when the folder cannot be written', { skip: process.getuid?.() === 0 || process.platform === 'win32' }, fixture(async ({ dir, file, ask, computed }) => {
  chmodSync(dir, 0o500);
  assert.deepEqual(await ask(), VECTOR);
  assert.deepEqual(await ask(), VECTOR);
  assert.equal(computed(), 2);
  assert.ok(!existsSync(file));
}));

test('computes when the file is not a database', fixture(async ({ file, ask, computed }) => {
  writeFileSync(file, 'not a database '.repeat(100));
  assert.deepEqual(await ask(), VECTOR);
  assert.deepEqual(await ask(), VECTOR);
  assert.equal(computed(), 2);
}));

test('notices a file deleted or replaced while its handle is held', fixture(async ({ file, ask, computed }) => {
  await ask();
  rmSync(file);
  await ask();
  assert.equal(computed(), 2);
  assert.equal(count(file), 1);

  rmSync(file);
  writeFileSync(file, 'not a database '.repeat(100));
  assert.deepEqual(await ask(), VECTOR);
  assert.equal(computed(), 3);
}));

test('recomputes a value of the wrong length', fixture(async ({ file, ask, computed }) => {
  await ask();
  sql(file, (db) => db.exec("UPDATE embeddings SET vector = x'00000000'"));
  assert.deepEqual(await ask(), VECTOR);
  assert.equal(computed(), 2);
  await ask();
  assert.equal(computed(), 2);
}));

test('returns while another process still holds the lock', fixture(async ({ file, ask, computed }) => {
  await ask();
  const child = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite';
    new DatabaseSync(${JSON.stringify(file)}).exec('BEGIN EXCLUSIVE');
    process.stdout.write('locked');
    process.stdin.resume();
  `], { stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = new Promise((done) => child.on('close', done));
  try {
    await new Promise((done) => child.stdout.once('data', done));
    assert.deepEqual(await ask(), VECTOR);
    assert.deepEqual(await ask('unseen'), VECTOR);
    assert.equal(computed(), 3);
    assert.equal(child.exitCode, null);
  } finally {
    child.stdin.end();
    await closed;
  }
}));

test('a compute error passes through and stores nothing', fixture(async ({ index, file, ask, computed }) => {
  const failure = new Error('server down');
  await assert.rejects(
    cachedQueryEmbedding(index, META, 'question', async () => { throw failure; }),
    (error) => error === failure,
  );
  assert.equal(count(file), 0);
  await ask();
  assert.equal(computed(), 1);
}));

test('processes sharing one file leave it intact', fixture(async ({ index, file }) => {
  await Promise.all([0, 1, 2, 3].map(() => node(`
    import { cachedQueryEmbedding } from ${MODULE};
    for (let i = 0; i < 50; i += 1) {
      await cachedQueryEmbedding(${JSON.stringify(index)}, ${JSON.stringify(META)}, 'q' + i, async () => Float32Array.of(1, 2, 3, 4));
    }
  `)));
  assert.equal(sql(file, (db) => db.prepare('PRAGMA integrity_check').get().integrity_check), 'ok');
  assert.ok(count(file) > 0);
}));

test('keeps 10000 rows, dropping the oldest first', fixture(async ({ file, ask }) => {
  await ask('first');
  sql(file, (db) => db.exec(`
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 9999)
    INSERT INTO embeddings(key, vector) SELECT 'filler-' || i, x'00' FROM n
  `));
  const oldest = sql(file, (db) => db.prepare('SELECT key FROM embeddings ORDER BY rowid LIMIT 1').get().key);
  assert.equal(count(file), 10_000);
  await ask('one more');
  assert.equal(count(file), 10_000);
  assert.equal(sql(file, (db) => db.prepare('SELECT 1 FROM embeddings WHERE key = ?').get(oldest)), undefined);
}));
