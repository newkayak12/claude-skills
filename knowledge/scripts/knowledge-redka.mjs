#!/usr/bin/env node
// The optional Redka server (nalgeon/redka, BSD-3): where its binary lives, the
// pinned install, a one-per-process server on 127.0.0.1, and a minimal RESP client.
// Used only by KNOWLEDGE_CACHE=redka. Loading never uses the network; only
// ensureRedka (and the install command) does.
//
//   node knowledge-redka.mjs install [dir]
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, connect } from 'node:net';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

const VERSION = '1.0.1';
const BASE_URL = `https://github.com/nalgeon/redka/releases/download/v${VERSION}`;
// [asset, sha256, sha512] (hex) of each release zip at VERSION.
const PINS = {
  'darwin-arm64': ['redka_darwin_arm64.zip', '083926787afc53e80d1ec31f5924f76b47fb05d2665566a7fa8cb39a28cade8a', 'b26ed6fda76bd34af7b51ab84b1f0aaaeb6ebf75976082c549f386576b0e5b938153bca45f99506f45e86b9f007353099066accb0b83e684e81a37710a052d5f'],
  'darwin-x86_64': ['redka_darwin_amd64.zip', '2f164e825ee328446a13b844cb435ec80f803a27a7872ac337f17c5a843437a0', '46bb0256f6438ab03efaf7b6bba608dac0f85fb3e10023c4f39017dc5e832d9d3296db3db6377958201f9761cdf218c1456216f26f43d38f90ee1c0fd0fc899f'],
  'linux-x86_64': ['redka_linux_amd64.zip', 'a2fed0597c4ff3282a590624c5f046f067fc823b3fd3e06dc45ed6ed3b80ba8a', '509746a072d6bb2045c252a51cd9822a35b27be45c7007aa7dc556812ef681df71843c9684e6ee4fc7ca16b95acb94b99dcc810e45f9930cf70135f181417895'],
};

const binaryName = () => (process.platform === 'win32' ? 'redka.exe' : 'redka');
const cacheDir = () => join(homedir(), '.cache', 'knowledge', 'redka', VERSION);

/** KNOWLEDGE_REDKA is a binary file or `off`; unset means the user cache. */
export function redkaBinaryPath(env = process.env) {
  const value = env.KNOWLEDGE_REDKA;
  if (value === 'off') return null;
  return value ? resolve(value) : join(cacheDir(), binaryName());
}

/** The one file of a zip, inflated. Reads the central directory; stored or deflated. */
export function unzipOne(zip, name) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error('not a zip file');
  let at = zip.readUInt32LE(end + 16);
  for (let i = zip.readUInt16LE(end + 10); i > 0; i -= 1) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('bad zip directory');
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const next = at + 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    if (basename(zip.toString('utf8', at + 46, at + 46 + nameLength)) === name) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + size);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return inflateRawSync(data);
      throw new Error(`zip method ${method} is not supported`);
    }
    at = next;
  }
  throw new Error(`${name} is not in the zip`);
}

