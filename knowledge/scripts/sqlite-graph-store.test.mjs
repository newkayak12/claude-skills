import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fixture, jsonl, seed, write } from './fixtures/engine-kit.mjs';
import * as database from './sqlite-db.mjs';
import * as indexer from './sqlite-index.mjs';
import { buildIndex, searchIndex } from './sqlite-knowledge.mjs';

function graph(root, nodes, edges) {
  seed(root);
  write(join(root, '_graph', 'nodes.jsonl'), jsonl(nodes));
  write(join(root, '_graph', 'edges.jsonl'), jsonl(edges.map(([source, target, type], index) => ({
    id: `e${index}`, source, target, type,
  }))));
}

async function built(root, read) {
  const { database: path } = await buildIndex(root, { provider: 'hash', dimensions: 64 });
  const db = new DatabaseSync(path);
  try {
    return read(db);
  } finally {
    db.close();
  }
}

const lines = (path) => readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const assocVault = async (target) => (await import('./fixtures/assoc-vault.mjs')).writeAssocVault(target);

test('the associative fixture links notes by rule from their ids', () => fixture(async (root) => {
  await assocVault(root);
  const edges = lines(join(root, '_graph', 'edges.jsonl'));
  const from = (id) => Object.fromEntries(['links', 'counterpart', 'parent'].map((type) => [type, edges
    .filter((edge) => edge.source === `note:${id}` && edge.type === type)
    .map((edge) => edge.target.replace('note:', ''))]));
  assert.deepEqual(from('depuration-tank-marrowick'), {
    links: ['depuration-tank-papers-marrowick', 'depuration-tank-training-marrowick', 'depuration-tank-minutes-marrowick',
      'dive-boat-marrowick', 'fuel-store-marrowick'],
    counterpart: ['depuration-tank-pellgate'],
    parent: ['site-overview'],
  });
  // Both wrap: the last subject at the last site.
  assert.deepEqual(from('workwear-store-sandhollow'), {
    links: ['delivery-van-sandhollow', 'depuration-tank-sandhollow'],
    counterpart: ['workwear-store-marrowick'],
    parent: ['site-overview'],
  });
  const ids = lines(join(root, '_knowledge', 'catalog.jsonl')).map((record) => record.id);
  assert.deepEqual(from('site-overview').links, ids.filter((id) => id !== 'site-overview'));
  assert.deepEqual(from('site-overview').parent, []);
  const nodes = lines(join(root, '_graph', 'nodes.jsonl'));
  assert.equal(nodes.filter((node) => node.label === 'Note').length, ids.length);
  assert.equal(nodes.filter((node) => node.label === 'Concept').length, 10);
  assert.equal(new Set(nodes.map((node) => node.id)).size, nodes.length);
}));

test('the associative fixture indexes with a hub and every note node mapped', () => fixture(async (root) => {
  await assocVault(root);
  const found = await built(root, (db) => ({
    hub: db.prepare("SELECT degree FROM graph_nodes WHERE node_id = 'note:site-overview'").get().degree,
    unmapped: db.prepare("SELECT count(*) AS count FROM graph_nodes WHERE label = 'Note' AND note_id IS NULL").get().count,
  }));
  assert.ok(found.hub >= 50, `${found.hub}`);
  assert.equal(found.unmapped, 0);
}));

test('the associative fixture is identical on two runs', () => fixture(async (root) => {
  await assocVault(join(root, 'a'));
  await assocVault(join(root, 'b'));
  for (const file of ['nodes.jsonl', 'edges.jsonl']) {
    assert.ok(readFileSync(join(root, 'a', '_graph', file)).equals(readFileSync(join(root, 'b', '_graph', file))), file);
  }
}));

test('parent and structure links are structural, links are link, other relations are semantic', () => {
  const kinds = (types) => types.map((type) => indexer.edgeKind(type));
  assert.deepEqual(kinds(['parent', 'Child', 'MOC', 'index', 'tag']), Array(5).fill('structural'));
  assert.deepEqual(kinds(['link', 'LINKS']), ['link', 'link']);
  assert.deepEqual(kinds(['participant', 'cites', 'DESCRIBED_BY', 'counterpart']), Array(4).fill('semantic'));
});

test('the index stores each edge kind', () => fixture(async (root) => {
  graph(root, [{ id: 'a' }, { id: 'b' }], [['a', 'b', 'parent'], ['a', 'b', 'links'], ['a', 'b', 'cites']]);
  const rows = await built(root, (db) => db.prepare('SELECT kind FROM graph_edges ORDER BY edge_id').all());
  assert.deepEqual(rows.map((row) => row.kind), ['structural', 'link', 'semantic']);
}));

test('degree counts distinct other nodes over walked edges and specificity is its inverse', () => fixture(async (root) => {
  graph(root, ['hub', 'a', 'b', 'c', 'alone'].map((id) => ({ id })), [
    ['hub', 'a', 'links'],
    ['a', 'hub', 'cites'], // the same pair again, reversed
    ['hub', 'b', 'links'],
    ['hub', 'b', 'links'], // a duplicate edge
    ['hub', 'hub', 'links'], // a self-loop
    ['c', 'hub', 'parent'], // structure is not walked
  ]);
  const rows = await built(root, (db) => db.prepare('SELECT node_id, degree, specificity FROM graph_nodes').all());
  const stats = Object.fromEntries(rows.map((row) => [row.node_id, [row.degree, row.specificity]]));
  assert.deepEqual(stats, { hub: [2, 0.5], a: [1, 1], b: [1, 1], c: [0, 1], alone: [0, 1] });
}));

test('a node maps to its note by id, else by path, else to none', () => fixture(async (root) => {
  graph(root, [
    { id: 'payments' },
    { id: 'n:by-note-path', note_path: 'notes/shipping.md' },
    { id: 'n:by-path', path: 'notes/payments.md' },
    { id: 'concept:none', note_path: 'notes/missing.md' },
  ], []);
  const rows = await built(root, (db) => db.prepare('SELECT node_id, note_id FROM graph_nodes').all());
  assert.deepEqual(Object.fromEntries(rows.map((row) => [row.node_id, row.note_id])), {
    payments: 'payments', 'n:by-note-path': 'shipping', 'n:by-path': 'payments', 'concept:none': null,
  });
}));

test('the schema version stays 5 and no graph table is added', () => fixture(async (root) => {
  seed(root);
  const found = await built(root, (db) => ({
    version: db.prepare("SELECT value FROM metadata WHERE key = 'schema_version'").get().value,
    tables: db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'graph%' ORDER BY name").all()
      .map((row) => row.name),
    columns: database.hasGraphColumns(db),
  }));
  assert.deepEqual(found, { version: '5', tables: ['graph_edges', 'graph_nodes'], columns: true });
}));

test('an index without the graph columns still opens and searches', () => fixture(async (root) => {
  seed(root);
  const columns = await built(root, (db) => {
    db.exec('ALTER TABLE graph_edges DROP COLUMN kind');
    for (const column of ['note_id', 'degree', 'specificity']) db.exec(`ALTER TABLE graph_nodes DROP COLUMN ${column}`);
    return database.hasGraphColumns(db);
  });
  assert.equal(columns, false);
  const found = await searchIndex(root, '결제 승인', { limit: 3 });
  assert.ok(found.results.length > 0);
}));
