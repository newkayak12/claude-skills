import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fixture, jsonl, vectorSeed, write } from './fixtures/engine-kit.mjs';

const SERVER = fileURLToPath(new URL('../servers/knowledge-mcp.mjs', import.meta.url));
const CLI = fileURLToPath(new URL('./sqlite-knowledge.mjs', import.meta.url));

function notes(root, id, count = 1) {
  write(join(root, '_rag', 'chunks.jsonl'), jsonl(Array.from({ length: count }, (unused, index) => (
    { id: index ? `${id}-${index}` : id, title: `ledger ${id}`, text: `ledger ${id} 본문 ${index}` }
  ))));
}

function build(root) {
  execFileSync(process.execPath, ['--no-warnings', CLI, 'index', '--root', root, '--provider', 'hash'], { stdio: 'pipe' });
  return join(root, '.knowledge', 'knowledge.sqlite');
}

function index(root, id, count) {
  vectorSeed(root);
  notes(root, id, count);
  return build(root);
}

// Loaded into the server only: one line in `log` per connection that reads knowledge.sqlite.
const counter = (log) => `data:text/javascript,${encodeURIComponent(`
  import { appendFileSync } from 'node:fs';
  import { DatabaseSync } from 'node:sqlite';
  const seen = new WeakSet();
  const prepare = DatabaseSync.prototype.prepare;
  DatabaseSync.prototype.prepare = function (sql) {
    if (!seen.has(this)) {
      seen.add(this);
      if (this.location()?.endsWith('knowledge.sqlite')) appendFileSync(${JSON.stringify(log)}, 'open\\n');
    }
    return prepare.call(this, sql);
  };
`)}`;

// One server process for the whole of `run`.
async function withServer(root, run) {
  const log = join(root, 'opens.log');
  const child = spawn(process.execPath, ['--no-warnings', '--import', counter(log), SERVER, '--root', root], { stdio: 'pipe' });
  const pending = new Map();
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const closed = new Promise((done) => child.on('close', done));
  closed.then((code) => {
    for (const { reject } of pending.values()) reject(new Error(`server exited ${code}: ${stderr}`));
  });
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    pending.get(message.id)?.resolve(message.result);
    pending.delete(message.id);
  });
  let id = 0;
  const call = (name, args = {}) => new Promise((resolve, reject) => {
    id += 1;
    pending.set(id, { resolve, reject });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })}\n`);
  });
  const search = async () => {
    const result = await call('knowledge_search', { query: 'ledger', limit: 50 });
    assert.equal(result.isError, undefined, result.content[0].text);
    return result.structuredContent.results;
  };
  const ids = async () => (await search()).map((item) => item.id);
  const opens = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').length - 1 : 0);
  try {
    await run({ call, search, ids, opens });
    assert.equal(child.exitCode, null, stderr);
    assert.ok(process.kill(child.pid, 0));
  } finally {
    child.kill('SIGKILL');
    await closed;
  }
}

test('reload: rebuild by another process', () => fixture(async (root) => {
  index(root, 'old');
  await withServer(root, async ({ ids, opens }) => {
    assert.ok((await ids()).includes('old'));
    assert.equal(opens(), 1);
    notes(root, 'new');
    build(root);
    const after = await ids();
    assert.ok(after.includes('new') && !after.includes('old'), after.join());
    assert.equal(opens(), 2);
  });
}));

test('reload: knowledge_index through the same server', () => fixture(async (root) => {
  index(root, 'old');
  await withServer(root, async ({ call, ids }) => {
    assert.ok((await ids()).includes('old'));
    notes(root, 'new');
    const indexed = await call('knowledge_index', { provider: 'hash' });
    assert.equal(indexed.isError, undefined, indexed.content[0].text);
    const after = await ids();
    assert.ok(after.includes('new') && !after.includes('old'), after.join());
  });
}));

test('reload: unchanged index is not reopened', () => fixture(async (root) => {
  index(root, 'old');
  await withServer(root, async ({ search, opens }) => {
    const first = await search();
    assert.ok(first.length);
    for (let again = 0; again < 4; again += 1) assert.deepEqual(await search(), first);
    assert.equal(opens(), 1);
  });
}));

test('reload: replaced by rename', () => fixture((root) => fixture(async (other) => {
  const database = index(root, 'old');
  const replacement = index(other, 'new');
  await withServer(root, async ({ ids }) => {
    assert.ok((await ids()).includes('old'));
    const inode = statSync(database).ino;
    copyFileSync(replacement, `${database}.tmp`);
    renameSync(`${database}.tmp`, database);
    assert.notEqual(statSync(database).ino, inode);
    const after = await ids();
    assert.ok(after.includes('new') && !after.includes('old'), after.join());
  });
})));

test('reload: overwritten in place', () => fixture((root) => fixture(async (other) => {
  const database = index(root, 'old', 400);
  const replacement = index(other, 'new');
  await withServer(root, async ({ ids }) => {
    assert.ok((await ids()).includes('old'));
    const before = statSync(database);
    writeFileSync(database, readFileSync(replacement));
    assert.equal(statSync(database).ino, before.ino);
    assert.ok(statSync(database).size < before.size);
    const after = await ids();
    assert.ok(after.includes('new') && !after.includes('old'), after.join());
  });
})));
