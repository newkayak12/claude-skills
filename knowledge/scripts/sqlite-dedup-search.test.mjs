import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { fixture, jsonl, noLibrary, rerankerStub, write } from './fixtures/engine-kit.mjs';
import { buildIndex, evalQuestions, handleMcpMessage, searchIndex } from './sqlite-knowledge.mjs';

delete process.env.KNOWLEDGE_DEDUP;

const HASH = { provider: 'hash', dimensions: 128 };

// Writes notes (`{ id: body }` or `{ id: { body, ...catalog fields } }`), chunks and config.
function vault(root, { notes, chunks = [], dedup = true, calibration }) {
  const catalog = Object.entries(notes).map(([id, value]) => {
    const { body, ...fields } = typeof value === 'string' ? { body: value } : value;
    const record = { id, path: `notes/${id}.md`, title: id, ...fields };
    write(join(root, record.path), body);
    return record;
  });
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(catalog));
  write(join(root, '_rag', 'chunks.jsonl'), chunks.length ? jsonl(chunks) : '');
  write(join(root, '_knowledge', 'config.json'), JSON.stringify({ dedup, ...(calibration ? { calibration } : {}) }));
}

const chunk = (id, noteId, text, fields = {}) => ({ id, note_id: noteId, text, ...fields });

