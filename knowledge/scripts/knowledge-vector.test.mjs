import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { ensureVector, installVector, loadVector, vectorLibraryPath } from './knowledge-vector.mjs';

// No test reaches the public registry or the real ~/.cache.
process.env.npm_config_registry = 'http://127.0.0.1:9';
process.env.HOME = mkdtempSync(join(tmpdir(), 'knowledge-vector-home-'));

const SCRIPT = fileURLToPath(new URL('./knowledge-vector.mjs', import.meta.url));
const REAL = vectorLibraryPath();
const skip = REAL && existsSync(REAL) ? false : 'sqlite-vector library absent: set KNOWLEDGE_SQLITE_VECTOR to it';

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'knowledge-vector-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function tarball(files) {
  const blocks = [];
  for (const [name, text] of Object.entries(files)) {
    const header = Buffer.alloc(512);
    header.write(name, 0);
    header.write(`${Buffer.byteLength(text).toString(8).padStart(11, '0')}\0`, 124);
    header.write('0', 156);
    const body = Buffer.alloc(Math.ceil(Buffer.byteLength(text) / 512) * 512);
    body.write(text);
    blocks.push(header, body);
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

const sri = (bytes) => `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
const GOOD = tarball({
  'package/vector.so': 'synthetic library '.repeat(60),
  'package/index.js': 'not wanted',
  'package/LICENSE.md': 'Apache License\n',
});
const TARGET = { platform: 'linux', arch: 'x64', musl: false };

async function registry(t, bytes) {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    response.end(bytes);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}

test('a tarball matching its pin installs only the library and LICENSE.md', async (t) => {
  const dir = join(scratch(t), 'lib');
  const stub = await registry(t, GOOD);
  await installVector(dir, { ...TARGET, registry: stub.url, pins: { 'linux-x86_64': sri(GOOD) } });
  assert.deepEqual(readdirSync(dir).sort(), ['LICENSE.md', 'vector.so']);
  assert.equal(readFileSync(join(dir, 'vector.so'), 'utf8'), 'synthetic library '.repeat(60));
  assert.equal(readFileSync(join(dir, 'LICENSE.md'), 'utf8'), 'Apache License\n');
  assert.deepEqual(stub.requests, ['/@sqliteai/sqlite-vector-linux-x86_64/-/sqlite-vector-linux-x86_64-1.2.0.tgz']);
});

test('a tarball with one changed byte is refused and writes no file', async (t) => {
  const dir = join(scratch(t), 'lib');
  const changed = Buffer.from(GOOD);
  changed[changed.length - 1] ^= 1;
  const stub = await registry(t, changed);
  await assert.rejects(
    installVector(dir, { ...TARGET, registry: stub.url, pins: { 'linux-x86_64': sri(GOOD) } }),
    /sha512 mismatch/,
  );
  assert.equal(existsSync(dir), false);
});

test('the install command checks the source pins, exits non-zero on a mismatch and writes no file', async (t) => {
  const dir = join(scratch(t), 'lib');
  const stub = await registry(t, GOOD);
  const run = promisify(execFile)(process.execPath, [SCRIPT, 'install', dir], {
    env: { ...process.env, npm_config_registry: `${stub.url}/` },
  });
  await assert.rejects(run, (error) => error.code === 1 && /sha512 mismatch/.test(error.stderr));
  assert.equal(existsSync(dir), false);
  assert.equal(stub.requests.length, 1);
});

test('the command run through a symlinked folder still runs', async (t) => {
  const link = join(scratch(t), 'link');
  symlinkSync(dirname(SCRIPT), link, 'junction');
  await assert.rejects(
    promisify(execFile)(process.execPath, [join(link, 'knowledge-vector.mjs')]),
    (error) => error.code === 1 && /usage: knowledge-vector\.mjs install/.test(error.stderr),
  );
});

test('each platform asks for its own 1.2.0 package',async (t) => {
  const stub = await registry(t, GOOD);
  const targets = [
    ['darwin', 'arm64', false, 'darwin-arm64'],
    ['darwin', 'x64', false, 'darwin-x86_64'],
    ['linux', 'arm64', false, 'linux-arm64'],
    ['linux', 'x64', false, 'linux-x86_64'],
    ['linux', 'arm64', true, 'linux-arm64-musl'],
    ['linux', 'x64', true, 'linux-x86_64-musl'],
    ['win32', 'x64', false, 'win32-x86_64'],
  ];
  for (const [platform, arch, musl, name] of targets) {
    await assert.rejects(installVector(scratch(t), { platform, arch, musl, registry: stub.url }), /sha512 mismatch/);
    assert.equal(stub.requests.at(-1), `/@sqliteai/sqlite-vector-${name}/-/sqlite-vector-${name}-1.2.0.tgz`);
  }
});

test('an unsupported platform is named and nothing is requested', async (t) => {
  const stub = await registry(t, GOOD);
  await assert.rejects(
    installVector(scratch(t), { platform: 'win32', arch: 'arm64', registry: stub.url }),
    /win32-arm64/,
  );
  assert.deepEqual(stub.requests, []);
});

test('the library path is the variable, nothing when off, else the user cache', () => {
  assert.equal(vectorLibraryPath({ KNOWLEDGE_SQLITE_VECTOR: '/x/vector.so' }), '/x/vector.so');
  assert.equal(vectorLibraryPath({ KNOWLEDGE_SQLITE_VECTOR: 'off' }), null);
  const suffix = { darwin: 'dylib', win32: 'dll' }[process.platform] || 'so';
  assert.equal(vectorLibraryPath({}), join(homedir(), '.cache', 'knowledge', 'sqlite-vector', '1.2.0', `vector.${suffix}`));
});

test('off, a missing file and a file that is not a library each give a reason', (t) => {
  const dir = scratch(t);
  const junk = join(dir, 'vector.so');
  writeFileSync(junk, 'not a library');
  const load = (value) => {
    const db = new DatabaseSync(':memory:', { allowExtension: true });
    t.after(() => db.close());
    return loadVector(db, { KNOWLEDGE_SQLITE_VECTOR: value });
  };
  assert.deepEqual(load('off'), { loaded: false, reason: 'off' });
  assert.deepEqual(load(join(dir, 'missing.so')), { loaded: false, reason: 'not-installed' });
  const failed = load(junk);
  assert.equal(failed.reason, 'load-failed');
  assert.equal(failed.loaded, false);
  assert.ok(failed.error);
});

const LIBRARY = `vector.${{ darwin: 'dylib', win32: 'dll' }[process.platform] || 'so'}`;
const HERE = (() => {
  const musl = process.platform === 'linux' && !process.report.getReport().header.glibcVersionRuntime;
  return `${process.platform}-${process.arch === 'x64' ? 'x86_64' : process.arch}${musl ? '-musl' : ''}`;
})();

test('ensureVector: off asks for nothing', async (t) => {
  const stub = await registry(t, GOOD);
  const result = await ensureVector({ KNOWLEDGE_SQLITE_VECTOR: 'off' }, { registry: stub.url });
  assert.deepEqual(result, { action: 'off' });
  assert.equal(stub.requests.length, 0);
});

test('ensureVector: a library already there is left alone', async (t) => {
  const file = join(scratch(t), LIBRARY);
  writeFileSync(file, 'present');
  const stub = await registry(t, GOOD);
  assert.deepEqual(await ensureVector({ KNOWLEDGE_SQLITE_VECTOR: file }, { registry: stub.url }), { action: 'present', path: file });
  assert.equal(stub.requests.length, 0);
});

test('ensureVector: bad bytes cost one request, give failed, write nothing and do not throw', async (t) => {
  const dir = join(scratch(t), 'lib');
  const stub = await registry(t, Buffer.from('not a tarball'));
  const result = await ensureVector({ KNOWLEDGE_SQLITE_VECTOR: join(dir, LIBRARY) }, { registry: stub.url });
  assert.equal(result.action, 'failed');
  assert.match(result.error, /\S/);
  assert.match(result.install, /knowledge-vector\.mjs" install/);
  assert.equal(stub.requests.length, 1);
  assert.equal(existsSync(dir), false);
});

test('ensureVector: a registry that answers 404 gives failed after one request', async (t) => {
  const dir = join(scratch(t), 'lib');
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    response.statusCode = 404;
    response.end('missing');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const result = await ensureVector(
    { KNOWLEDGE_SQLITE_VECTOR: join(dir, LIBRARY) },
    { registry: `http://127.0.0.1:${server.address().port}` },
  );
  assert.equal(result.action, 'failed');
  assert.match(result.error, /404/);
  assert.equal(requests.length, 1);
  assert.equal(existsSync(dir), false);
});

