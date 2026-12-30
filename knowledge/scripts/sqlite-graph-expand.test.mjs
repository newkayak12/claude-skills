import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync,mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { embeddingsStub, rerankerStub } from './fixtures/engine-kit.mjs';
import { graphqliteLibraryPath } from './knowledge-graphqlite.mjs';
import {
  buildGraph, expandGraph, noteEvidence, placeSurvivors, seedNodes, spread, walkAndJudge,
} from './sqlite-graph-expand.mjs';
import { buildIndex, searchIndex } from './sqlite-knowledge.mjs';

// Graph expansion off (option unset) must stay byte-identical to the engine
// before the feature. The golden was generated on the unmodified engine; regenerate
// it only by deliberate decision: GRAPH_EXPAND_GOLDEN_WRITE=1 node this-file.
const GRAPHQLITE = graphqliteLibraryPath();
process.env.npm_config_registry = 'http://127.0.0.1:9';
process.env.KNOWLEDGE_GRAPHQLITE = 'off';
process.env.KNOWLEDGE_CACHE = 'off';
process.env.HOME = mkdtempSync(join(tmpdir(), 'graph-expand-home-'));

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

async function withEvalIndex(run) {
  const dir = mkdtempSync(join(tmpdir(), 'graph-expand-eval-'));
  const db = join(dir, 'knowledge.sqlite');
  try {
    await buildIndex(VAULT, { db, provider: 'hash', embedChars: 1800 });
    return await run(db, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function live() {
  return withEvalIndex(async (db) => {
    const entries = [];
    for (const { id, query, options } of CASES) {
      const output = await searchIndex(VAULT, query, { db, ...options });
      entries.push({ id, options: { query, ...options }, output: normalise(output, VAULT, db) });
    }
    return entries;
  });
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
  await withEvalIndex(async (db, dir) => {
    const configured = join(dir, 'root');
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
  });
});

test('a closed gate leaves every golden case exactly as off', async () => {
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));
  await withEvalIndex(async (db) => {
    for (const { id, query, options } of CASES) {
      // No cosine gap is below 0.
      const { graph_expand: graph, ...output } = await searchIndex(VAULT, query, { db, ...options, graphExpand: { mode: 'auto', gap: 0 } });
      assert.equal(graph.gate.open, false, id);
      assert.equal(JSON.stringify(normalise(output, VAULT, db)), JSON.stringify(golden.find((entry) => entry.id === id).output), id);
    }
  });
});

test('auto at the default gap opens for some fixture queries and closes for others', async () => {
  await withEvalIndex(async (db) => {
    const open = new Set();
    for (const { question } of questions.slice(0, 30)) {
      const found = await searchIndex(VAULT, question, { db, graphExpand: 'auto' });
      assert.equal(found.graph_expand.mode, 'auto');
      assert.equal(typeof found.graph_expand.gate.gap, 'number');
      assert.equal(found.graph_expand.gate.open, found.graph_expand.gate.gap < 0.05);
      open.add(found.graph_expand.gate.open);
    }
    assert.deepEqual([...open].sort(), [false, true]);
  });
});

// --- the walk and the judge on a hand-made graph -----------------------------

// A node id is its note id; `c:` ids are concepts without a note.
function graphOf(edges, extra = []) {
  const beside = new Map();
  for (const [a, b] of edges) {
    for (const [node, other] of [[a, b], [b, a]]) beside.set(node, (beside.get(node) ?? new Set()).add(other));
  }
  const given = new Map(extra.map((node) => [node.node_id, node]));
  const ids = new Set([...edges.flat(), ...given.keys()]);
  const nodes = [...ids].map((id) => ({
    node_id: id,
    canonical_name: id,
    label: id.startsWith('c:') ? 'Concept' : 'Note',
    aliases_json: '[]',
    note_id: id.startsWith('c:') ? null : id,
    specificity: 1 / Math.max(1, beside.get(id)?.size ?? 0),
    ...given.get(id),
  }));
  return buildGraph(nodes, edges.map(([source, target]) => ({ source, target })));
}

