import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import test from 'node:test';
import { resolveSettings } from './knowledge-config.mjs';
import { fixture, jsonl, rerankerStub, write } from './fixtures/engine-kit.mjs';
import { buildIndex, callMcpTool, parseArgs, searchIndex } from './sqlite-knowledge.mjs';
import { chunkSpans, spanScorer } from './sqlite-span.mjs';

const pieces = (text, spans) => spans.map(({ start, end }) => text.slice(start, end));

test('chunks cover the body with no gap or overlap', () => {
  const bodies = [
    '재고를 확인한다. 출고는 다음 날 처리한다.\n\n'.repeat(40).trim(),
    '📦 택배 🚚 상태. '.repeat(60).trim(),
    'x'.repeat(1000),
    `a${'📦'.repeat(300)}`,
    'short',
  ];
  for (const body of bodies) {
    const text = `vocabulary\n\n${body}`;
    const spans = chunkSpans(text, body, 101);
    assert.equal(spans[0].start, text.length - body.length);
    assert.equal(spans.at(-1).end, text.length);
    spans.slice(1).forEach((span, index) => assert.equal(span.start, spans[index].end));
    assert.equal(pieces(text, spans).join(''), body);
    for (const piece of pieces(text, spans)) {
      assert.ok(piece.length <= 101);
      assert.ok(piece.isWellFormed(), 'no surrogate pair split');
    }
  }
  assert.deepEqual(chunkSpans('vocabulary', '', 300), []);
});

test('a chunk ends at a paragraph before a sentence before a space', () => {
  const body = `${'a'.repeat(60)}\n\n${'b'.repeat(10)}. ${'c d '.repeat(40)}`.trim();
  assert.equal(pieces(body, chunkSpans(body, body, 100))[0], `${'a'.repeat(60)}\n\n`);
});

// Five chunks of one line each.
const lines = ['alpha one', 'beta two', 'gamma three', 'beta gamma', 'delta four'];
const document = (parts) => {
  let at = 0;
  return { text: parts.join(''), spans: parts.map((part) => ({ start: at, end: (at += part.length) })) };
};
const terms = (words, neighbors = 0) => ({ words, trigrams: words, neighbors });

test('the chunk with the hits wins, the earliest on a tie, and neighbours clamp', () => {
  const doc = document(lines.map((line) => `${line}\n`));
  const pick = (words, neighbors) => spanScorer([doc], terms(words, neighbors))(doc);
  assert.equal(pick(['beta', 'gamma']).text, 'beta gamma\n');
  assert.equal(pick(['beta']).text, 'beta two\n');
  assert.equal(pick(['alpha'], 2).text, 'alpha one\nbeta two\ngamma three\n');
  assert.equal(pick(['delta'], 2).text, 'gamma three\nbeta gamma\ndelta four\n');
  assert.equal(pick(['alpha'], 10).text, doc.text);
  assert.equal(pick(['absent']), null);
  const found = pick(['beta', 'gamma']);
  assert.ok(found.score > 0 && found.score <= 1);
});

test('a word cut across two chunks still counts for the window that holds both', () => {
  const doc = document(['alpha be', 'ta gamma']);
  const other = document(['beta\n']);
  const found = spanScorer([doc, other], terms(['alpha', 'beta'], 1))(doc);
  assert.equal(found.score, 1);
});

