import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { fixture, jsonl, seed, write } from './fixtures/engine-kit.mjs';
import { MCP_TOOLS, handleMcpMessage } from './sqlite-knowledge.mjs';

const callCalibrate = async (root, args) => (await handleMcpMessage({
  jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'knowledge_calibrate', arguments: args },
}, { root, db: null })).result;

test('knowledge_calibrate is listed, returns the calibrate JSON and refuses a bad provider', async () => fixture(async (root) => {
  seed(root);
  const listed = await handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { root, db: null });
  const tool = listed.result.tools.find((item) => item.name === 'knowledge_calibrate');
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['provider', 'model']);
  assert.match(tool.description, /config\.json.*minutes.*blocks other calls/);

  const done = await callCalibrate(root, { provider: 'hash' });
  assert.equal(done.isError, undefined);
  assert.equal(done.structuredContent.key, 'hash/local-hash-v1:384');
  assert.equal(done.structuredContent.saved, false);

  const bad = await callCalibrate(root, { provider: 'nope' });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /provider must be hash, ollama or openai, not "nope"/);
}));

test('knowledge_calibrate asks the ollama server OLLAMA_HOST names', async () => fixture(async (root) => {
  const notes = Array.from({ length: 40 }, (_, i) => ({ id: `note-${i}`, path: `notes/note-${i}.md`, title: `Note ${i}` }));
  for (const [i, note] of notes.entries()) {
    const sentences = ['one', 'two', 'three', 'four'].map((word) => `mooring${i} ledger ${word} records every boat before the early dawn.`);
    write(join(root, note.path), `# ${note.title}\n\n${sentences.join(' ')}\n`);
  }
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(notes));
  const paths = [];
  const server = createServer((request, response) => {
    paths.push(request.url);
    response.writeHead(500).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const previous = process.env.OLLAMA_HOST;
  process.env.OLLAMA_HOST = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await callCalibrate(root, { provider: 'ollama', model: 'fake' })).isError, true);
    assert.ok(paths.includes('/api/embed'), paths.join());
  } finally {
    if (previous === undefined) delete process.env.OLLAMA_HOST;
    else process.env.OLLAMA_HOST = previous;
    server.closeAllConnections();
    server.close();
  }
}));

test('exposes index and retrieval through MCP tool calls', async () => fixture(async (root) => {
  seed(root);
  const initialize = await handleMcpMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' },
  }, { root, db: null });
  assert.equal(initialize.result.serverInfo.name, 'knowledge-local');

  const indexed = await handleMcpMessage({
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'knowledge_index', arguments: { provider: 'hash' } },
  }, { root, db: null });
  assert.equal(indexed.result.structuredContent.documents, 5);

  const searched = await handleMcpMessage({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'knowledge_search', arguments: { query: '배송 추적', limit: 2 } },
  }, { root, db: null });
  assert.equal(searched.result.isError, undefined);
  assert.equal(searched.result.structuredContent.results[0].id, 'shipping');
}));

test('knowledge_search filters by tags, type, date and source_kind, and refuses arguments it does not list', async () => fixture(async (root) => {
  write(join(root, 'notes', 'a.md'), '# A\n\nledger retry\n');
  write(join(root, 'notes', 'b.md'), '# B\n\nledger retry\n');
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl([
    { id: 'a', path: 'notes/a.md', title: 'A', type: 'decision', tags: ['x', 'y'], updated: '2026-03-01', source_refs: ['https://example.com/a'] },
    { id: 'b', path: 'notes/b.md', title: 'B', tags: ['x'], source_refs: ['src/b.ts'] },
  ]));
  const call = async (name, args) => (await handleMcpMessage({
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
  }, { root, db: null })).result;
  await call('knowledge_index', { provider: 'hash' });
  const search = async (filters) => (await call('knowledge_search', { query: 'ledger', ...filters })).structuredContent;
  const ids = async (filters) => (await search(filters)).results.map((item) => item.id).sort();

  assert.deepEqual(await ids({}), ['a', 'b']);
  assert.deepEqual(await ids({ tags: ['x', 'y'] }), ['a']);
  assert.deepEqual(await ids({ type: 'decision' }), ['a']);
  assert.deepEqual(await ids({ date_from: '2026-03-01', date_to: '2026-03-01' }), ['a']);
  assert.deepEqual(await ids({ source_kind: 'file' }), ['b']);
  assert.equal((await search({ date_to: '2026-12-31' })).filter.undated, 1);

  const empty = { tags: [], type: '', date_from: '', date_to: '', source_kind: '', domain: '' };
  assert.deepEqual(await search(empty), await search({}));

  for (const [args, key] of [
    [{ dateFrom: '2026-01-01' }, 'dateFrom'],
    [{ 'source-kind': 'url' }, 'source-kind'],
    [{ filter: { type: 'note' } }, 'filter'],
  ]) {
    const refused = await call('knowledge_search', { query: 'ledger', ...args });
    assert.equal(refused.isError, true, key);
    assert.match(refused.content[0].text, new RegExp(`argument ${key}$`));
  }
  for (const [args, message] of [
    [{ type: 'memo' }, /type must be one of/],
    [{ tags: [1] }, /tags must be a list of strings/],
    [{ date_from: '2026-13-01' }, /date_from/],
  ]) {
    const refused = await call('knowledge_search', { query: 'ledger', ...args });
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, message);
  }

  const { properties } = MCP_TOOLS.find((tool) => tool.name === 'knowledge_search').inputSchema;
  for (const name of ['date_from', 'date_to']) {
    assert.match(properties[name].description, /Undated documents are excluded and counted in filter\.undated/);
    assert.match(properties[name].description, /above 0, search again without dates before concluding/);
  }
}));