// cosine per note; a string is the reason no vector evidence exists.
const evidenceOf = (cosines, ranks = {}) => (id) => (typeof cosines[id] === 'string'
  ? { reason: cosines[id] }
  : { rowid: id, cos: cosines[id] ?? 0, rank: ranks[id] ?? Infinity, item: { rowid: id, row: { kind: 'note', document_id: id, note_id: id } } });

const walk = (graph, cosines, extra = {}) => walkAndJudge({
  graph, from: new Map([['s', 1]]), present: new Set(['s']), hops: 1, minCos: 0.5, byRank: false,
  evidence: evidenceOf(cosines, extra.ranks), env: {}, ...extra,
});
const kept = (out) => out.survivors.map((item) => item.id);
const reasons = (out) => Object.fromEntries(out.dropped.map(({ id, reason }) => [id, reason]));

test('a hub receives and passes less activation than a specific node', () => {
  const graph = graphOf([['s', 'specific'], ['s', 'hub'], ...['a', 'b', 'c', 'd'].map((id) => ['hub', id]), ['specific', 'far']]);
  const notes = spread(graph, new Map([['s', 1]]), (id) => [...graph.beside.get(id)], new Set(['s']));
  assert.ok(notes.get('specific').mass > notes.get('hub').mass, `${notes.get('specific').mass} ${notes.get('hub').mass}`);
  const second = spread(graph, new Map([['hub', 1], ['specific', 1]]), (id) => [...graph.beside.get(id)], new Set(['s', 'hub', 'specific']));
  assert.ok(second.get('far').mass > second.get('a').mass);
});

test('a concept without a note is a bridge at no hop cost and never a result', () => {
  const graph = graphOf([['s', 'c:x'], ['c:x', 't']]);
  const out = walk(graph, { t: 0.9 });
  assert.deepEqual(kept(out), ['t']);
  assert.deepEqual(out.hops, [{ candidates: 1, kept: 1 }]);
  assert.deepEqual(out.dropped, []);
});

test('the judge drops just below min_cos, keeps just above, and keeps at most two', () => {
  const graph = graphOf(['below', 'above', 'best', 'next', 'out', 'bare'].map((id) => ['s', id]));
  const out = walk(graph, { below: 0.4999, above: 0.5001, best: 0.9, next: 0.8, out: 'filter', bare: 'no_vector' });
  assert.deepEqual(kept(out), ['best', 'next']);
  assert.deepEqual(reasons(out), { below: 'min_cos', above: 'top_k', out: 'filter', bare: 'no_vector' });
  assert.equal(out.hops[0].candidates, out.survivors.length + out.dropped.length);
  assert.deepEqual(kept(walk(graphOf([['s', 'below'], ['s', 'above']]), { below: 0.4999, above: 0.5001 })), ['above']);
});

test('hash orders survivors by first-pass rank, a trained model by cosine', () => {
  const graph = graphOf([['s', 'match'], ['s', 'noise'], ['s', 'other']]);
  const cosines = { match: 0.6, noise: 0.9, other: 0.95 };
  const ranks = { match: 3, noise: 40, other: 41 };
  assert.deepEqual(kept(walk(graph, cosines, { ranks, byRank: true })), ['match', 'noise']);
  assert.deepEqual(kept(walk(graph, cosines, { ranks, byRank: false })), ['other', 'noise']);
});

test('at most 50 candidates reach the judge, by activation', () => {
  const ids = Array.from({ length: 60 }, (_, i) => `n${String(i).padStart(2, '0')}`);
  const out = walk(graphOf(ids.map((id) => ['s', id])), Object.fromEntries(ids.map((id) => [id, 0.9])));
  assert.equal(out.dropped.filter((item) => item.reason === 'activation_cut').length, 10);
  assert.equal(out.hops[0].candidates, 60);
  assert.equal(out.survivors.length + out.dropped.length, 60);
});