export async function installRedka(dir = cacheDir(), {
  platform = process.platform,
  arch = process.arch,
  baseUrl = BASE_URL,
  pins = PINS,
} = {}) {
  const target = `${platform}-${arch === 'x64' ? 'x86_64' : arch}`;
  if (!pins[target]) throw new Error(`redka ${VERSION} has no build for ${target}`);
  const [asset, sha256, sha512] = pins[target];
  const url = `${baseUrl.replace(/\/+$/, '')}/${asset}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const body = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(body).digest('hex') !== sha256
    || createHash('sha512').update(body).digest('hex') !== sha512) {
    throw new Error(`checksum mismatch for ${url}: nothing installed`);
  }
  const binary = unzipOne(body, platform === 'win32' ? 'redka.exe' : 'redka');
  mkdirSync(dir, { recursive: true });
  // Rename, so a process that is running the old binary keeps its own copy.
  const temporary = join(dir, `${binaryName()}.${process.pid}.tmp`);
  writeFileSync(temporary, binary);
  chmodSync(temporary, 0o755);
  const path = join(dir, binaryName());
  renameSync(temporary, path);
  return path;
}

/**
 * Install the pinned binary when it is missing. Never throws. Returns one of
 * {action:'off'}, {action:'present', path}, {action:'skipped', reason},
 * {action:'installed', path}, {action:'failed', error, install}.
 */
export async function ensureRedka(env = process.env, installOptions = {}) {
  try {
    const path = redkaBinaryPath(env);
    if (path === null) return { action: 'off' };
    if (existsSync(path)) return { action: 'present', path };
    const dir = dirname(path);
    const install = `node "${fileURLToPath(import.meta.url)}" install${env.KNOWLEDGE_REDKA ? ` "${dir}"` : ''}`;
    if (basename(path) !== binaryName()) return { action: 'skipped', reason: `${path} is not named ${binaryName()}` };
    try {
      return { action: 'installed', path: await installRedka(dir, installOptions) };
    } catch (error) {
      return { action: 'failed', error: error.cause ? `${error.message}: ${error.cause.message}` : error.message, install };
    }
  } catch (error) {
    return { action: 'failed', error: error.message, install: null };
  }
}

const command = (parts) => Buffer.concat([
  Buffer.from(`*${parts.length}\r\n`),
  ...parts.flatMap((part) => {
    const bytes = Buffer.isBuffer(part) ? part : Buffer.from(String(part));
    return [Buffer.from(`$${bytes.length}\r\n`), bytes, Buffer.from('\r\n')];
  }),
]);

// One reply from the start of `buffer`: [value, bytesUsed], or null when incomplete.
function parseReply(buffer, at = 0) {
  const lineEnd = buffer.indexOf('\r\n', at);
  if (lineEnd < 0) return null;
  const kind = String.fromCharCode(buffer[at]);
  const line = buffer.toString('utf8', at + 1, lineEnd);
  const after = lineEnd + 2;
  if (kind === '+') return [line, after];
  if (kind === '-') return [new Error(line), after];
  if (kind === ':') return [Number(line), after];
  if (kind === '$') {
    const length = Number(line);
    if (length < 0) return [null, after];
    if (buffer.length < after + length + 2) return null;
    return [Buffer.from(buffer.subarray(after, after + length)), after + length + 2];
  }
  if (kind === '*') {
    const items = [];
    let next = after;
    for (let i = Number(line); i > 0; i -= 1) {
      const item = parseReply(buffer, next);
      if (!item) return null;
      items.push(item[0]);
      next = item[1];
    }
    return [items, next];
  }
  throw new Error(`unexpected RESP reply ${JSON.stringify(buffer.toString('utf8', at, lineEnd))}`);
}

/**
 * A RESP client on a TCP port or a unix socket path. `send(...parts)` resolves with
 * the reply (Buffer for bulk strings, null for nil) or rejects with the server's error.
 * The socket keeps the process alive only while a reply is awaited.
 */
export function respClient(target) {
  const socket = typeof target === 'string' ? connect(target) : connect(target.port, target.host);
  const waiting = [];
  let received = Buffer.alloc(0);
  let broken = null;
  const settle = (error) => {
    broken ||= error;
    while (waiting.length) waiting.shift().reject(broken);
  };
  const idle = () => { if (!waiting.length) socket.unref(); };
  socket.on('data', (chunk) => {
    received = Buffer.concat([received, chunk]);
    try {
      for (let parsed = parseReply(received); parsed && waiting.length; parsed = parseReply(received)) {
        received = received.subarray(parsed[1]);
        const request = waiting.shift();
        if (parsed[0] instanceof Error) request.reject(parsed[0]);
        else request.resolve(parsed[0]);
      }
    } catch (error) {
      settle(error);
      socket.destroy();
    }
    idle();
  });
  socket.on('error', settle);
  socket.on('close', () => settle(new Error('redka connection closed')));
  return {
    ready: new Promise((done, fail) => { socket.once('connect', done); socket.once('error', fail); }),
    send(...parts) {
      if (broken) return Promise.reject(broken);
      return new Promise((resolvePromise, reject) => {
        waiting.push({ resolve: resolvePromise, reject });
        socket.ref();
        socket.write(command(parts));
      });
    },
    close() { socket.destroy(); },
  };
}

const freePort = () => new Promise((done, fail) => {
  const server = createServer();
  server.once('error', fail);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => done(port));
  });
});

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

// A pid file left by a process that died without cleaning up: stop its server if it
// is still a redka, so one index never carries two orphans.
function reapStale(pidFile) {
  try {
    const pid = Number(readFileSync(pidFile, 'utf8'));
    if (Number.isInteger(pid) && pid > 0 && alive(pid)) {
      const name = execFileSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8' }).trim();
      if (basename(name).startsWith('redka')) process.kill(pid);
    }
  } catch {}
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * Start a redka server on 127.0.0.1 with its database and `redka.pid` in `dir`.
 * Resolves {ok:true, client, pid, close()} or {ok:false, reason}. Never throws.
 * `close()` (also run at process exit) kills the server and removes the pid file.
 */
export async function startRedka(dir, env = process.env) {
  const binary = redkaBinaryPath(env);
  if (binary === null) return { ok: false, reason: 'redka is off (KNOWLEDGE_REDKA=off)' };
  if (!existsSync(binary)) return { ok: false, reason: 'redka is not installed' };
  const pidFile = join(dir, 'redka.pid');
  let child;
  let client;
  try {
    mkdirSync(dir, { recursive: true });
    reapStale(pidFile);
    const port = await freePort();
    child = spawn(binary, ['-h', '127.0.0.1', '-p', String(port), join(dir, 'redka.sqlite')], { stdio: 'ignore' });
    let failure = null;
    child.once('error', (error) => { failure = error; });
    child.once('exit', (code) => { failure ||= new Error(`redka exited with ${code}`); });
    child.unref();
    writeFileSync(pidFile, String(child.pid));
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (failure) throw failure;
      client = respClient({ host: '127.0.0.1', port });
      try {
        await client.ready;
        await client.send('PING');
        break;
      } catch {
        client.close();
        client = null;
        await pause(50);
      }
    }
    if (!client) throw new Error('redka did not answer');
  } catch (error) {
    client?.close();
    if (child) try { child.kill(); } catch {}
    try { unlinkSync(pidFile); } catch {}
    return { ok: false, reason: `redka failed to start: ${error.message}` };
  }
  const pid = child.pid;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    client.close();
    try { child.kill(); } catch {}
    try {
      // Another process may have started its own server since; leave its file.
      if (Number(readFileSync(pidFile, 'utf8')) === pid) unlinkSync(pidFile);
    } catch {}
  };
  process.once('exit', close);
  return { ok: true, client, pid, close };
}

// One server per index directory and process. null when it cannot run; the reason
// goes to stderr once.
const started = new Map();

export function redkaFor(dir, env = process.env) {
  if (!started.has(dir)) {
    // The user asked for redka, so a missing binary is installed (pinned, checked).
    started.set(dir, ensureRedka(env).then(() => startRedka(dir, env)).then((result) => {
      if (result.ok) return result;
      process.stderr.write(`knowledge: KNOWLEDGE_CACHE=redka unavailable (${result.reason}); using the sqlite cache\n`);
      return null;
    }));
  }
  return started.get(dir);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === 'install') {
  installRedka(process.argv[3] || cacheDir()).then(
    (path) => process.stdout.write(`${path}\n`),
    (error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; },
  );
}
