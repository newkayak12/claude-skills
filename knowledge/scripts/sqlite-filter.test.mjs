import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fixture, jsonl, noLibrary, write } from './fixtures/engine-kit.mjs';
import { buildIndex, indexStatus, listDocuments, searchIndex } from './sqlite-knowledge.mjs';

const HASH = { provider: 'hash', dimensions: 128 };
const QUERY = 'tide ledger';

// Writes notes (every body names the query words), chunks and nodes, then indexes.
async function vault(root, notes, { chunks = [], nodes = [] } = {}) {
  const rows = notes.map(({ body, ...note }) => {
    const path = note.path ?? `notes/${note.id}.md`;
    write(join(root, path), `# ${note.id}\n\n${body ?? `tide ledger ${note.id}.`}\n`);
    return { title: note.id, ...note, path };
  });
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(rows));
  if (chunks.length) write(join(root, '_rag', 'chunks.jsonl'), jsonl(chunks));
  if (nodes.length) write(join(root, '_graph', 'nodes.jsonl'), jsonl(nodes));
  return buildIndex(root, HASH);
}

const search = (root, options = {}) => searchIndex(root, QUERY, { limit: 50, group: 'none', ...options });
const ids = (found) => found.results.map((item) => item.id).sort();

const MIXED = [
  { id: 'src-url', type: 'api', domain: 'goods', tags: ['Sea', 'Ｗave'], updated: '2026-01-10', source_refs: ['https://example.test/a'] },
  { id: 'src-path', path: 'sources/raw.md', tags: ['sea'], date: '2026-02-01', source_refs: ['src/a.ts'] },
  { id: 'dec', type: 'decision', domain: 'goods', tags: ['wave'], last_updated: '2026-03-15T23:30:00-02:00', sources: ['mcp:knowledge_capture'] },
  { id: 'run', type: 'workflow', domain: 'ops', captured_at: '2026-04-01T05:00:00Z' },
  { id: 'run2', metadata: { doc_type: 'runbook', tags: ['sea'] }, source_kind: 'Slack' },
  { id: 'plain', type: 'concept', domain: 'ops', date: '2026-02-30' },
];
const ALL = MIXED.map((note) => note.id).sort();

test('F1 each filter alone and one combination, with the undated count', () => fixture(async (root) => {
  await vault(root, MIXED, { nodes: [{ id: 'node-tide', canonical_name: 'tide ledger', domain: 'goods' }] });
  const only = async (options, expected) => {
    const found = await search(root, options);
    assert.deepEqual(ids(found), [...expected].sort(), JSON.stringify(options));
    assert.equal(found.filter.documents, expected.length, JSON.stringify(options));
    return found;
  };
  await only({ domain: 'goods' }, ['src-url', 'dec', 'node-tide']);
  await only({ tags: ['SEA'] }, ['src-url', 'src-path', 'run2']);
  await only({ tags: ['sea', 'wave'] }, ['src-url']);
  await only({ tags: 'sea, wave' }, ['src-url']);
  await only({ type: 'source' }, ['src-url', 'src-path']);
  await only({ type: 'note' }, ['plain']);
  await only({ type: 'decision' }, ['dec']);
  await only({ type: 'runbook' }, ['run', 'run2']);
  await only({ sourceKind: 'url' }, ['src-url']);
  await only({ sourceKind: 'mcp' }, ['dec']);
  await only({ sourceKind: 'file' }, ['src-path']);
  await only({ sourceKind: 'slack' }, ['run2']);

  // Undated: run2, plain (no such day), and the node, which is never counted.
  const from = await only({ dateFrom: '2026-02-01' }, ['src-path', 'dec', 'run']);
  assert.equal(from.filter.undated, 2);
  const to = await only({ dateTo: '2026-02-01' }, ['src-url', 'src-path']);
  assert.equal(to.filter.undated, 2);
  // The offset puts dec on 2026-03-16 in UTC; both ends are inclusive.
  const range = await only({ dateFrom: '2026-03-16', dateTo: '2026-04-01' }, ['dec', 'run']);
  assert.equal(range.filter.undated, 2);
  const scoped = await only({ domain: 'ops', dateFrom: '2026-01-01' }, ['run']);
  assert.equal(scoped.filter.undated, 1);
  assert.equal((await only({ type: 'decision', dateTo: '2026-12-31' }, ['dec'])).filter.undated, 0);

  const combined = await only({ domain: 'goods', tags: ['wave'], type: 'source', sourceKind: 'url' }, ['src-url']);
  assert.deepEqual(combined.filter, { domain: 'goods', tags: ['wave'], type: 'source', sourceKind: 'url', documents: 1 });

  const listed = listDocuments(root, { tags: ['Sea'], type: 'source' });
  assert.deepEqual(listed.results.map((item) => item.id).sort(), ['src-path', 'src-url']);
  assert.deepEqual(listed.filters, { tags: ['sea'], type: 'source' });
  assert.ok(indexStatus(root).filters.column.includes('source-kind'));
}));