test('hop 2 does not run when hop 1 keeps nothing, and reaches a 2-hop note when it keeps one', () => {
  const graph = graphOf([['s', 'one'], ['one', 'two']]);
  const none = walk(graph, { one: 0.1, two: 0.9 }, { hops: 2 });
  assert.deepEqual(none.hops, [{ candidates: 1, kept: 0 }]);
  assert.deepEqual(kept(none), []);
  const some = walk(graph, { one: 0.8, two: 0.9 }, { hops: 2 });
  assert.deepEqual(some.hops, [{ candidates: 1, kept: 1 }, { candidates: 1, kept: 1 }]);
  assert.deepEqual(kept(some), ['two', 'one']);
  assert.deepEqual(some.survivors.map((item) => item.hop), [2, 1]);
});

test('typed seeds: matched non-note labels only; a matched typed note outside the window is judged', () => {
  const graph = graphOf([['s', 'x'], ['c:q', 'y'], ['titled', 'z']], [
    { node_id: 'c:q', canonical_name: 'Quartz', label: 'Concept', note_id: null, specificity: 1 },
    { node_id: 'titled', canonical_name: 'Quartz', label: 'NOTE', specificity: 1 },
    { node_id: 'event', canonical_name: 'Other', aliases_json: '["Quartz"]', label: 'Event', note_id: 'event', specificity: 1 },
  ]);
  const { from, typed, matched } = seedNodes(graph, 'where is the quartz kept', ['s'], new Set(['s']));
  assert.deepEqual(typed, ['c:q', 'event']);
  assert.ok(from.has('s') && !from.has('titled'));
  assert.ok(Math.abs([...from.values()].reduce((sum, value) => sum + value, 0) - 1) < 1e-9);
  assert.deepEqual([...matched.keys()], ['event']);
  const out = walk(graph, { event: 0.9, y: 0.1, x: 0.1 }, { from, matched });
  assert.deepEqual(kept(out), ['event']);
});

// --- merge -------------------------------------------------------------------

const row = (id, kind = 'note') => ({ kind, document_id: id, note_id: kind === 'note' ? id : null });
const window = (ids) => ids.map((id) => ({ rowid: id, row: id.startsWith('node') ? row(id, 'node') : row(id) }));
const survivor = (id, cos, rank = Infinity) => ({ id, cos, rank, hop: 1, item: { rowid: id, row: row(id) } });
const place = (results, survivors, { limit = results.length, merge = 'slots', byRank = false, cosines = {}, ranks = {} } = {}) => {
  const out = placeSurvivors(results, survivors, { limit, merge, byRank, evidence: evidenceOf(cosines, ranks) });
  return { ids: out.results.map((item) => item.rowid), placed: out.placed.map((item) => item.id), evicted: out.evicted.map((item) => item.rowid) };
};
const EIGHT = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8'];

test('slots and beat never move results 1-5, and take places from the tail', () => {
  for (const merge of ['slots', 'beat']) {
    const out = place(window(EIGHT), [survivor('a', 0.9), survivor('b', 0.8)], { merge, cosines: Object.fromEntries(EIGHT.map((id) => [id, 0.1])) });
    assert.deepEqual(out.ids, ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'a', 'b'], merge);
    assert.deepEqual(out.evicted, ['r8', 'r7']);
  }
});

test('a window shorter than limit is filled first, then the tail gives way', () => {
  const out = place(window(EIGHT.slice(0, 7)), [survivor('a', 0.9), survivor('b', 0.8)], { limit: 8 });
  assert.deepEqual(out.ids, ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'a', 'b']);
  assert.deepEqual(out.evicted, ['r7']);
});

