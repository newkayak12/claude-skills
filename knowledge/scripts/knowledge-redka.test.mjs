import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { deflateRawSync } from 'node:zlib';
import { ensureRedka, installRedka, redkaBinaryPath, startRedka, unzipOne } from './knowledge-redka.mjs';
import { embeddingsStub, fixture, oneNoteVault } from './fixtures/engine-kit.mjs';
import { buildIndex, searchIndex } from './sqlite-knowledge.mjs';

// No test reaches the public release host or the real ~/.cache. A real binary is
// used only when KNOWLEDGE_REDKA names one (or the user cache holds it).
const REAL = redkaBinaryPath();
process.env.HOME = mkdtempSync(join(tmpdir(), 'knowledge-redka-home-'));
delete process.env.KNOWLEDGE_REDKA;
delete process.env.KNOWLEDGE_CACHE;
process.env.KNOWLEDGE_SQLITE_VECTOR = 'off';

const skip = REAL && existsSync(REAL) ? false : 'redka binary absent: set KNOWLEDGE_REDKA to it';
const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'knowledge-redka-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A zip with one entry, stored (method 0) or deflated (8).
function zip(name, data, method) {
  const body = method === 8 ? deflateRawSync(data) : data;
  const nameBytes = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(method, 8);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(method, 10);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  central.writeUInt32LE(0, 42);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + nameBytes.length, 12);
  end.writeUInt32LE(30 + nameBytes.length + body.length, 16);
  return Buffer.concat([local, nameBytes, body, central, nameBytes, end]);
}

const BINARY = Buffer.from('synthetic redka '.repeat(40));
const TARGET = { platform: 'linux', arch: 'x64' };
const pins = (bytes) => ({
  'linux-x86_64': ['redka_linux_amd64.zip', createHash('sha256').update(bytes).digest('hex'), createHash('sha512').update(bytes).digest('hex')],
});

async function releases(t, bytes) {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    response.end(bytes);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, requests };
}

test('redkaBinaryPath: off, a file, or the user cache', () => {
  assert.equal(redkaBinaryPath({ KNOWLEDGE_REDKA: 'off' }), null);
  assert.equal(redkaBinaryPath({ KNOWLEDGE_REDKA: '/x/y/redka' }), '/x/y/redka');
  assert.match(redkaBinaryPath({}), /\.cache\/knowledge\/redka\/1\.0\.1\/redka/);
});

test('unzipOne reads a stored and a deflated entry and refuses others', () => {
  for (const method of [0, 8]) assert.deepEqual(unzipOne(zip('redka', BINARY, method), 'redka'), BINARY);
  assert.throws(() => unzipOne(zip('other', BINARY, 8), 'redka'), /not in the zip/);
  assert.throws(() => unzipOne(Buffer.from('not a zip'), 'redka'), /not a zip/);
});

test('installRedka extracts the pinned zip, executable', async (t) => {
  const dir = scratch(t);
  const body = zip('redka', BINARY, 8);
  const { baseUrl, requests } = await releases(t, body);
  const path = await installRedka(join(dir, 'bin'), { ...TARGET, baseUrl, pins: pins(body) });
  assert.deepEqual(requests, ['/v1/redka_linux_amd64.zip']);
  assert.deepEqual(readFileSync(path), BINARY);
  assert.ok(statSync(path).mode & 0o100);
});

test('installRedka refuses a checksum mismatch and installs nothing', async (t) => {
  const dir = scratch(t);
  const { baseUrl } = await releases(t, zip('redka', BINARY, 8));
  await assert.rejects(installRedka(join(dir, 'bin'), { ...TARGET, baseUrl, pins: pins(Buffer.from('other')) }), /checksum mismatch/);
  assert.ok(!existsSync(join(dir, 'bin')));
  await assert.rejects(installRedka(join(dir, 'bin'), { platform: 'freebsd', arch: 'x64' }), /no build/);
});

