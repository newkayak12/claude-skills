import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { fixture, jsonl, seed, write } from './fixtures/engine-kit.mjs';
import { handleMcpMessage } from './sqlite-knowledge.mjs';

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