test('graph-node results give way first and relation-promoted results never', () => {
  const results = window(['r1', 'r2', 'r3', 'r4', 'r5', 'node6', 'r7', 'r8']);
  results[7].promotion = { matched: 2 };
  assert.deepEqual(place(results, [survivor('a', 0.9)]).evicted, ['node6']);
  assert.deepEqual(place(results, [survivor('a', 0.9), survivor('b', 0.8)]).evicted, ['node6', 'r7']);
  const all = window(EIGHT);
  for (const item of all.slice(5)) item.promotion = { matched: 2 };
  assert.deepEqual(place(all, [survivor('a', 0.9)]), { ids: EIGHT, placed: [], evicted: [] });
});

test('beat keeps a survivor out unless its evidence beats the note it would replace', () => {
  const cosines = { r7: 0.5, r8: 0.7 };
  const out = place(window(EIGHT), [survivor('a', 0.6)], { merge: 'beat', cosines });
  assert.deepEqual(out, { ids: EIGHT, placed: [], evicted: [] });
  assert.deepEqual(place(window(EIGHT), [survivor('a', 0.8)], { merge: 'beat', cosines }).evicted, ['r8']);
  assert.deepEqual(place(window(EIGHT), [survivor('a', 0.6)], { merge: 'slots', cosines }).evicted, ['r8']);
});

test('hash: a strong lexical hit at position 6 with the lowest cosine stays while 7 and 8 can give way', () => {
  const cosines = { r6: 0.01, r7: 0.5, r8: 0.5 };
  const ranks = { r6: 0, r7: 6, r8: 7 };
  for (const merge of ['slots', 'beat']) {
    const out = place(window(EIGHT), [survivor('a', 0.9, 1), survivor('b', 0.9, 2)], { merge, byRank: true, cosines, ranks });
    assert.deepEqual(out.evicted, ['r8', 'r7'], merge);
    assert.ok(out.ids.includes('r6'));
  }
});

test('a note with chunks is judged by its best row inside the filter', () => {
  const vector = (...values) => Buffer.from(new Float32Array(values).buffer);
  const rows = new Map([
    [1, { rowid: 1, kind: 'note', document_id: 'a', note_id: 'a', text: 'x', embedding: vector(0, 1) }],
    [2, { rowid: 2, kind: 'chunk', document_id: 'a-1', note_id: 'a', text: 'x', embedding: vector(1, 0) }],
    [3, { rowid: 3, kind: 'note', document_id: 'b', note_id: 'b', text: ' ', embedding: vector(1, 0) }],
  ]);
  const ranked = [{ rowid: 1, row: rows.get(1), score: 2 }, { rowid: 2, row: rows.get(2), score: 1 }];
  const evidence = noteEvidence({ db: null, rowsById: rows, ranked, queryVector: new Float32Array([1, 0]) });
  assert.deepEqual([evidence('a').rowid, evidence('a').cos, evidence('a').rank], [2, 1, 0]);
  assert.equal(evidence('b').reason, 'no_vector');
  assert.equal(evidence('gone').reason, 'filter');
});

test('the gate stays closed without a query vector or graph columns, and at a limit of 5 or less', () => {
  const base = { results: [], limit: 8, setting: { mode: 'on', merge: 'slots' }, queryVector: new Float32Array(1), columns: true };
  const reason = (change) => expandGraph({ ...base, ...change }).diagnostics.gate;
  assert.equal(reason({ queryVector: null }).reason, 'no query vector');
  assert.match(reason({ columns: false }).reason, /run knowledge_index again/);
  assert.match(reason({ limit: 5 }).reason, /adds nothing/);
  assert.equal(reason({ limit: 5 }).open, false);
});

// --- end to end --------------------------------------------------------------

const FILLER = Array.from({ length: 24 }, (_, index) => `filler${String(index).padStart(2, '0')}`);
const WORDS = ['quartz', 'tundra', 'violin', 'walnut', 'yodel', 'zephyr'];