test('span settings: unset is off, option beats env beats default, bad values are rejected by name', () => {
  const span = (options, env) => resolveSettings(options, env).span;
  assert.equal(span({}, {}), null);
  assert.deepEqual(span({ spanWeight: 0 }, {}), { chars: 300, neighbors: 1, weight: 0, candidates: 20 });
  const env = { KNOWLEDGE_SPAN_CHARS: '200', KNOWLEDGE_SPAN_NEIGHBORS: '2', KNOWLEDGE_SPAN_WEIGHT: '0.4', KNOWLEDGE_SPAN_CANDIDATES: '' };
  assert.deepEqual(span({}, env), { chars: 200, neighbors: 2, weight: 0.4, candidates: 20 });
  assert.deepEqual(span({ spanChars: 500, spanNeighbors: 0, spanWeight: 0, spanCandidates: 5 }, env),
    { chars: 500, neighbors: 0, weight: 0, candidates: 5 });
  assert.equal(span({ spanChars: 0 }, env), null);
  for (const [option, value] of [
    ['spanChars', 99], ['spanChars', 4001], ['spanChars', 300.5], ['spanNeighbors', -1], ['spanNeighbors', 11],
    ['spanWeight', 2], ['spanWeight', NaN], ['spanCandidates', 0], ['spanCandidates', 201],
  ]) {
    assert.throws(() => span({ [option]: value }, {}), new RegExp(option));
  }
  assert.throws(() => span({}, { KNOWLEDGE_SPAN_WEIGHT: 'high' }), /KNOWLEDGE_SPAN_WEIGHT/);
  assert.throws(() => span({}, { KNOWLEDGE_SPAN_WEIGHT: ' ' }), /KNOWLEDGE_SPAN_WEIGHT/);
  const args = parseArgs(['search', 'x', '--span-chars', '150', '--span-neighbors', '0', '--span-weight', '0', '--span-candidates', '3']);
  assert.deepEqual(span(args, env), { chars: 150, neighbors: 0, weight: 0, candidates: 3 });
});

// `long` holds the whole answer deep inside; `top` and `other` each hold less of it.
const filler = (word) => `${word} 일반 설명 문장이다.\n\n`.repeat(30);
function seed(root) {
  const notes = {
    top: '# zebra\n\nzebra zebra 운영.\n',
    long: `${filler('머리말')}zebra quokka 재고가 맞지 않으면 다시 센다.\n\n${filler('꼬리말')}`,
    other: '# 기타\n\nquokka 메모.\n',
  };
  for (const [id, body] of Object.entries(notes)) write(join(root, 'notes', `${id}.md`), body);
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(Object.keys(notes).map((id) => (
    { id, path: `notes/${id}.md`, title: id === 'top' ? 'zebra quokka' : id }))));
  write(join(root, '_rag', 'chunks.jsonl'), jsonl([{ id: 'top-chunk', note_id: 'top', text: 'zebra 점검 절차.' }]));
  write(join(root, '_graph', 'nodes.jsonl'), jsonl([{ id: 'zebra-node', canonical_name: 'zebra' }]));
}

const QUERY = 'zebra quokka 재고를';
const order = (found) => found.results.map((item) => [item.id, item.score]);
const scoreOf = (found, id) => found.results.find((item) => item.id === id).score;

test('a hit deep in a long note is chosen, returned and lifts the note', () => fixture(async (root) => {
  seed(root);
  await buildIndex(root, { provider: 'hash' });
  const off = await searchIndex(root, QUERY, { spanWeight: 0 });
  const on = await searchIndex(root, QUERY, { spanWeight: 1 });
  assert.deepEqual(on.span_options, { chars: 300, neighbors: 1, weight: 1, candidates: 20 });

  const long = on.results.find((item) => item.id === 'long');
  // The particle of 재고를 is stripped, and both scripts count.
  assert.match(long.span.text, /zebra quokka 재고가/);
  assert.ok(long.span.score > 0.5 && long.span.score <= 1);
  assert.ok(Math.abs(long.score - (scoreOf(off, 'long') + long.span.score / 61)) < 1e-7);
  assert.ok(on.results.findIndex((item) => item.id === 'long') < off.results.findIndex((item) => item.id === 'long'));

  const page = await callMcpTool(root, null, 'knowledge_get', { id: 'long', offset: long.span.start, max_chars: long.span.end - long.span.start });
  assert.equal(page.results[0].text, long.span.text);
  assert.deepEqual(off.results.find((item) => item.id === 'long').span.text, long.span.text);
}));