test('without a fixed root, a tool call uses the Codex workspace from _meta', async () => fixture(async (root) => {
  seed(root);
  const pluginDir = join(root, 'plugin-cache-dir');
  const meta = { 'x-codex-turn-metadata': { workspaces: { [root]: { has_changes: false } } } };
  const call = (context, _meta) => handleMcpMessage({
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'knowledge_status', arguments: {}, ...(_meta ? { _meta } : {}) },
  }, context);

  const codex = await call({ root: pluginDir, rootFixed: false, db: null }, meta);
  assert.equal(codex.result.structuredContent.root, root);

  const fixed = await call({ root: pluginDir, rootFixed: true, db: null }, meta);
  assert.equal(fixed.result.structuredContent.root, pluginDir);

  const noMeta = await call({ root: pluginDir, rootFixed: false, db: null });
  assert.equal(noMeta.result.structuredContent.root, pluginDir);
}));

test('knowledge_search passes graph_expand through, word or object, and rejects the old weight',async () => fixture(async (root) => {
  write(join(root, 'notes', 'a.md'), '# A\n\nledger retry\n');
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl([{ id: 'a', path: 'notes/a.md', title: 'A' }]));
  const call = async (args) => (await handleMcpMessage({
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'knowledge_search', arguments: args },
  }, { root, db: null }));
  await handleMcpMessage({
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'knowledge_index', arguments: { provider: 'hash' } },
  }, { root, db: null });
  assert.ok(MCP_TOOLS.find((tool) => tool.name === 'knowledge_search').inputSchema.properties.graph_expand);
  assert.deepEqual(MCP_TOOLS.find((tool) => tool.name === 'knowledge_search').inputSchema.properties.graph_expand.type, ['string', 'object']);
  for (const graph_expand of ['off', 'auto', 'on', { mode: 'on', hops: 2 }]) {
    const done = (await call({ query: 'ledger', graph_expand })).result;
    assert.equal(done.isError ?? false, false, JSON.stringify(graph_expand));
  }
  assert.match(JSON.stringify(await call({ query: 'ledger', graph_expand: '0.2' })), /off, auto, on/);
  // It reaches searchIndex as graphExpand, and the schema stays closed.
  const bad = await call({ query: 'ledger', graphExpand: 'on' });
  assert.match(JSON.stringify(bad), /does not accept the argument graphExpand/);
}));

test('knowledge_neighbors: without question the edge listing is unchanged; with one it adds judged notes', async () => fixture(async (root) => {
  const names = ['alpha', 'beta', 'gamma'];
  for (const name of names) write(join(root, 'notes', `${name}.md`), `# ${name}\n\nledger retry ${name}\n`);
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(names.map((id) => ({ id, path: `notes/${id}.md`, title: id }))));
  write(join(root, '_graph', 'nodes.jsonl'), jsonl(names.map((id) => ({ id, canonical_name: id, label: 'Note' }))));
  write(join(root, '_graph', 'edges.jsonl'), jsonl([
    { id: 'e1', source: 'alpha', target: 'beta', type: 'links' },
    { id: 'e2', source: 'gamma', target: 'alpha', type: 'parent' },
  ]));
  const call = async (name, args) => (await handleMcpMessage({
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
  }, { root, db: null })).result;
  await call('knowledge_index', { provider: 'hash' });
  assert.ok(MCP_TOOLS.find((tool) => tool.name === 'knowledge_neighbors').inputSchema.properties.question);

  const plain = (await call('knowledge_neighbors', { query: 'alpha' })).structuredContent;
  const node = (id) => ({ id, canonical_name: id, label: 'Note', aliases: [] });
  const edge = (id, source, target, type) => ({
    id, source: node(source), target: node(target), relationship_type: type, evidence: plain.edges[0].evidence, source_refs: [],
  });
  assert.deepEqual(plain, {
    root: plain.root,
    database: plain.database,
    query: 'alpha',
    node: node('alpha'),
    edges: [edge('e1', 'alpha', 'beta', 'links'), edge('e2', 'gamma', 'alpha', 'parent')],
  });

  const asked = (await call('knowledge_neighbors', { query: 'alpha', question: 'ledger retry' })).structuredContent;
  const { notes, graph_expand: graph, ...listing } = asked;
  assert.deepEqual(listing, plain);
  assert.deepEqual(notes.map((note) => note.id), ['beta']);
  assert.deepEqual({ ...notes[0], semantic_score: typeof notes[0].semantic_score },
    { id: 'beta', title: 'beta', path: 'notes/beta.md', hop: 1, semantic_score: 'number' });
  assert.deepEqual(graph.gate, { open: true, reason: 'explicit request' });
  assert.deepEqual(graph.kept_ids, ['beta']);
  assert.equal(typeof graph.min_cos, 'number');

  const none = (await call('knowledge_neighbors', { query: 'nothing-here', question: 'ledger retry' })).structuredContent;
  assert.equal(none.node, null);
  assert.deepEqual(none.notes, []);
}));
