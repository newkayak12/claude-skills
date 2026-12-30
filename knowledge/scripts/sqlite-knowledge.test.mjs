import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fixture, vectorSeed, withLibrary } from './fixtures/engine-kit.mjs';
import { buildIndex, parseArgs } from './sqlite-knowledge.mjs';

test('neighbors --question returns what knowledge_neighbors with a question returns', () => fixture(async (root) => {
  vectorSeed(root);
  const env = { KNOWLEDGE_SQLITE_VECTOR: 'off' };
  await withLibrary('off', () => buildIndex(root, { provider: 'hash' }));
  assert.equal(parseArgs(['neighbors', 'x', '--question', 'why']).question, 'why');
  const run = await cli(['neighbors', 'checkout', '--question', '결제 승인', '--root', root], env);
  assert.equal(run.code, 0, run.stderr);
  const found = JSON.parse(run.stdout);
  assert.ok(Array.isArray(found.notes) && found.graph_expand);
  const { stdout } = await mcpCall(root, env, {
    name: 'knowledge_neighbors', arguments: { query: 'checkout', question: '결제 승인' },
  });
  assert.deepEqual(JSON.parse(stdout.trim()).result.structuredContent, found);
}));

test('parses commands and validates bounded options', () => {
  assert.deepEqual(
    parseArgs(['search', 'payments', '--limit', '3', '--kind', 'chunk']).command,
    'search',
  );
  assert.throws(() => parseArgs(['index', '--provider', 'remote']), /Unsupported/);
  assert.throws(() => parseArgs(['search', 'x', '--limit', '0']), /--limit/);
  assert.equal(parseArgs(['eval', '--lexical-weight', '0.55']).lexicalWeight, 0.55);
  assert.throws(() => parseArgs(['eval', '--lexical-weight', '1.4']), /--lexical-weight/);
  assert.equal(parseArgs(['search', 'x']).graphExpand, null);
  assert.equal(parseArgs(['search', 'x', '--graph-expand', 'auto']).graphExpand, 'auto');
  assert.throws(() => parseArgs(['search', 'x', '--graph-expands', '1']), /Unknown argument/);
});

for (const [flag, key, value] of [
  ['--tags', 'tags', 'a,b'],
  ['--type', 'type', 'decision'],
  ['--date-from', 'dateFrom', '2026-01-01'],
  ['--date-to', 'dateTo', '2026-02-01'],
  ['--source-kind', 'sourceKind', 'url'],
]) {
  test(`parses ${flag} for search, list and eval`, () => {
    for (const command of ['search', 'list', 'eval']) {
      assert.equal(parseArgs([command, flag, value])[key], value);
      assert.equal(parseArgs([command])[key], null);
    }
    assert.throws(() => parseArgs(['search', 'x', flag]), /requires a value/);
  });
}

// ---- index-time auto-install of sqlite-vector ----

const CLI = fileURLToPath(new URL('./sqlite-knowledge.mjs', import.meta.url));
const LIB_NAME = `vector.${{ darwin: 'dylib', win32: 'dll' }[process.platform] || 'so'}`;