test('ensureVector: a file not named like the library is skipped without a request', async (t) => {
  const stub = await registry(t, GOOD);
  const result = await ensureVector({ KNOWLEDGE_SQLITE_VECTOR: join(scratch(t), 'other.bin') }, { registry: stub.url });
  assert.equal(result.action, 'skipped');
  assert.equal(stub.requests.length, 0);
});

test('ensureVector: a tarball matching its pin installs into the folder of the path', async (t) => {
  const dir = join(scratch(t), 'lib');
  const tgz = tarball({ [`package/${LIBRARY}`]: 'synthetic library '.repeat(60), 'package/LICENSE.md': 'Apache License\n' });
  const stub = await registry(t, tgz);
  const path = join(dir, LIBRARY);
  const result = await ensureVector({ KNOWLEDGE_SQLITE_VECTOR: path }, { registry: stub.url, pins: { [HERE]: sri(tgz) } });
  assert.deepEqual(result, { action: 'installed', path });
  assert.ok(existsSync(path));
  assert.equal(stub.requests.length, 1);
});

test('the real library loads as 1.2.0 and extension loading is off again', { skip }, (t) => {
  const db = new DatabaseSync(':memory:', { allowExtension: true });
  t.after(() => db.close());
  assert.deepEqual(loadVector(db), { loaded: true });
  assert.equal(db.prepare('SELECT vector_version() AS v').get().v, '1.2.0');
  assert.throws(() => db.loadExtension(REAL), /not allowed/);
});

test('a connection opened without extensions reports a failed load', { skip }, (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  assert.equal(loadVector(db).reason, 'load-failed');
});