// 260 notes that are all about the query, and 3 long ones that mention it once.
function crowded(root) {
  const filler = Array.from({ length: 120 }, (_, index) => `unrelated${index}`).join(' ');
  return vault(root, [
    ...Array.from({ length: 260 }, (_, index) => ({
      id: `out-${index}`, title: 'tide ledger', summary: 'tide ledger', tags: ['other'], body: 'tide ledger tide ledger',
    })),
    ...[1, 2, 3].map((index) => ({ id: `in-${index}`, tags: ['mine'], body: `${filler} tide ledger` })),
  ]);
}

async function onlyMine(root, options) {
  const found = await searchIndex(root, QUERY, { limit: 3, tags: ['mine'], ...options });
  assert.deepEqual(ids(found), ['in-1', 'in-2', 'in-3']);
  return found;
}

const semanticFound = (found) => assert.deepEqual(found.results.map((item) => typeof item.semantic_score), ['number', 'number', 'number']);

test('F2 pre-filter: each signal finds in-scope notes that 260 others outrank', () => fixture(async (root) => {
  await crowded(root);
  const unfiltered = await searchIndex(root, QUERY, { limit: 3, lexicalWeight: 0 });
  assert.ok(ids(unfiltered).every((id) => id.startsWith('out-')), 'the crowd outranks');

  semanticFound(await onlyMine(root, { lexicalWeight: 0, vectorPath: 'js' }));

  const lexical = await onlyMine(root, { lexicalWeight: 1, vectorPath: 'js' });
  assert.deepEqual(lexical.results.map((item) => item.lexical_match), [true, true, true]);
  assert.equal(lexical.lexical_candidates, 3);
}));

test('F2 pre-filter on vec0', { skip: noLibrary }, () => fixture(async (root) => {
  await crowded(root);
  const found = await onlyMine(root, { lexicalWeight: 0, vectorPath: 'vec0' });
  assert.equal(found.vector_path, 'sqlite-vector');
  semanticFound(found);
}));

test('F3 relation promotion and evidence read the same scope', () => fixture(async (root) => {
  await vault(root, [
    { id: 'ledger', tags: ['mine'], body: 'ledger balance.' },
    { id: 'change', tags: ['mine'], body: 'change buckets.' },
    { id: 'hidden', body: 'hidden ledger zebra.' },
    { id: 'contrast', type: 'relation', participants: ['ledger', 'change'], body: 'ledger change axes.' },
    { id: 'pair', type: 'relation', tags: ['mine'], participants: ['ledger', 'hidden'], body: 'ledger versus another.' },
  ]);
  const open = await searchIndex(root, 'ledger change hidden', { limit: 5 });
  assert.ok(open.relation_promoted_ids.includes('contrast'));

  const found = await searchIndex(root, 'ledger change hidden zebra', { limit: 5, tags: ['mine'], lexicalWeight: 0.3 });
  const seen = [...ids(found), ...found.relation_promoted_ids, ...found.relation_participant_promoted_ids,
    ...found.relation_participant_evicted_ids];
  assert.ok(!seen.includes('contrast') && !seen.includes('hidden'), seen.join(', '));
  // "zebra" is only in the note out of scope.
  assert.ok(!found.evidence.rare_terms.includes('zebra'));
  assert.ok((await searchIndex(root, 'zebra', {})).evidence.rare_terms.includes('zebra'));
  const scores = (await searchIndex(root, 'ledger change hidden zebra', { limit: 50, tags: ['mine'] }))
    .results.map((item) => item.semantic_score);
  assert.equal(found.evidence.top_cos.toFixed(5), Math.max(...scores).toFixed(5));
}));