test('the span boost leaves evidence as it was', () => fixture(async (root) => {
  seed(root);
  await buildIndex(root, { provider: 'hash' });
  const off = await searchIndex(root, QUERY, { spanWeight: 0 });
  const on = await searchIndex(root, QUERY, { spanWeight: 1 });
  assert.notDeepEqual(order(on), order(off));
  assert.deepEqual(on.evidence, off.evidence);
}));

test('weight 0 leaves order and scores alone; a query without a hit gets no boost', () => fixture(async (root) => {
  seed(root);
  await buildIndex(root, { provider: 'hash' });
  const plain = await searchIndex(root, QUERY);
  const zero = await searchIndex(root, QUERY, { spanWeight: 0, spanCandidates: 1, spanNeighbors: 0 });
  assert.deepEqual(order(zero), order(plain));

  const missOff = await searchIndex(root, 'nothingmatches');
  const missOn = await searchIndex(root, 'nothingmatches', { spanWeight: 1 });
  assert.deepEqual(order(missOn), order(missOff));
  assert.ok(missOn.results.every((item) => item.span === null));
  await assert.rejects(searchIndex(root, '  ', { spanWeight: 1 }), /query is required/);
}));

test('only the rows of the candidate notes are read for ranking and boosted', () => fixture(async (root) => {
  seed(root);
  await buildIndex(root, { provider: 'hash' });
  const off = await searchIndex(root, QUERY, { group: 'none' });
  const all = StatementSync.prototype.all;
  const read = [];
  StatementSync.prototype.all = function spy(...params) {
    if (this.sourceSQL.startsWith('SELECT rowid, kind, text, body FROM documents')) read.push(params);
    return all.apply(this, params);
  };
  let on;
  try {
    on = await searchIndex(root, QUERY, { group: 'none', spanWeight: 1, spanCandidates: 1 });
  } finally {
    StatementSync.prototype.all = all;
  }
  const first = off.results.find((item) => item.kind !== 'node').note_id;
  const rows = off.results.filter((item) => item.note_id === first);
  assert.equal(read.length, 1);
  assert.equal(read[0].length, rows.length);
  for (const item of off.results.filter((result) => result.note_id !== first)) {
    assert.equal(on.results.find((result) => result.id === item.id && result.kind === item.kind).score, item.score);
  }
  assert.ok(rows.some((item) => on.results.find((result) => result.id === item.id && result.kind === item.kind).score > item.score));
}));

test('kind, group none and a reranker carry spans too', () => fixture(async (root) => {
  seed(root);
  await buildIndex(root, { provider: 'hash' });
  for (const spanWeight of [0, 1]) {
    const chunks = await searchIndex(root, QUERY, { kind: 'chunk', spanWeight });
    assert.deepEqual(chunks.results.map((item) => item.span.text), ['zebra 점검 절차.']);
    const flat = await searchIndex(root, QUERY, { group: 'none', spanWeight });
    assert.equal(flat.results.find((item) => item.kind === 'node').span, null);
    assert.ok(flat.results.find((item) => item.kind === 'chunk').span);

    const server = await rerankerStub((body) => ({
      status: 200,
      body: { results: body.documents.map((_, index) => ({ index, relevance_score: -index })) },
    }));
    try {
      const plain = await searchIndex(root, QUERY, { spanWeight });
      const reranked = await searchIndex(root, QUERY, { spanWeight, rerankerUrl: server.url });
      assert.equal(reranked.reranked, true);
      assert.deepEqual(order(reranked), order(plain));
      assert.deepEqual(reranked.results.map((item) => item.span), plain.results.map((item) => item.span));
    } finally {
      await server.close();
    }
  }
}));