// A registry that counts every request and answers 404.
async function countingRegistry(run) {
  const state = { count: 0 };
  const server = createServer((request, response) => {
    state.count += 1;
    response.writeHead(404);
    response.end('missing');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  state.url = `http://127.0.0.1:${server.address().port}/`;
  try {
    return await run(state);
  } finally {
    await new Promise((done) => server.close(done));
  }
}

// Async, because the stub registry lives in this process.
function cli(args, env) {
  return new Promise((resolve) => {
    execFile(process.execPath, ['--no-warnings', CLI, ...args], { env: { ...process.env, ...env } },
      (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
  });
}

// One MCP request through a `serve` child; resolves with its stdout and stderr.
function mcpCall(root, env, params) {
  const child = spawn(process.execPath, ['--no-warnings', CLI, 'serve', '--root', root], { env: { ...process.env, ...env } });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const closed = new Promise((done) => child.on('close', done));
  child.stdin.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params })}\n`);
  return closed.then(() => ({ stdout, stderr }));
}

test('a bad type or date exits 1 with a message; MCP returns the ids the CLI returns for the same filter', () => fixture(async (root) => {
  vectorSeed(root);
  await withLibrary('off', () => buildIndex(root, { provider: 'hash' }));
  const env = { KNOWLEDGE_SQLITE_VECTOR: 'off' };
  const search = (...flags) => cli(['search', '결제 승인', '--root', root, ...flags], env);
  for (const [flags, message] of [
    [['--type', 'bogus'], /type must be one of/],
    [['--date-from', '2026-02-30'], /date_from.*real date/],
    [['--date-to', 'yesterday'], /date_to.*real date/],
    [['--date-from', '2026-02-01', '--date-to', '2026-01-01'], /later than date_to/],
  ]) {
    const failed = await search(...flags);
    assert.equal(failed.code, 1, flags.join(' '));
    assert.match(failed.stderr, message);
    assert.equal(failed.stdout, '');
  }
  const found = JSON.parse((await search('--type', 'note')).stdout);
  assert.ok(found.results.length > 0);
  const { stdout } = await mcpCall(root, env, {
    name: 'knowledge_search', arguments: { query: '결제 승인', type: 'note' },
  });
  const viaMcp = JSON.parse(stdout.trim()).result.structuredContent;
  assert.deepEqual(viaMcp.results.map((item) => item.id), found.results.map((item) => item.id));
  assert.deepEqual(viaMcp.filter, found.filter);
}));

test('an index with the library missing tries one install, warns once and searches on JS', () => fixture(async (root) => {
  vectorSeed(root);
  await countingRegistry(async (registry) => {
    const env = { KNOWLEDGE_SQLITE_VECTOR: join(root, 'lib', LIB_NAME), npm_config_registry: registry.url };
    const indexed = await cli(['index', '--root', root, '--provider', 'hash'], env);
    assert.equal(indexed.code, 0, indexed.stderr);
    assert.equal(indexed.stderr.match(/auto-install failed/g).length, 1, indexed.stderr);
    assert.match(indexed.stderr, /Retry: node ".*knowledge-vector\.mjs" install/);
    const result = JSON.parse(indexed.stdout);
    assert.equal(result.vector.state, 'js');
    assert.match(result.vector.reason, /^sqlite-vector auto-install failed: /);
    assert.match(result.vector.install, /knowledge-vector\.mjs" install/);
    assert.equal(registry.count, 1);
    const found = JSON.parse((await cli(['search', '결제 승인', '--root', root], env)).stdout);
    assert.equal(found.vector_path, 'js');
    assert.ok(found.results.length > 0);
  });
}));

test('--stages reaches calibrate only; another command or an unknown stage is refused', () => fixture(async (root) => {
  vectorSeed(root);
  const env = { KNOWLEDGE_SQLITE_VECTOR: 'off' };
  assert.equal(parseArgs(['calibrate', '--stages', 'graph_expand']).stages, 'graph_expand');
  assert.equal(parseArgs(['calibrate']).stages, null);
  assert.throws(() => parseArgs(['index', '--stages', 'graph_expand']), /--stages.*calibrate/);
  const failed = await cli(['calibrate', '--root', root, '--stages', 'spam'], env);
  assert.equal(failed.code, 1);
  assert.match(failed.stderr, /unknown calibrate stage "spam"/);
}));

test('KNOWLEDGE_SQLITE_VECTOR=off never asks the registry and prints no warning', () => fixture(async (root) => {
  vectorSeed(root);
  await countingRegistry(async (registry) => {
    const indexed = await cli(['index', '--root', root, '--provider', 'hash'],
      { KNOWLEDGE_SQLITE_VECTOR: 'off', npm_config_registry: registry.url });
    assert.equal(indexed.code, 0, indexed.stderr);
    assert.equal(indexed.stderr, '');
    assert.match(JSON.parse(indexed.stdout).vector.reason, /off/);
    assert.equal(registry.count, 0);
  });
}));

test('MCP knowledge_index with a refused registry still answers valid JSON on stdout', () => fixture(async (root) => {
  vectorSeed(root);
  const env = { KNOWLEDGE_SQLITE_VECTOR: join(root, 'lib', LIB_NAME), npm_config_registry: 'http://127.0.0.1:9/' };
  const { stdout, stderr } = await mcpCall(root, env, { name: 'knowledge_index', arguments: { provider: 'hash' } });
  const lines = stdout.trim().split('\n');
  assert.equal(lines.length, 1, stdout);
  assert.equal(JSON.parse(lines[0]).result.structuredContent.vector.state, 'js');
  assert.equal(stderr.match(/auto-install failed/g).length, 1, stderr);
}));

test('status for a misnamed override names the required file and offers no install command', () => fixture(async (root) => {
  vectorSeed(root);
  await withLibrary('off', () => buildIndex(root, { provider: 'hash' }));
  const status = await cli(['status', '--root', root], { KNOWLEDGE_SQLITE_VECTOR: join(root, 'lib', 'other.bin') });
  assert.equal(status.code, 0, status.stderr);
  const { vector } = JSON.parse(status.stdout);
  assert.ok(vector.reason.endsWith(`must name a file called ${LIB_NAME}`), vector.reason);
  assert.equal(vector.install, null);
}));

test('search, status and MCP reads never ask the registry, even with the library missing', () => fixture(async (root) => {
  vectorSeed(root);
  await withLibrary('off', () => buildIndex(root, { provider: 'hash' }));
  await countingRegistry(async (registry) => {
    const env = { KNOWLEDGE_SQLITE_VECTOR: join(root, 'lib', LIB_NAME), npm_config_registry: registry.url };
    const searched = await cli(['search', '결제 승인', '--root', root], env);
    assert.equal(searched.code, 0, searched.stderr);
    assert.equal(JSON.parse(searched.stdout).vector_path, 'js');
    const status = await cli(['status', '--root', root], env);
    assert.equal(status.code, 0, status.stderr);
    assert.match(JSON.parse(status.stdout).vector.reason, /next index tries to install it/);
    assert.ok(JSON.parse(status.stdout).vector.install.includes(fileURLToPath(new URL('./knowledge-vector.mjs', import.meta.url))));
    assert.match(JSON.parse(status.stdout).vector.install, /knowledge-vector\.mjs" install/);
    const { stdout } = await mcpCall(root, env, { name: 'knowledge_search', arguments: { query: '결제 승인' } });
    assert.ok(JSON.parse(stdout.trim()).result.structuredContent.results.length > 0);
    assert.equal(registry.count, 0);
  });
}));