test('F4 a chunk inherits each field from its note, and its own value wins', () => fixture(async (root) => {
  await vault(root, [{
    id: 'parent', type: 'decision', domain: 'goods', tags: ['sea'], updated: '2026-01-05', source_refs: ['https://example.test/p'],
  }], {
    chunks: [
      { id: 'bare', note_id: 'parent', text: 'tide ledger bare', source_ref: 'notes/parent.md' },
      {
        id: 'own', note_id: 'parent', text: 'tide ledger own', domain: 'ops', tags: ['wave'], updated: '2026-06-01',
        doc_type: 'runbook', source_kind: 'file',
      },
      { id: 'noted', note_id: 'parent', text: 'tide ledger noted', metadata: { doc_type: 'note' } },
    ],
  });
  const chunks = async (options) => ids(await search(root, { kind: 'chunk', ...options }));
  assert.deepEqual(await chunks({ domain: 'goods' }), ['bare', 'noted']);
  assert.deepEqual(await chunks({ domain: 'ops' }), ['own']);
  assert.deepEqual(await chunks({ tags: ['sea'] }), ['bare', 'noted']);
  assert.deepEqual(await chunks({ tags: ['wave'] }), ['own']);
  assert.deepEqual(await chunks({ dateTo: '2026-01-05' }), ['bare', 'noted']);
  assert.deepEqual(await chunks({ dateFrom: '2026-06-01' }), ['own']);
  assert.deepEqual(await chunks({ type: 'decision' }), ['bare']);
  assert.deepEqual(await chunks({ type: 'runbook' }), ['own']);
  assert.deepEqual(await chunks({ type: 'note' }), ['noted']);
  // A source_ref that is a note path does not turn a url note's chunk into a file.
  assert.deepEqual(await chunks({ sourceKind: 'url' }), ['bare', 'noted']);
  assert.deepEqual(await chunks({ sourceKind: 'file' }), ['own']);
}));

function dropColumns(database) {
  const db = new DatabaseSync(database);
  for (const column of ['filter_type', 'filter_date', 'filter_tags', 'filter_source_kinds']) {
    db.exec(`ALTER TABLE documents DROP COLUMN ${column}`);
  }
  db.close();
}

const EMPTY = { kind: '', domain: '', docType: '', section: '', pathPrefix: '', tags: [], type: '', dateFrom: '', dateTo: null, sourceKind: '' };

test('F5 without a filter the result is the same: empty values, and no filter columns', () => fixture(async (root) => {
  const built = await vault(root, MIXED);
  const plain = await search(root);
  assert.ok(!('filter' in plain));
  assert.deepEqual(ids(plain), ALL);
  assert.equal(JSON.stringify(await search(root, EMPTY)), JSON.stringify(plain));
  assert.equal(JSON.stringify(await search(root, { tags: [''] })), JSON.stringify(plain));
  dropColumns(built.database);
  assert.equal(JSON.stringify(await search(root)), JSON.stringify(plain));
}));

test('F6 an index without the columns says to reindex, which reuses the embeddings', () => fixture(async (root) => {
  const built = await vault(root, MIXED);
  dropColumns(built.database);
  const message = /index has no filter columns: run knowledge_index again \(embeddings are reused\)/;
  for (const options of [{ tags: ['sea'] }, { type: 'note' }, { dateFrom: '2026-01-01' }, { dateTo: '2026-01-01' }, { sourceKind: 'url' }]) {
    await assert.rejects(search(root, options), message);
    assert.throws(() => listDocuments(root, options), message);
  }
  assert.deepEqual(ids(await search(root, { domain: 'goods' })), ['dec', 'src-url']);
  assert.deepEqual(ids(await search(root)), ALL);
  assert.ok(!indexStatus(root).filters.column.includes('tags'));

  const rebuilt = await buildIndex(root, HASH);
  assert.equal(rebuilt.embeddings_computed, 0);
  assert.deepEqual(ids(await search(root, { type: 'decision' })), ['dec']);
}));

