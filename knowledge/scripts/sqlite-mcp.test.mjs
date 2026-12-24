import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { fixture, seed } from './fixtures/engine-kit.mjs';
import { handleMcpMessage } from './sqlite-knowledge.mjs';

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