// A temp vault: notes/<name>.md, one graph node per note and the given edges.
function makeVault(notes, edges) {
  const dir = mkdtempSync(join(tmpdir(), 'graph-expand-vault-'));
  mkdirSync(join(dir, 'notes'));
  mkdirSync(join(dir, '_graph'));
  mkdirSync(join(dir, '_knowledge'));
  for (const [name, body] of Object.entries(notes)) writeFileSync(join(dir, 'notes', `${name}.md`), `# ${name}\n\n${body}\n`);
  writeFileSync(join(dir, '_knowledge/catalog.jsonl'), Object.keys(notes).map((name) => `${JSON.stringify({ id: name, title: name, path: `notes/${name}.md`, domain: name === 'outsider' ? 'elsewhere' : 'main' })}\n`).join(''));
  writeFileSync(join(dir, '_graph/nodes.jsonl'), Object.keys(notes).map((name) => `${JSON.stringify({ id: name, canonical_name: name, label: 'Note' })}\n`).join(''));
  writeFileSync(join(dir, '_graph/edges.jsonl'), edges.map(([source, target, type], index) => `${JSON.stringify({ id: `e${index}`, source, target, type: type || 'LINKS' })}\n`).join(''));
  return dir;
}

function baseNotes() {
  const notes = { alpha: 'quartz quartz quartz tundra violin walnut', beta: 'mango papaya lychee', outsider: 'lemon lime orange' };
  for (const name of FILLER) notes[name] = `${name} ordinary text about ${WORDS[FILLER.indexOf(name) % WORDS.length]} things`;
  return notes;
}