test('ensureRedka never throws and reports what it did', async (t) => {
  const dir = scratch(t);
  assert.deepEqual(await ensureRedka({ KNOWLEDGE_REDKA: 'off' }), { action: 'off' });
  const present = join(dir, 'redka');
  writeFileSync(present, 'x');
  assert.deepEqual(await ensureRedka({ KNOWLEDGE_REDKA: present }), { action: 'present', path: present });
  assert.equal((await ensureRedka({ KNOWLEDGE_REDKA: join(dir, 'tool') })).action, 'skipped');
  const body = zip('redka', BINARY, 0);
  const { baseUrl } = await releases(t, body);
  const result = await ensureRedka({ KNOWLEDGE_REDKA: join(dir, 'new', 'redka') }, { ...TARGET, baseUrl, pins: pins(body) });
  assert.equal(result.action, 'installed');
  const failed = await ensureRedka({ KNOWLEDGE_REDKA: join(dir, 'gone', 'redka') }, { ...TARGET, baseUrl: 'http://127.0.0.1:9/', pins: pins(body) });
  assert.equal(failed.action, 'failed');
  assert.match(failed.install, /knowledge-redka\.mjs" install/);
});

test('startRedka without a binary reports why and starts nothing', async (t) => {
  const dir = scratch(t);
  assert.match((await startRedka(dir, { KNOWLEDGE_REDKA: 'off' })).reason, /off/);
  assert.match((await startRedka(dir, { KNOWLEDGE_REDKA: join(dir, 'redka') })).reason, /not installed/);
  assert.ok(!existsSync(join(dir, 'redka.pid')));
});

const withReal = { KNOWLEDGE_REDKA: REAL };

test('redka server answers GET/SET over RESP, writes redka.pid, and is gone after close', { skip }, async (t) => {
  const dir = scratch(t);
  const server = await startRedka(dir, withReal);
  assert.equal(server.ok, true, server.reason);
  const { pid, client } = server;
  t.after(() => server.close());
  assert.equal(Number(readFileSync(join(dir, 'redka.pid'), 'utf8')), pid);
  assert.ok(alive(pid));
  const bytes = Buffer.from([0, 255, 13, 10, 1, 2]);
  assert.equal(await client.send('SET', 'k', bytes, 'EX', 60), 'OK');
  assert.deepEqual(await client.send('GET', 'k'), bytes);
  assert.equal(await client.send('GET', 'missing'), null);
  server.close();
  assert.ok(!existsSync(join(dir, 'redka.pid')));
  for (let i = 0; i < 40 && alive(pid); i += 1) await new Promise((done) => setTimeout(done, 50));
  assert.ok(!alive(pid), 'the server process is gone');
});

test('redka server dies with a process that exits without closing it', { skip }, async (t) => {
  const dir = scratch(t);
  const module = JSON.stringify(new URL('./knowledge-redka.mjs', import.meta.url).href);
  const { stdout } = await promisify(execFile)(process.execPath, ['--no-warnings', '--input-type=module', '-e', `
    import { startRedka } from ${module};
    const server = await startRedka(${JSON.stringify(dir)}, { KNOWLEDGE_REDKA: ${JSON.stringify(REAL)} });
    process.stdout.write(String(server.pid));
  `]);
  const pid = Number(stdout);
  for (let i = 0; i < 40 && alive(pid); i += 1) await new Promise((done) => setTimeout(done, 50));
  assert.ok(!alive(pid), 'the server process is gone');
  assert.ok(!existsSync(join(dir, 'redka.pid')));
});

// Searches through a live Redka: the vector comes from a counted embeddings stub.
async function withRedka(run) {
  const before = { cache: process.env.KNOWLEDGE_CACHE, redka: process.env.KNOWLEDGE_REDKA };
  process.env.KNOWLEDGE_CACHE = 'redka';
  process.env.KNOWLEDGE_REDKA = REAL;
  try {
    return await run();
  } finally {
    for (const [name, value] of [['KNOWLEDGE_CACHE', before.cache], ['KNOWLEDGE_REDKA', before.redka]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test('redka: a second identical search embeds nothing and returns the same results; a rebuild misses', { skip }, async () => fixture(async (root) => {
  const stub = await embeddingsStub();
  const options = { embedUrl: stub.url, embedApiKey: 'k' };
  const built = { provider: 'openai', model: 'redka-test-model', ...options };
  const dir = join(root, '.knowledge');
  try {
    oneNoteVault(root);
    await buildIndex(root, built);
    const plain = await searchIndex(root, '결제 승인', options);
    await withRedka(async () => {
      stub.requests.length = 0;
      const first = await searchIndex(root, '결제 승인', options);
      assert.equal(stub.requests.length, 1);
      assert.deepEqual(JSON.parse(JSON.stringify(first)), JSON.parse(JSON.stringify(plain)));
      assert.ok(existsSync(join(dir, 'redka.pid')));
      const pid = Number(readFileSync(join(dir, 'redka.pid'), 'utf8'));
      const second = await searchIndex(root, '결제 승인', options);
      assert.equal(stub.requests.length, 1, 'no embed call on the repeat');
      assert.deepEqual(second, JSON.parse(JSON.stringify(first)));
      // Another option set is another entry; the vector itself is still cached.
      await searchIndex(root, '결제 승인', { ...options, limit: 3 });
      assert.equal(stub.requests.length, 1);
      // A rebuild changes the index: the stored result is not served.
      await new Promise((done) => setTimeout(done, 20));
      writeFileSync(join(root, 'notes', 'pay.md'), '# 결제 승인\n\n결제 승인 재시도 정책이 바뀌었다.\n');
      await buildIndex(root, built);
      const third = await searchIndex(root, '결제 승인', options);
      assert.notDeepEqual(third.results.map((r) => r.text ?? r.snippet), second.results.map((r) => r.text ?? r.snippet));
      assert.ok(alive(pid));
    });
  } finally {
    await stub.close();
  }
}));
