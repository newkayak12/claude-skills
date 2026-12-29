import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureGraphqlite, graphqliteLibraryPath, installGraphqlite, openGraph } from './knowledge-graphqlite.mjs';

// No test reaches the public release host or the real ~/.cache.
const REAL = graphqliteLibraryPath();
process.env.HOME = mkdtempSync(join(tmpdir(), 'knowledge-graphqlite-home-'));
delete process.env.KNOWLEDGE_GRAPHQLITE;

const skip = REAL && existsSync(REAL) ? false : 'graphqlite library absent: set KNOWLEDGE_GRAPHQLITE to it';
const withReal = { KNOWLEDGE_GRAPHQLITE: REAL };

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'knowledge-graphqlite-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const BYTES = Buffer.from('synthetic library '.repeat(40));
const pins = (bytes) => ({ 'linux-x86_64': ['graphqlite-linux-x86_64.so', createHash('sha512').update(bytes).digest('hex')] });
const TARGET = { platform: 'linux', arch: 'x64' };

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

test('graphqlite path: off, a named file, or the versioned user cache', () => {
  assert.equal(graphqliteLibraryPath({ KNOWLEDGE_GRAPHQLITE: 'off' }), null);
  assert.equal(graphqliteLibraryPath({ KNOWLEDGE_GRAPHQLITE: '/x/y/graphqlite.so' }), '/x/y/graphqlite.so');
  assert.match(graphqliteLibraryPath({}), /\.cache\/knowledge\/graphqlite\/1\.0\.0\/graphqlite\.(dylib|so|dll)$/);
});

test('graphqlite installer: pinned bytes are written, a sha512 mismatch installs nothing', async (t) => {
  const dir = scratch(t);
  const good = await releases(t, BYTES);
  const path = await installGraphqlite(dir, { ...TARGET, baseUrl: good.baseUrl, pins: pins(BYTES) });
  assert.equal(path, join(dir, 'graphqlite.so'));
  assert.deepEqual(good.requests, ['/v1/graphqlite-linux-x86_64.so']);
  assert.deepEqual(readdirSync(dir), ['graphqlite.so']);

  const other = scratch(t);
  const bad = await releases(t, Buffer.from('tampered'));
  await assert.rejects(installGraphqlite(other, { ...TARGET, baseUrl: bad.baseUrl, pins: pins(BYTES) }), /sha512 mismatch/);
  assert.deepEqual(readdirSync(other), []);
  await assert.rejects(installGraphqlite(other, { platform: 'freebsd', arch: 'x64', pins: pins(BYTES) }), /no build for freebsd-x86_64/);
});

test('ensureGraphqlite never throws and only fetches what is missing', async (t) => {
  assert.deepEqual(await ensureGraphqlite({ KNOWLEDGE_GRAPHQLITE: 'off' }), { action: 'off' });
  const dir = scratch(t);
  const file = join(dir, 'graphqlite.so');
  const release = await releases(t, BYTES);
  const options = { ...TARGET, baseUrl: release.baseUrl, pins: pins(BYTES) };
  assert.deepEqual(await ensureGraphqlite({ KNOWLEDGE_GRAPHQLITE: file }, options), { action: 'installed', path: file });
  assert.deepEqual(await ensureGraphqlite({ KNOWLEDGE_GRAPHQLITE: file }, options), { action: 'present', path: file });
  assert.equal(release.requests.length, 1);
  const wrongName = await ensureGraphqlite({ KNOWLEDGE_GRAPHQLITE: join(dir, 'other.so') }, options);
  assert.equal(wrongName.action, 'skipped');
  const down = await ensureGraphqlite({ KNOWLEDGE_GRAPHQLITE: join(scratch(t), 'graphqlite.so') },
    { ...TARGET, baseUrl: 'http://127.0.0.1:9', pins: pins(BYTES) });
  assert.equal(down.action, 'failed');
  assert.match(down.install, /knowledge-graphqlite\.mjs" install/);
  const mismatch = await ensureGraphqlite({ KNOWLEDGE_GRAPHQLITE: join(scratch(t), 'graphqlite.so') },
    { ...TARGET, baseUrl: (await releases(t, Buffer.from('tampered'))).baseUrl, pins: pins(BYTES) });
  assert.equal(mismatch.action, 'failed');
  assert.match(mismatch.error, /sha512 mismatch/);
});

test('openGraph: off, absent and unloadable libraries answer {ok:false} and never throw', (t) => {
  const edges = [{ source: 'a', target: 'b' }];
  assert.match(openGraph(edges, { KNOWLEDGE_GRAPHQLITE: 'off' }).reason, /off/);
  assert.match(openGraph(edges, { KNOWLEDGE_GRAPHQLITE: join(scratch(t), 'graphqlite.so') }).reason, /not installed/);
  const dir = scratch(t);
  const fake = join(dir, 'graphqlite.so');
  writeFileSync(fake, BYTES);
  const broken = openGraph(edges, { KNOWLEDGE_GRAPHQLITE: fake });
  assert.equal(broken.ok, false);
  assert.match(broken.reason, /failed to load/);
});

test('graphqlite engine: levels and PageRank on the real library', { skip }, () => {
  const edges = [['a', 'b'], ['c', 'b'], ['x', 'c'], ['y', 'x']].map(([source, target]) => ({ source, target }));
  const graph = openGraph(edges, withReal);
  assert.equal(graph.ok, true, graph.reason);
  try {
    assert.deepEqual(graph.levels('b', 1).map((level) => level.sort()), [['a', 'c']]);
    assert.deepEqual(graph.levels('b', 2).map((level) => level.sort()), [['a', 'c'], ['x']]);
    assert.deepEqual(graph.levels('nobody', 2), [[], []]);
    const ranks = graph.pageRank();
    assert.equal(ranks.size, 5);
    assert.deepEqual([...graph.pageRank()], [...ranks]);
    assert.ok(ranks.get('b') > ranks.get('a'));
  } finally {
    graph.close();
  }
  const first = openGraph(edges, withReal);
  const second = openGraph(edges, withReal);
  try {
    assert.deepEqual([...first.pageRank()].sort(), [...second.pageRank()].sort());
  } finally {
    first.close();
    second.close();
  }
});