async function withVault(vault, run, options = { provider: 'hash' }) {
  const db = join(vault, 'knowledge.sqlite');
  try {
    await buildIndex(vault, { db, embedChars: 1800, ...options });
    return await run(vault, db);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
}

const ids = (output) => output.results.map((item) => item.id);
const QUERY = 'quartz tundra violin walnut';
const NOTES = { kind: 'note', limit: 8 };
// Every candidate passes, so what these tests see is the walk and the merge.
const ON = { mode: 'on', min_cos: -1 };
const linked = () => makeVault(baseNotes(), [['alpha', 'beta']]);

test('on: a linked note takes a tail place, 1-5 stay, and the reply says what happened', async () => {
  await withVault(linked(), async (root, db) => {
    const off = await searchIndex(root, QUERY, { db, ...NOTES });
    assert.ok(!ids(off).includes('beta'), `baseline misses beta: ${ids(off)}`);
    for (const merge of ['slots', 'beat']) {
      const on = await searchIndex(root, QUERY, { db, ...NOTES, graphExpand: { ...ON, merge } });
      assert.deepEqual(on.results.slice(0, 5), off.results.slice(0, 5), merge);
      assert.equal(on.results.length, off.results.length);
      assert.deepEqual(on.graph_expand.kept_ids, ['beta']);
      assert.equal(on.graph_expand.engine, 'js');
      assert.equal(on.graph_expand.merge, merge);
      assert.equal(on.graph_expand.min_cos, -1);
      assert.deepEqual(on.graph_expand.dropped, []);
      assert.deepEqual(on.graph_expand.hops, [{ candidates: 1, kept: 1 }]);
      assert.equal(on.graph_expand.seeds.length, 5);
    }
    const slots = await searchIndex(root, QUERY, { db, ...NOTES, graphExpand: ON });
    assert.equal(slots.graph_expand.merge, 'slots');
    assert.equal(ids(slots).at(-1), 'beta');
    assert.deepEqual(slots.results.at(-1).graph_expanded, { hop: 1 });
    assert.equal(typeof slots.results.at(-1).semantic_score, 'number');
    assert.deepEqual(slots.graph_expand.placed_ids, ['beta']);
    assert.deepEqual(slots.graph_expand.evicted_ids, [ids(off).at(-1)]);
    const five = await searchIndex(root, QUERY, { db, kind: 'note', limit: 5, graphExpand: ON });
    assert.deepEqual(five.results, off.results.slice(0, 5));
    assert.match(five.graph_expand.gate.reason, /adds nothing/);
  });
});

test('a note reachable only through a parent or child edge never appears', async () => {
  const vault = makeVault(baseNotes(), [['beta', 'alpha', 'parent'], ['alpha', 'outsider', 'CHILD']]);
  await withVault(vault, async (root, db) => {
    const on = await searchIndex(root, QUERY, { db, ...NOTES, graphExpand: { ...ON, hops: 2 } });
    assert.equal(on.graph_expand.gate.open, true);
    assert.deepEqual(on.graph_expand.kept_ids, []);
    assert.deepEqual(on.graph_expand.dropped, []);
  });
});

test('the default min_cos is the lowest cosine of the window', async () => {
  await withVault(linked(), async (root, db) => {
    const off = await searchIndex(root, QUERY, { db, ...NOTES });
    const on = await searchIndex(root, QUERY, { db, ...NOTES, graphExpand: 'on' });
    assert.ok(Math.abs(on.graph_expand.min_cos - Math.min(...off.results.map((item) => item.semantic_score))) < 1e-5);
  });
});

test('the filter is respected, and group none still expands', async () => {
  await withVault(makeVault(baseNotes(), [['alpha', 'outsider']]), async (root, db) => {
    const open = await searchIndex(root, QUERY, { db, ...NOTES, graphExpand: ON });
    assert.ok(ids(open).includes('outsider'));
    const filtered = await searchIndex(root, QUERY, { db, ...NOTES, domain: 'main', graphExpand: ON });
    assert.ok(!ids(filtered).includes('outsider'));
    assert.deepEqual(filtered.graph_expand.dropped, [{ id: 'outsider', reason: 'filter' }]);
    const none = await searchIndex(root, QUERY, { db, limit: 8, group: 'none', graphExpand: ON });
    assert.ok(ids(none).includes('outsider'));
  });
});

test('a note folded into a result as a duplicate counts as already in the window', async () => {
  const vault = makeVault({ ...baseNotes(), twin: 'x' }, [['alpha', 'twin']]);
  writeFileSync(join(vault, 'notes', 'twin.md'), readFileSync(join(vault, 'notes', 'alpha.md')));
  process.env.KNOWLEDGE_DEDUP = 'on';
  try {
    await withVault(vault, async (root, db) => {
      const on = await searchIndex(root, QUERY, { db, ...NOTES, graphExpand: ON });
      const folded = on.results.flatMap((item) => item.aliases_of ?? []).map((alias) => alias.id);
      assert.ok(folded.includes('twin') || folded.includes('alpha'), JSON.stringify(on.results[0]));
      assert.deepEqual(on.graph_expand.kept_ids, []);
      assert.deepEqual(on.graph_expand.dropped, []);
    });
  } finally {
    delete process.env.KNOWLEDGE_DEDUP;
  }
});

test('an index without the graph columns searches as before and says to index again',async () => {
  await withVault(linked(), async (root, db) => {
    const writer = new DatabaseSync(db);
    writer.exec('ALTER TABLE graph_edges DROP COLUMN kind');
    writer.close();
    const off = await searchIndex(root, QUERY, { db, ...NOTES });
    const on = await searchIndex(root, QUERY, { db, ...NOTES, graphExpand: ON });
    assert.deepEqual(on.results, off.results);
    assert.match(on.graph_expand.gate.reason, /run knowledge_index again/);
  });
});

test('no query vector closes the gate', async () => {
  const stub = await embeddingsStub();
  const vault = linked();
  const options = { provider: 'openai', model: 'stub', embedUrl: stub.url };
  await withVault(vault, async (root, db) => {
    await stub.close();
    const found = await searchIndex(root, QUERY, { db, ...NOTES, embedUrl: stub.url, graphExpand: ON });
    assert.equal(found.query_embedding.applied, false);
    assert.deepEqual(found.graph_expand.gate, { open: false, gap: null, reason: 'no query vector' });
  }, options);
});

test('a reranker can only remove survivors; when it fails the vector verdict stands', async () => {
  await withVault(linked(), async (root, db) => {
    const off = await searchIndex(root, QUERY, { db, ...NOTES });
    const run = async (second) => {
      let call = 0;
      const stub = await rerankerStub(({ documents }) => {
        call += 1;
        if (call === 1) return { status: 200, body: { results: documents.map((_, index) => ({ index, relevance_score: 1 - (index / 1000) })) } };
        return second(documents);
      });
      try {
        return await searchIndex(root, QUERY, { db, ...NOTES, graphExpand: ON, rerankerUrl: stub.url });
      } finally {
        await stub.close();
      }
    };
    const scores = (anchor, rest) => (documents) => ({ status: 200, body: { results: documents.map((_, index) => ({ index, relevance_score: index ? rest : anchor })) } });
    const keeps = await run(scores(0.5, 0.5));
    assert.deepEqual(keeps.graph_expand.kept_ids, ['beta']);
    assert.ok(ids(keeps).includes('beta'));
    assert.equal(keeps.results.at(-1).rerank_score, 0.5);
    const drops = await run(scores(0.9, 0.1));
    assert.deepEqual(drops.graph_expand.kept_ids, []);
    assert.deepEqual(drops.graph_expand.dropped, [{ id: 'beta', reason: 'reranker' }]);
    assert.deepEqual(ids(drops), ids(off));
    const fails = await run(() => ({ status: 500, body: { error: 'down' } }));
    assert.deepEqual(fails.graph_expand.kept_ids, ['beta']);
    assert.match(fails.graph_expand.rerank_error, /500/);
  });
});

test('a rebuild and another search during the second reranker request do not break the first', async () => {
  await withVault(linked(), async (root, db) => {
    for (const status of [200, 500]) {
      let call = 0;
      const server = createServer((request, response) => {
        let body = '';
        request.on('data', (chunk) => { body += chunk; });
        request.on('end', async () => {
          call += 1;
          const second = call === 2;
          if (second) {
            await buildIndex(root, { db, provider: 'hash', embedChars: 1800 });
            await searchIndex(root, QUERY, { db, ...NOTES });
          }
          const results = JSON.parse(body).documents.map((_, index) => ({ index, relevance_score: 1 - (index / 1000) }));
          if (second && status === 200) results[1].relevance_score = 1;
          response.writeHead(second ? status : 200, { 'content-type': 'application/json' });
          response.end(JSON.stringify(second && status !== 200 ? { error: 'down' } : { results }));
        });
      });
      await new Promise((done) => server.listen(0, '127.0.0.1', done));
      try {
        const found = await searchIndex(root, QUERY, {
          db, ...NOTES, graphExpand: ON, rerankerUrl: `http://127.0.0.1:${server.address().port}`,
        });
        assert.equal(call, 2);
        assert.ok(ids(found).includes('beta'), `${status}: ${ids(found)}`);
        assert.equal(Boolean(found.graph_expand.rerank_error), status === 500);
      } finally {
        await new Promise((done) => server.close(done));
      }
    }
  });
});

test('a superseded survivor is placed only below its replacement', () => {
  const replacers = new Map([['old', new Set(['new'])]]);
  const run = (results, survivors, limit = results.length) => placeSurvivors(results, survivors, {
    limit, merge: 'slots', byRank: false, evidence: () => ({ cos: 0, rank: 99 }), replacers,
  }).results.map((item) => item.row.document_id);
  const old = survivor('old', 0.9);
  assert.deepEqual(run(window(EIGHT), [old]), EIGHT);
  assert.deepEqual(run(window(EIGHT), [old, survivor('new', 0.8)]), [...EIGHT.slice(0, 7), 'new']);
  assert.deepEqual(run(window(EIGHT), [survivor('new', 0.9), old]), [...EIGHT.slice(0, 6), 'new', 'old']);
  // The replacement is the last result: another one gives way, and it stays pinned.
  const tail = [...EIGHT.slice(0, 7), 'new'];
  assert.deepEqual(run(window(tail), [old, survivor('other', 0.8)]), [...EIGHT.slice(0, 5), 'new', 'old', 'other']);
});

test('recency: a linked superseded note is kept but not placed while its replacement is absent', async () => {
  const vault = makeVault({ ...baseNotes(), oldp: 'mango papaya', newp: 'lychee guava' }, [['alpha', 'oldp']]);
  const catalog = join(vault, '_knowledge/catalog.jsonl');
  writeFileSync(catalog, readFileSync(catalog, 'utf8').replace('"id":"newp",', '"id":"newp","supersedes":["oldp"],'));
  await withVault(vault, async (root, db) => {
    const options = { db, ...NOTES, graphExpand: ON };
    assert.deepEqual((await searchIndex(root, QUERY, options)).graph_expand.placed_ids, ['oldp']);
    const recent = await searchIndex(root, QUERY, { ...options, recency: true });
    assert.ok(!ids(recent).includes('newp'));
    assert.deepEqual(recent.graph_expand.kept_ids, ['oldp']);
    assert.deepEqual(recent.graph_expand.placed_ids, []);
    assert.ok(!ids(recent).includes('oldp'));
  });
});

test('an index without edges, expansion on, returns the off ids', async () => {
  await withVault(makeVault(baseNotes(), []), async (root, db) => {
    const off = await searchIndex(root, QUERY, { db, ...NOTES });
    const on = await searchIndex(root, QUERY, { db, ...NOTES, graphExpand: 'on' });
    assert.deepEqual(ids(on), ids(off));
    assert.equal(on.graph_expand.gate.open, true);
    assert.deepEqual(on.graph_expand.kept_ids, []);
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

test('graphqlite off or missing gives the JS results, and is not opened behind a closed gate', async () => {
  await withVault(linked(), async (root, db) => {
    const run = (value, graphExpand) => withGraphqlite(value, () => searchIndex(root, QUERY, { db, ...NOTES, graphExpand }));
    const js = await run('off', ON);
    const missing = join(tmpdir(), 'no-such-dir', 'graphqlite.so');
    const fallback = await run(missing, ON);
    assert.deepEqual(fallback.results, js.results);
    assert.equal(fallback.graph_expand.engine, 'js');
    assert.match(fallback.graph_expand.fallback, /not installed/);
    assert.ok(!('fallback' in js.graph_expand));
    const closed = await run(missing, { mode: 'auto', gap: 0 });
    assert.ok(!('fallback' in closed.graph_expand));
  });
});

const skipGraphqlite = GRAPHQLITE && existsSync(GRAPHQLITE) ? false : 'graphqlite library absent: set KNOWLEDGE_GRAPHQLITE to it';

test('graphqlite engine: results equal the JS results', { skip: skipGraphqlite }, async () => {
  await withVault(makeVault(baseNotes(), [['alpha', 'beta'], ['beta', 'outsider']]), async (root, db) => {
    const run = (value) => withGraphqlite(value, () => searchIndex(root, QUERY, { db, ...NOTES, graphExpand: { ...ON, hops: 2 } }));
    const js = await run('off');
    const engine = await run(GRAPHQLITE);
    assert.equal(engine.graph_expand.engine, 'graphqlite');
    assert.ok(!('fallback' in engine.graph_expand));
    assert.deepEqual(engine.results, js.results);
    assert.deepEqual(engine.graph_expand.kept_ids, js.graph_expand.kept_ids);
  });
});