test('a participant promoted from below the rerank shortlist carries its span', () => fixture(async (root) => {
  const notes = [{ id: 'contrast', title: '재고 보고서 대조', type: 'relation', relation_type: 'contrast', participants: ['ledger', 'change'] }];
  write(join(root, 'notes', 'contrast.md'), '# 재고 보고서 대조\n\n재고 보고서 대조 기준.\n');
  for (const id of ['ledger', 'change']) {
    write(join(root, 'notes', `${id}.md`), `# ${id}\n\n${'창고별 집계를 반환한다. '.repeat(20)}재고.\n`);
    notes.push({ id, title: id });
  }
  for (let index = 0; index < 8; index += 1) {
    write(join(root, 'notes', `filler-${index}.md`), `# 보고서 ${index}\n\n재고 보고서 대조 화면.\n`);
    notes.push({ id: `filler-${index}`, title: `재고 보고서 ${index}` });
  }
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(notes.map((note) => ({ ...note, path: `notes/${note.id}.md` }))));
  await buildIndex(root, { provider: 'hash' });
  const server = await rerankerStub((body) => ({
    status: 200,
    body: { results: body.documents.map((_, index) => ({ index, relevance_score: -index })) },
  }));
  try {
    const plain = await searchIndex(root, '재고 보고서 대조', { limit: 5, spanWeight: 0 });
    const reranked = await searchIndex(root, '재고 보고서 대조', { limit: 5, spanWeight: 0, rerankDepth: 1, rerankerUrl: server.url });
    assert.equal(reranked.relation_participant_promotions, 2);
    assert.deepEqual(order(reranked), order(plain));
    assert.deepEqual(reranked.results.map((item) => item.span), plain.results.map((item) => item.span));
    assert.ok(reranked.results.filter((item) => item.relation_promotion === 'relation-matched').every((item) => item.span));
  } finally {
    await server.close();
  }
}));

test('rows that move up into the reranked window as participants leave it carry their spans', () => fixture(async (root) => {
  const ids = Array.from({ length: 30 }, (_, index) => `n${String(index).padStart(3, '0')}`);
  const notes = [{ id: 'contrast', title: '재고 보고서 대조', type: 'relation', relation_type: 'contrast', participants: ids.slice(2, 10) }];
  write(join(root, 'notes', 'contrast.md'), `# 재고 보고서 대조\n\n${'재고 보고서 대조. '.repeat(6)}\n`);
  ids.forEach((id, index) => {
    write(join(root, 'notes', `${id}.md`), `# ${id}\n\n재고 보고서 ${index < 3 ? '대조 ' : ''}${'화면 설명 '.repeat(index + 1)}\n`);
    notes.push({ id, title: id });
  });
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(notes.map((note) => ({ ...note, path: `notes/${note.id}.md` }))));
  await buildIndex(root, { provider: 'hash' });
  const server = await rerankerStub((body) => ({
    status: 200,
    body: { results: body.documents.map((_, index) => ({ index, relevance_score: -index })) },
  }));
  try {
    const plain = await searchIndex(root, '재고 보고서 대조', { limit: 10, spanWeight: 0 });
    const reranked = await searchIndex(root, '재고 보고서 대조', { limit: 10, spanWeight: 0, rerankDepth: 10, rerankerUrl: server.url });
    assert.deepEqual(order(reranked), order(plain));
    assert.ok(plain.results.every((item) => item.span));
    assert.deepEqual(reranked.results.map((item) => item.span), plain.results.map((item) => item.span));
  } finally {
    await server.close();
  }
}));

test('with no span setting no chunk is read and no span field appears', () => fixture(async (root) => {
  seed(root);
  const { database } = await buildIndex(root, { provider: 'hash' });
  const db = new DatabaseSync(database, { readOnly: true });
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%span%'").all(), []);
  assert.deepEqual(db.prepare("SELECT key FROM metadata WHERE key LIKE '%span%'").all(), []);
  db.close();
  const all = StatementSync.prototype.all;
  const read = [];
  StatementSync.prototype.all = function spy(...params) {
    if (this.sourceSQL.includes('body FROM documents')) read.push(params);
    return all.apply(this, params);
  };
  let found;
  try {
    found = await searchIndex(root, QUERY);
  } finally {
    StatementSync.prototype.all = all;
  }
  assert.deepEqual(read, []);
  for (const key of ['span_options', 'trigram_share', 'calibration']) assert.ok(!(key in found), key);
  assert.ok(found.results.every((item) => !('span' in item)));
}));
