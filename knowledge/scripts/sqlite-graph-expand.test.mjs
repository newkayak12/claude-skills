import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { GRAPH_PER_SEED, GRAPH_RRF_WEIGHT, GRAPH_SEEDS, expandGraph } from './sqlite-graph-expand.mjs';
import { graphqliteLibraryPath } from './knowledge-graphqlite.mjs';
import { buildIndex, searchIndex } from './sqlite-knowledge.mjs';

// Graph expansion off (option unset) must stay byte-identical to the engine
// before the feature. The golden was generated on the unmodified engine; regenerate
// it only by deliberate decision: GRAPH_EXPAND_GOLDEN_WRITE=1 node this-file.
const GRAPHQLITE = graphqliteLibraryPath();
process.env.npm_config_registry = 'http://127.0.0.1:9';
// Every test sets KNOWLEDGE_GRAPHQLITE itself (withGraphqlite); the default is off.
process.env.KNOWLEDGE_GRAPHQLITE = 'off';
process.env.HOME =mkdtempSync(join(tmpdir(), 'graph-expand-home-'));

const VAULT = fileURLToPath(new URL('./fixtures/eval-vault', import.meta.url));
const GOLDEN = fileURLToPath(new URL('./fixtures/graph-expand-off-golden.json', import.meta.url));
const questions = readFileSync(join(VAULT, '_knowledge/questions.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const text = (id) => questions.find((question) => question.id === id).question;

const CASES = [];
for (const id of ['lw-01', 'lw-02', 'lw-03', 'lw-04']) {
  for (const limit of [5, 8]) CASES.push({ id: `${id}-l${limit}-note`, query: text(id), options: { limit, group: 'note', lexicalWeight: 0.3 } });
}
CASES.push({ id: 'lw-01-l8-none', query: text('lw-01'), options: { limit: 8, group: 'none', lexicalWeight: 0.3 } });
CASES.push({ id: 'lw-03-l5-none', query: text('lw-03'), options: { limit: 5, group: 'none', lexicalWeight: 0.3 } });
CASES.push({ id: 'lw-01-l8-kind-note', query: text('lw-01'), options: { limit: 8, kind: 'note', lexicalWeight: 0.3 } });
CASES.push({ id: 'lw-03-l8-mmr', query: text('lw-03'), options: { limit: 8, mmr: 0.7, lexicalWeight: 0.3 } });
CASES.push({ id: 'lw-04-l8-recency', query: text('lw-04'), options: { limit: 8, recency: true, lexicalWeight: 0.3 } });

// Strip the temp database path and the fixture root; everything else is kept.
function normalise(value, root, database) {
  return JSON.parse(JSON.stringify(value, (key, item) => {
    if (key === 'database') return '<database>';
    if (key === 'root') return '<root>';
    return typeof item === 'string' ? item.split(root).join('<root>').split(database).join('<database>') : item;
  }));
}

async function live() {
  const dir = mkdtempSync(join(tmpdir(), 'graph-expand-off-'));
  const db = join(dir, 'knowledge.sqlite');
  try {
    await buildIndex(VAULT, { db, provider: 'hash', embedChars: 1800 });
    const entries = [];
    for (const { id, query, options } of CASES) {
      const output = await searchIndex(VAULT, query, { db, ...options });
      entries.push({ id, options: { query, ...options }, output: normalise(output, VAULT, db) });
    }
    return entries;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.env.GRAPH_EXPAND_GOLDEN_WRITE === '1') {
  writeFileSync(GOLDEN, `${JSON.stringify(await live(), null, 1)}\n`);
}

test('graph expansion unset: searchIndex output equals the pre-feature golden', async () => {
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));
  assert.ok(golden.length >= 12);
  const entries = await live();
  assert.deepEqual(entries.map((entry) => entry.id), golden.map((entry) => entry.id));
  for (const [index, entry] of entries.entries()) {
    assert.equal(JSON.stringify(entry.output), JSON.stringify(golden[index].output), entry.id);
    assert.ok(!('graph_expand' in entry.output), entry.id);
  }
});

test('graph expansion explicit off (option, env, config) equals the golden and adds no key', async () => {
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));
  const dir = mkdtempSync(join(tmpdir(), 'graph-expand-explicit-off-'));
  const db = join(dir, 'knowledge.sqlite');
  const configured = join(dir, 'root');
  try {
    await buildIndex(VAULT, { db, provider: 'hash', embedChars: 1800 });
    cpSync(VAULT, configured, { recursive: true });
    mkdirSync(join(configured, '_knowledge'), { recursive: true });
    writeFileSync(join(configured, '_knowledge/config.json'), JSON.stringify({ search: { graph_expand: 'off' } }));
    for (const { id, query, options } of CASES.slice(0, 4)) {
      const expected = JSON.stringify(golden.find((entry) => entry.id === id).output);
      const viaOption = await searchIndex(VAULT, query, { db, ...options, graphExpand: 'off' });
      assert.equal(JSON.stringify(normalise(viaOption, VAULT, db)), expected, `${id} option`);
      process.env.KNOWLEDGE_GRAPH_EXPAND = 'off';
      try {
        const viaEnv = await searchIndex(VAULT, query, { db, ...options });
        assert.equal(JSON.stringify(normalise(viaEnv, VAULT, db)), expected, `${id} env`);
      } finally {
        delete process.env.KNOWLEDGE_GRAPH_EXPAND;
      }
      const viaConfig = await searchIndex(configured, query, { db, ...options });
      assert.equal(JSON.stringify(normalise(viaConfig, configured, db)), expected, `${id} config`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('graph expansion constants are exported and model independent', () => {
  assert.equal(GRAPH_SEEDS, 5);
  assert.equal(GRAPH_PER_SEED, 8);
  assert.equal(typeof GRAPH_RRF_WEIGHT, 'number');
});

const FILLER = Array.from({ length: 24 }, (_, index) => `filler${String(index).padStart(2, '0')}`);
const WORDS = ['quartz', 'tundra', 'violin', 'walnut', 'yodel', 'zephyr'];

const nodeId = (name) => (name === 'gamma' || name === 'hub' ? name : `note:${name}`);

// A temp vault: notes/<name>.md, graph nodes (note nodes carry note_path) and edges.
function makeVault(notes, edges, extraNodes = []) {
  const dir = mkdtempSync(join(tmpdir(), 'graph-expand-vault-'));
  mkdirSync(join(dir, 'notes'));
  mkdirSync(join(dir, '_graph'));
  mkdirSync(join(dir, '_knowledge'));
  for (const [name, body] of Object.entries(notes)) writeFileSync(join(dir, 'notes', `${name}.md`), `# ${name}\n\n${body}\n`);
  writeFileSync(join(dir, '_knowledge/catalog.jsonl'), Object.keys(notes).map((name) => `${JSON.stringify({ id: name, title: name, path: `notes/${name}.md`, domain: name === 'outsider' ? 'elsewhere' : 'main' })}\n`).join(''));
  // gamma and hub are nodes whose id is the note id; the rest are found by note_path.
  const nodes = [
    ...Object.keys(notes).map((name) => ({ id: nodeId(name), canonical_name: name, label: 'Note', note_path: `notes/${name}.md` })),
    ...extraNodes,
  ];
  writeFileSync(join(dir, '_graph/nodes.jsonl'), `${nodes.map((node) => JSON.stringify(node)).join('\n')}\n`);
  writeFileSync(join(dir, '_graph/edges.jsonl'), edges.map(([source, target, type], index) => `${JSON.stringify({ id: `e${index}`, source, target, type: type || 'LINKS' })}\n`).join(''));
  return dir;
}

function baseNotes() {
  const notes = { alpha: 'quartz quartz quartz tundra violin walnut', beta: 'mango papaya lychee', gamma: 'guava kumquat persimmon', hub: 'index of everything listed here' };
  for (const name of FILLER) notes[name] = `${name} ordinary text about ${WORDS[FILLER.indexOf(name) % WORDS.length]} things`;
  return notes;
}

function baseEdges() {
  const edges = [[nodeId('alpha'), nodeId('beta')], ['concept:c', nodeId('alpha'), 'DESCRIBED_BY'], ['concept:c', nodeId('gamma'), 'DESCRIBED_BY']];
  for (const name of Object.keys(baseNotes()).filter((name) => name !== 'hub')) edges.push([nodeId('hub'), nodeId(name)]);
  return edges;
}

const CONCEPT = [{ id: 'concept:c', canonical_name: 'C', label: 'Concept' }];

async function withVault(vault, run) {
  const db = join(vault, 'knowledge.sqlite');
  try {
    await buildIndex(vault, { db, provider: 'hash', embedChars: 1800 });
    return await run(vault, db);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
}

const ids = (output) => output.results.map((item) => item.id);
const QUERY = 'quartz tundra violin walnut';
const NOTES = { kind: 'note' };

test('graph expansion on: a linked note enters the window, seeds are not duplicated, keys only when on', async () => {
  await withVault(makeVault(baseNotes(), baseEdges(), CONCEPT), async (root, db) => {
    const off = await searchIndex(root, QUERY, { db, limit: 6, ...NOTES });
    assert.ok(!ids(off).includes('beta'), `baseline misses beta: ${ids(off)}`);
    assert.ok(!('graph_expand' in off));
    assert.ok(off.results.every((item) => !('graph_expanded' in item)));
    const on = await searchIndex(root, QUERY, { db, limit: 6, graphExpand: '1', ...NOTES });
    assert.ok(ids(on).includes('beta'), `beta in ${ids(on)}`);
    assert.equal(new Set(ids(on)).size, ids(on).length);
    assert.equal(on.graph_expand.engine, 'sql');
    assert.equal(on.graph_expand.hops, 1);
    assert.equal(on.graph_expand.seeds.length, 5);
    assert.ok(on.graph_expand.promoted_ids.includes('beta'));
    assert.equal(on.graph_expand.added, on.graph_expand.promoted_ids.length);
    const touched = on.results.filter((item) => 'graph_expanded' in item);
    assert.ok(touched.length >= 1 && touched.every((item) => on.graph_expand.promoted_ids.includes(item.id)));
    for (const seed of on.graph_expand.seeds) assert.ok(!on.graph_expand.promoted_ids.includes(seed));
  });
});

test('graph expansion: concept neighbour is not a result at hops 1, the note behind it is reached at hops 2', async () => {
  await withVault(makeVault(baseNotes(), baseEdges(), CONCEPT), async (root, db) => {
    const one = await searchIndex(root, QUERY, { db, limit: 30, graphExpand: '0.2:1', ...NOTES });
    const two = await searchIndex(root, QUERY, { db, limit: 30, graphExpand: '0.2:2', ...NOTES });
    assert.ok(!one.graph_expand.promoted_ids.includes('gamma'));
    assert.ok(!one.graph_expand.promoted_ids.some((id) => id.includes('concept')));
    assert.ok(two.graph_expand.promoted_ids.includes('gamma'));
    assert.equal(two.graph_expand.engine, 'sql');
    assert.ok(two.graph_expand.fallback);
    const pagerank = await searchIndex(root, QUERY, { db, limit: 30, graphExpand: '0.2:2:pagerank', ...NOTES });
    assert.deepEqual(ids(pagerank), ids(two));
    assert.ok(pagerank.graph_expand.fallback);
  });
});

test('graph expansion: per-seed cap holds against a hub', async () => {
  await withVault(makeVault(baseNotes(), baseEdges(), CONCEPT), async (root, db) => {
    const reader = new DatabaseSync(db, { readOnly: true });
    try {
      const rows = new Map(reader.prepare('SELECT rowid, kind, document_id, note_id FROM documents').all().map((row) => [Number(row.rowid), row]));
      const alpha = [...rows.values()].find((row) => row.kind === 'note' && row.document_id === 'alpha');
      const ranked = [{ rowid: Number(alpha.rowid), row: alpha, score: 1 }];
      const { diagnostics } = expandGraph(reader, ranked, rows, { weight: 0.2, hops: 2, rank: 'degree' });
      assert.deepEqual(diagnostics.seeds, [alpha.document_id]);
      assert.equal(diagnostics.promoted_ids.length, GRAPH_PER_SEED);
      assert.ok(!diagnostics.promoted_ids.includes(alpha.document_id));
    } finally {
      reader.close();
    }
  });
});

test('graph expansion respects the path filter and group none', async () => {
  const notes = { ...baseNotes(), outsider: 'lemon lime orange' };
  const edges = [...baseEdges(), [nodeId('alpha'), nodeId('outsider')]];
  await withVault(makeVault(notes, edges, CONCEPT), async (root, db) => {
    const open = await searchIndex(root, QUERY, { db, limit: 30, graphExpand: '0.35', ...NOTES });
    assert.ok(open.graph_expand.promoted_ids.includes('outsider'));
    const filtered = await searchIndex(root, QUERY, { db, limit: 30, graphExpand: '0.35', domain: 'main', ...NOTES });
    assert.ok(!filtered.graph_expand.promoted_ids.includes('outsider'));
    assert.ok(!ids(filtered).includes('outsider'));
    const none = await searchIndex(root, QUERY, { db, limit: 8, group: 'none', graphExpand: '0.35' });
    assert.equal(none.group, 'none');
    assert.ok(none.graph_expand);
  });
});

test('graph expansion on an index without edges returns the off ids and added 0', async () => {
  await withVault(makeVault(baseNotes(), []), async (root, db) => {
    const off = await searchIndex(root, QUERY, { db, limit: 8, ...NOTES });
    const on = await searchIndex(root, QUERY, { db, limit: 8, graphExpand: 'on', ...NOTES });
    assert.deepEqual(ids(on), ids(off));
    assert.equal(on.graph_expand.added, 0);
    assert.equal(on.graph_expand.weight, GRAPH_RRF_WEIGHT);
  });
});

async function withGraphqlite(value, run) {
  const before = process.env.KNOWLEDGE_GRAPHQLITE;
  process.env.KNOWLEDGE_GRAPHQLITE = value;
  try {
    return await run();
  } finally {
    process.env.KNOWLEDGE_GRAPHQLITE = before;
  }
}

test('graphqlite off or uninstalled: pagerank requested gives the SQL degree ids, engine sql and a fallback', async () => {
  await withVault(makeVault(baseNotes(), baseEdges(), CONCEPT), async (root, db) => {
    const degree = await withGraphqlite('off', () => searchIndex(root, QUERY, { db, limit: 30, graphExpand: '0.2:2', ...NOTES }));
    for (const value of ['off', join(tmpdir(), 'no-such-dir', 'graphqlite.so')]) {
      const pagerank = await withGraphqlite(value, () => searchIndex(root, QUERY, { db, limit: 30, graphExpand: '0.2:2:pagerank', ...NOTES }));
      assert.deepEqual(pagerank.results, degree.results, value);
      assert.equal(pagerank.graph_expand.engine, 'sql');
      assert.ok(pagerank.graph_expand.fallback);
      assert.deepEqual(pagerank.graph_expand.promoted_ids, degree.graph_expand.promoted_ids);
    }
    const one = await withGraphqlite('off', () => searchIndex(root, QUERY, { db, limit: 30, graphExpand: '0.2:1:pagerank', ...NOTES }));
    const oneDegree = await withGraphqlite('off', () => searchIndex(root, QUERY, { db, limit: 30, graphExpand: '0.2:1', ...NOTES }));
    assert.deepEqual(one.results, oneDegree.results);
  });
});

const skipGraphqlite = GRAPHQLITE && existsSync(GRAPHQLITE) ? false : 'graphqlite library absent: set KNOWLEDGE_GRAPHQLITE to it';

test('graphqlite engine: 2-hop set equals the SQL 2-hop set, PageRank order is deterministic', { skip: skipGraphqlite }, async () => {
  await withVault(makeVault(baseNotes(), baseEdges(), CONCEPT), async (root, db) => {
    const run = (value, graphExpand) => withGraphqlite(value, () => searchIndex(root, QUERY, { db, limit: 30, graphExpand, ...NOTES }));
    const sql = await run('off', '0.2:2');
    const engine = await run(GRAPHQLITE, '0.2:2');
    assert.equal(engine.graph_expand.engine, 'graphqlite');
    assert.ok(!('fallback' in engine.graph_expand));
    assert.deepEqual([...engine.graph_expand.promoted_ids].sort(), [...sql.graph_expand.promoted_ids].sort());
    assert.ok(engine.graph_expand.promoted_ids.includes('gamma'));
    const first = await run(GRAPHQLITE, '0.2:2:pagerank');
    const second = await run(GRAPHQLITE, '0.2:2:pagerank');
    assert.equal(first.graph_expand.engine, 'graphqlite');
    assert.deepEqual(first.results, second.results);
    assert.deepEqual([...first.graph_expand.promoted_ids].sort(), [...sql.graph_expand.promoted_ids].sort());
  });
});