// An Ollama `/api/embed` where "@30" in an input means a vector at 30 degrees, so
// against a "@0" query the smaller angle ranks higher. "DOWN" fails the request.
async function withStub(root, spec, run) {
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (part) => { body += part; });
    request.on('end', () => {
      const { input } = JSON.parse(body);
      const down = input.some((text) => text.includes('DOWN'));
      response.writeHead(down ? 500 : 200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        embeddings: input.map((text) => {
          const angle = (Number(/@(\d+)/.exec(text)?.[1] ?? 90) * Math.PI) / 180;
          return [Math.cos(angle), Math.sin(angle), 0, 0];
        }),
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const build = (next) => {
    vault(root, next);
    return buildIndex(root, { provider: 'ollama', model: 'stub', ollamaUrl: url });
  };
  const search = (query = '@0', options = {}) => searchIndex(root, query, {
    limit: 50, lexicalWeight: 0, ollamaUrl: url, ...options,
  });
  try {
    await build(spec);
    return await run({ build, search });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const label = (result) => (result.aliases_of
  ? `${result.id}[${result.aliases_of.map((alias) => alias.id).join(',')}]`
  : result.id);
const slots = (found) => found.results.map(label);

test('duplicates take one slot, a distinct note enters the freed one and aliases_of names the other', () => fixture(async (root) => {
  const spec = { notes: { alpha: 'same text @0', beta: 'same text @0', gamma: 'other @30' } };
  await withStub(root, { ...spec, dedup: false }, async ({ build, search }) => {
    assert.deepEqual(slots(await search('@0', { limit: 2 })), ['alpha', 'beta']);
    await build(spec);
    const found = await search('@0', { limit: 2 });
    assert.deepEqual(slots(found), ['alpha[beta]', 'gamma']);
    assert.deepEqual(found.results[0].aliases_of, [
      { id: 'beta', note_id: 'beta', title: 'beta', path: 'notes/beta.md', match: 'exact' },
    ]);
    assert.equal('aliases_of' in found.results[1], false);
  });
}));

test('a near duplicate is labelled near and an exact one exact', () => fixture(async (root) => {
  const spec = {
    notes: { alpha: 'one @0', beta: 'two @10', copy: 'one @0' },
    calibration: { 'ollama/stub': { dedup_cos: 0.9 } },
  };
  await withStub(root, spec, async ({ search }) => {
    const found = await search();
    assert.deepEqual(found.results[0].aliases_of.map((alias) => [alias.id, alias.match]), [
      ['beta', 'near'], ['copy', 'exact'],
    ]);
  });
}));

// Identical notes, each with one identical chunk; `noteFirst` sets which kind ranks higher.
const twins = (noteFirst) => ({
  notes: { alpha: `note body @${noteFirst ? 0 : 10}`, beta: `note body @${noteFirst ? 0 : 10}` },
  chunks: [
    chunk('a#1', 'alpha', `passage @${noteFirst ? 10 : 0}`),
    chunk('b#1', 'beta', `passage @${noteFirst ? 10 : 0}`),
  ],
});

for (const [order, noteFirst, byNote, byDocument] of [
  ['the note ranks first', true, ['alpha[beta]'], ['alpha[beta]', 'a#1[b#1]']],
  ['the chunk ranks first', false, ['a#1[b#1]'], ['a#1[b#1]', 'alpha[beta]']],
]) {
  test(`duplicate notes with duplicate chunks take one slot when ${order}`, () => fixture(async (root) => {
    await withStub(root, twins(noteFirst), async ({ search }) => {
      const found = await search();
      assert.deepEqual(slots(found), byNote);
      assert.deepEqual(found.results[0].aliases_of.map((alias) => alias.note_id), ['beta']);
      assert.deepEqual(slots(await search('@0', { group: 'none' })), byDocument);
    });
  }));
}

// Only the chunks are shared; the two note bodies differ.
const sharedPassage = (x, passage, y) => ({
  notes: { x: `x own text @${x}`, y: `y own text @${y}` },
  chunks: [chunk('x#1', 'x', `shared passage @${passage}`), chunk('y#1', 'y', `shared passage @${passage}`)],
});

test('a chunk dropped for its note folds nothing, so the other note keeps its chunk', () => fixture(async (root) => {
  await withStub(root, sharedPassage(0, 10, 40), async ({ search }) => {
    assert.deepEqual(slots(await search()), ['x', 'y#1[x#1]']);
  });
}));

test('a folded chunk leaves its note free to appear through its own text', () => fixture(async (root) => {
  await withStub(root, sharedPassage(40, 0, 20), async ({ search }) => {
    assert.deepEqual(slots(await search()), ['x#1[y#1]', 'y']);
    assert.deepEqual(slots(await search('@0', { group: 'none' })), ['x#1[y#1]', 'y', 'x']);
  });
}));

test('a kind filter covers a duplicate note only when one of its documents is in the emitted group', () => fixture(async (root) => {
  const notes = { alpha: 'note body @0', beta: 'note body @0' };
  const shared = [chunk('a#1', 'alpha', 'passage @5'), chunk('b#1', 'beta', 'passage @5'), chunk('b#2', 'beta', 'extra @9')];
  await withStub(root, { notes, chunks: shared }, async ({ build, search }) => {
    assert.deepEqual(slots(await search('@0', { kind: 'chunk' })), ['a#1[b#1]']);
    await build({ notes, chunks: [chunk('a#2', 'alpha', 'mine @1'), chunk('b#2', 'beta', 'theirs @2')] });
    assert.deepEqual(slots(await search('@0', { kind: 'chunk' })), ['a#2', 'b#2']);
  });
}));

const PATHS = {
  notes: { alpha: '재시도 정책 @0', beta: '재시도 정책 @0', gamma: '재시도 안내문 @30' },
};
const paired = (found, name) => {
  assert.equal(found.results.length, 2, name);
  const [first] = found.results.filter((result) => result.id !== 'gamma');
  assert.deepEqual([first.id, ...first.aliases_of.map((alias) => alias.id)].sort(), ['alpha', 'beta'], name);
  assert.equal(first.aliases_of[0].path, `notes/${first.aliases_of[0].id}.md`, name);
};

test('folds on the vector, lexical-only, hybrid, js, ungrouped and reranked paths', () => fixture(async (root) => {
  const reranker = await rerankerStub(({ documents }) => ({
    status: 200, body: { results: documents.map((_, index) => ({ index, relevance_score: index })) },
  }));
  try {
    await withStub(root, PATHS, async ({ search }) => {
      paired(await search('@0', { limit: 2 }), 'vector');
      const lexical = await search('재시도 DOWN', { limit: 2, lexicalWeight: null });
      assert.equal(lexical.query_embedding.applied, false);
      paired(lexical, 'lexical');
      paired(await search('재시도 @0', { limit: 2, lexicalWeight: null }), 'hybrid');
      paired(await search('@0', { limit: 2, vectorPath: 'js' }), 'js');
      paired(await search('@0', { limit: 2, group: 'none' }), 'none');
      const reranked = await search('@0', { limit: 2, rerankerUrl: reranker.url });
      assert.equal(reranked.reranked, true);
      assert.deepEqual(slots(reranked), ['gamma', 'alpha[beta]']);
      paired(reranked, 'reranked');
    });
  } finally {
    await reranker.close();
  }
}));

test('folds on the sqlite-vector path', { skip: noLibrary }, () => fixture(async (root) => {
  await withStub(root, PATHS, async ({ search }) => {
    const found = await search('@0', { limit: 2, vectorPath: 'vec0' });
    assert.equal(found.vector_path, 'sqlite-vector');
    paired(found, 'vec0');
  });
}));

test('folds in an MCP knowledge_search call', () => fixture(async (root) => {
  vault(root, { notes: { alpha: 'pelican tariff', beta: 'pelican tariff' } });
  await buildIndex(root, HASH);
  const response = await handleMcpMessage({
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'knowledge_search', arguments: { query: 'pelican', limit: 5 } },
  }, { root, db: null });
  assert.deepEqual(slots(response.result.structuredContent), ['alpha[beta]']);
}));

test('a path or domain filter over the folded note returns it without out-of-scope aliases', () => fixture(async (root) => {
  const spec = {
    notes: { alpha: 'same @0', beta: { body: 'same @0', path: 'archive/beta.md', domain: 'old' } },
  };
  await withStub(root, spec, async ({ search }) => {
    assert.deepEqual(slots(await search()), ['alpha[beta]']);
    assert.deepEqual(slots(await search('@0', { pathPrefix: 'archive/' })), ['beta']);
    assert.deepEqual(slots(await search('@0', { domain: 'old' })), ['beta']);
  });
}));

const DUPLICATES = {
  notes: {
    alpha: 'harbor tariff @10',
    beta: { body: 'harbor tariff @10', path: 'archive/beta.md' },
    x: 'x own walrus @20',
    y: 'y own ledger @60',
    gamma: 'gamma pelican @50',
    delta: 'delta pelican @55',
    contrast: { body: 'harbor versus pelican @0', type: 'relation', participants: ['beta', 'gamma'] },
  },
  chunks: [
    chunk('a#1', 'alpha', 'berth fee @30'),
    chunk('b#1', 'beta', 'berth fee @30'),
    chunk('a#2', 'alpha', 'crane fee @70'),
    chunk('x#1', 'x', 'shared clause @5'),
    chunk('y#1', 'y', 'shared clause @5'),
    chunk('g#1', 'gamma', 'x own walrus @40'),
  ],
};
const QUERIES = ['@0', 'harbor @10', 'pelican @50', 'berth @30', 'shared clause @5', 'ledger @60'];
const shownNotes = (found) => new Set(found.results.flatMap((result) => [
  result.note_id, ...(result.aliases_of ?? []).map((alias) => alias.note_id),
]));

test('every note returned with dedup off is returned or named with dedup on', () => fixture(async (root) => {
  await withStub(root, { ...DUPLICATES, dedup: false }, async ({ build, search }) => {
    const runs = QUERIES.flatMap((query) => ['note', 'none'].flatMap((group) => [null, 0].map((lexicalWeight) => (
      [query, { group, lexicalWeight }]))));
    const off = [];
    for (const [query, options] of runs) off.push(shownNotes(await search(query, options)));
    await build(DUPLICATES);
    for (const [index, [query, options]] of runs.entries()) {
      const on = shownNotes(await search(query, options));
      assert.deepEqual([...off[index]].filter((noteId) => !on.has(noteId)), [], `${query} ${options.group}`);
    }
  });
}));

test('a search filtered to the path of any note or chunk still reaches it', () => fixture(async (root) => {
  await withStub(root, DUPLICATES, async ({ search }) => {
    const pathOf = (noteId) => DUPLICATES.notes[noteId].path ?? `notes/${noteId}.md`;
    const documents = [
      ...Object.keys(DUPLICATES.notes).map((id) => [id, id]),
      ...DUPLICATES.chunks.map((item) => [item.id, item.note_id]),
    ];
    for (const [id, noteId] of documents) {
      const pathPrefix = pathOf(noteId);
      assert.ok(shownNotes(await search('@0', { pathPrefix })).has(noteId), `${id} by note`);
      const ungrouped = await search('@0', { pathPrefix, group: 'none' });
      const reached = ungrouped.results.flatMap((result) => [
        result.id, ...(result.aliases_of ?? []).map((alias) => alias.id),
      ]);
      assert.ok(reached.includes(id), `${id} by document: ${reached.join(' ')}`);
    }
  });
}));

const FILLERS = Object.fromEntries([1, 2, 3, 4, 5, 6].map((index) => [`filler${index}`, `filler ${index} @${index + 1}`]));
const relation = (participants, body = 'contrastword @0') => ({ body, type: 'relation', participants });

test('a folded participant counts as present when the result standing for it is in the window', () => fixture(async (root) => {
  const spec = {
    notes: {
      contrast: relation(['beta', 'gamma']), alpha: 'twin @1', beta: 'twin @1', ...FILLERS, gamma: 'side @80',
    },
  };
  await withStub(root, spec, async ({ search }) => {
    const found = await search('@0', { limit: 5 });
    assert.deepEqual(slots(found), ['contrast', 'alpha[beta]', 'filler1', 'filler2', 'gamma']);
    assert.deepEqual(found.relation_participant_promoted_ids, ['gamma']);
  });
}));

test('the result standing for a folded participant is promoted when out of the window', () => fixture(async (root) => {
  const spec = {
    notes: {
      contrast: relation(['beta', 'gamma']), alpha: 'twin @60', beta: 'twin @60', ...FILLERS, gamma: 'side @80',
    },
  };
  await withStub(root, spec, async ({ search }) => {
    const found = await search('@0', { limit: 5 });
    assert.deepEqual(slots(found), ['contrast', 'filler1', 'filler2', 'alpha[beta]', 'gamma']);
    assert.deepEqual(found.relation_participant_promoted_ids, ['alpha', 'gamma']);
  });
}));

test('two unranked participants that are duplicates take one promoted slot', () => fixture(async (root) => {
  const notes = { contrast: relation(['alpha', 'beta']), alpha: 'twin', beta: 'twin' };
  await withStub(root, { notes }, async ({ build, search }) => {
    for (const group of ['note', 'none']) {
      const found = await search('contrastword DOWN', { limit: 5, lexicalWeight: null, group });
      assert.deepEqual(slots(found), ['contrast', 'alpha[beta]'], group);
    }
    await build({ notes: { ...notes, contrast: relation(['beta', 'gamma']), gamma: 'side' } });
    const one = await search('contrastword DOWN', { limit: 5, lexicalWeight: null });
    assert.deepEqual(slots(one), ['contrast', 'beta[alpha]', 'gamma']);
  });
}));

test('a participant shown through its own chunk is not promoted again when its note has a duplicate', () => fixture(async (root) => {
  const spec = (participants, twin) => ({
    notes: {
      contrast: relation(participants), alpha: 'twin @60', ...(twin ? { beta: 'twin @60' } : {}), ...FILLERS,
      gamma: 'side @80',
    },
    chunks: [chunk('a#1', 'alpha', 'passage @1')],
  });
  await withStub(root, spec(['alpha', 'gamma'], false), async ({ build, search }) => {
    assert.deepEqual(slots(await search('@0', { limit: 5 })), ['contrast', 'a#1', 'filler1', 'alpha', 'gamma']);
    for (const participant of ['alpha', 'beta']) {
      await build(spec([participant, 'gamma'], true));
      assert.deepEqual(slots(await search('@0', { limit: 5 })),
        ['contrast', 'a#1[beta]', 'filler1', 'filler2', 'gamma'], participant);
    }
  });
}));

test('after a re-index a surviving alias is a normal result and an edited copy is ungrouped', () => fixture(async (root) => {
  const notes = { alpha: 'same @0', beta: 'same @0', gamma: 'same @0' };
  await withStub(root, { notes }, async ({ build, search }) => {
    assert.deepEqual(slots(await search()), ['alpha[beta,gamma]']);
    rmSync(join(root, 'notes', 'alpha.md'));
    await build({ notes: { beta: 'same @0', gamma: 'same @0' } });
    assert.deepEqual(slots(await search()), ['beta[gamma]']);
    await build({ notes: { beta: 'same @0', gamma: 'edited @10' } });
    const found = await search();
    assert.deepEqual(slots(found), ['beta', 'gamma']);
    assert.equal(found.results.some((result) => 'aliases_of' in result), false);
  });
}));

test('a vault without duplicates searches the same with dedup on and off', () => fixture(async (root) => {
  const spec = {
    notes: { contrast: relation(['alpha', 'gamma']), alpha: 'harbor @60', ...FILLERS, gamma: 'side @80' },
    chunks: [chunk('a#1', 'alpha', 'passage @1')],
  };
  await withStub(root, { ...spec, dedup: false }, async ({ build, search }) => {
    const runs = async () => {
      const found = [];
      for (const [query, options] of [
        ['@0', { limit: 5 }], ['@0', { limit: 3, group: 'none' }],
        ['harbor contrastword @0', { limit: 5, lexicalWeight: null }],
      ]) found.push(await search(query, options));
      return found;
    };
    const off = await runs();
    await build(spec);
    assert.deepEqual(await runs(), off);
  });
}));

test('eval scores an alias-only note as a miss, reports its alias_rank and the folded-duplicate gap', () => fixture(async (root) => {
  const notes = { alpha: 'pelican harbor tariff', beta: 'pelican harbor tariff', gamma: 'walrus ledger' };
  vault(root, { notes });
  const questions = join(root, '_knowledge', 'questions.jsonl');
  const aliased = { id: 'aliased', question: 'pelican harbor tariff', required_note_ids: ['beta'] };
  write(questions, jsonl([aliased]));
  await buildIndex(root, HASH);

  const scored = await evalQuestions(root, { k: 1 });
  assert.deepEqual(scored.questions[0].required_notes, [{ note_id: 'beta', rank: null, alias_rank: 1 }]);
  assert.deepEqual(
    [scored.hits, scored.recall_at_k, scored.mrr, scored.questions[0].first_rank, scored.questions[0].hit],
    [0, 0, 0, null, false],
  );
  assert.equal(scored.repair_targets[0].gap, 'folded-duplicate');

  write(questions, jsonl([aliased, { id: 'elsewhere', question: 'walrus ledger', required_note_ids: ['beta'] }]));
  await buildIndex(root, HASH);
  const mixed = await evalQuestions(root, { k: 1 });
  assert.deepEqual(mixed.questions[1].required_notes, [{ note_id: 'beta', rank: null }]);
  assert.deepEqual(mixed.repair_targets[0].blocked_questions, ['aliased', 'elsewhere']);
  assert.equal(mixed.repair_targets[0].gap, 'no-lookup-vocabulary');

  vault(root, { notes, dedup: false });
  await buildIndex(root, HASH);
  const off = await evalQuestions(root, { k: 1 });
  assert.deepEqual(off.questions[0].required_notes, [{ note_id: 'beta', rank: null }]);
  assert.equal(off.repair_targets[0].gap, 'no-lookup-vocabulary');
}));