test('F7 a filtered search leaves the next unfiltered one unchanged, cache on', () => fixture(async (root) => {
  await vault(root, MIXED);
  const before = process.env.KNOWLEDGE_CACHE;
  delete process.env.KNOWLEDGE_CACHE;
  try {
    const first = await search(root);
    assert.deepEqual(ids(await search(root, { type: 'decision' })), ['dec']);
    assert.equal(JSON.stringify(await search(root)), JSON.stringify(first));
  } finally {
    if (before !== undefined) process.env.KNOWLEDGE_CACHE = before;
  }
}));

test('F9 dedup folding, ontology expansion, spans and MMR stay inside the filter', () => fixture(async (root) => {
  const same = 'The seal listening device is charged overnight in the tide ledger shed.';
  write(join(root, '_ontology', 'ontology.yml'), 'classes:\n  - name: SealListener\n    label: Seal listening device\n    synonyms: [zorbix quapple]\n');
  write(join(root, '_knowledge', 'config.json'), JSON.stringify({ dedup: true, ontology: true }));
  // Each out-of-scope twin comes first, so it is the representative of its group.
  await vault(root, [
    { id: 'twin-out', body: same },
    { id: 'twin-in', tags: ['mine'], body: same },
    { id: 'other-in', tags: ['mine'], body: 'tide ledger high water log.' },
  ], {
    chunks: [
      { id: 'chunk-out', note_id: 'twin-out', text: same },
      { id: 'chunk-in', note_id: 'twin-in', text: same },
    ],
  });
  // vault() heads each note with its id; the twins need one body to be duplicates.
  for (const id of ['twin-out', 'twin-in']) write(join(root, 'notes', `${id}.md`), same);
  await buildIndex(root, HASH);
  const options = { limit: 8, mmr: 0.5, spanWeight: 0.5, spanChars: 100 };
  // Spans score the question's own words, so one of them is in the bodies.
  const query = 'zorbix quapple overnight';
  const open = await searchIndex(root, query, options);
  assert.ok(open.results.some((item) => item.aliases_of), 'the fixture folds duplicates');
  for (const group of ['note', 'none']) {
    const found = await searchIndex(root, query, { ...options, group, tags: ['mine'] });
    assert.ok(found.concept_matches.length && found.mmr, group);
    assert.equal(found.results[0].note_id, 'twin-in', group);
    assert.ok(found.results[0].span, group);
    assert.ok(!JSON.stringify(found.results).includes('-out'), group);
  }
  const none = await searchIndex(root, query, { ...options, tags: ['nobody'] });
  assert.deepEqual(none.results, []);
}));

test('F8 bad values throw, pgvector throws, and an empty scope is explained', () => fixture(async (root) => {
  await vault(root, MIXED);
  const bad = [
    [{ type: 'bogus' }, /type must be one of/],
    [{ type: 3 }, /type must be a string/],
    [{ dateFrom: '2026-02-30' }, /date_from.*real date/],
    [{ dateTo: '2026/01/01' }, /date_to.*real date/],
    [{ dateFrom: '2026-02-01', dateTo: '2026-01-01' }, /date_from.*later than date_to/],
    [{ tags: [1] }, /tags must be/],
    [{ tags: { a: 1 } }, /tags must be/],
    [{ sourceKind: ['url'] }, /source_kind.*string/],
  ];
  for (const [options, message] of bad) await assert.rejects(search(root, options), message);

  const nothing = await search(root, { tags: ['nobody'] });
  assert.deepEqual(nothing.results, []);
  assert.equal(nothing.filter.documents, 0);
  assert.equal(nothing.evidence.weak, true);

  write(join(root, '_knowledge', 'config.json'), JSON.stringify({ storage: { backend: 'pgvector' } }));
  assert.throws(() => searchIndex(root, QUERY, { tags: ['sea'] }), /backend pgvector is not wired/);
}));
