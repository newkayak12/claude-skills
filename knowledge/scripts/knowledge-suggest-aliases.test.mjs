// suggest-aliases: alias leads from missed dev questions. Synthetic vaults only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { suggestAliases } from './knowledge-suggest-aliases.mjs';
import { splitBucket } from './sqlite-eval.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), 'sqlite-knowledge.mjs');
const OUTPUT = '_knowledge/alias-suggestions.jsonl';
const ids = Array.from({ length: 200 }, (_, index) => `q-${index}`);
const DEV = ids.filter((id) => splitBucket(id) >= 0.35);
const HOLDOUT = ids.filter((id) => splitBucket(id) < 0.35);

const jsonl = (records) => records.map((record) => `${JSON.stringify(record)}\n`).join('');

// notes: [{ id, body, ...catalog fields }]; questions: [{ id, question, required, result }]
// where `result` overrides the default unanswerable row, and null writes none.
function vault(t, { notes, questions, chunks = [], results }) {
  const root = mkdtempSync(join(tmpdir(), 'suggest-aliases-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, content) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  for (const { id, body = '' } of notes) write(`notes/${id}.md`, body);
  write('_knowledge/catalog.jsonl', jsonl(notes.map(({ body, ...record }) => (
    { path: `notes/${record.id}.md`, title: record.id, ...record }))));
  write('_rag/chunks.jsonl', jsonl(chunks));
  write('_knowledge/questions.jsonl', jsonl(questions.map(({ id, question, required = ['n1'] }) => (
    { id, question, required_note_ids: required }))));
  write('_knowledge/question-results.jsonl', jsonl(results ?? questions
    .filter((item) => item.result !== null)
    .map(({ id, result }) => ({ question_id: id, coverage: 'unanswerable', answer_note_ids: [], ...result }))));
  return root;
}

const read = (root, path) => readFileSync(join(root, path), 'utf8');
const rows = (root) => read(root, OUTPUT).split('\n').filter(Boolean).map((line) => JSON.parse(line));
const terms = (root) => rows(root).flatMap((row) => row.candidates.map((item) => item.term)).sort();

// One note n1, one missed dev question.
function suggest(t, question, note = {}, extra = {}) {
  const root = vault(t, {
    notes: [{ id: 'n1', ...note }, ...(extra.others ?? [])],
    questions: [{ id: DEV[0], question }],
    chunks: extra.chunks,
  });
  suggestAliases(root);
  return terms(root);
}

test('writes one line per note with the question terms the note lacks', (t) => {
  const root = vault(t, { notes: [{ id: 'n1', body: 'billing' }], questions: [{ id: DEV[0], question: 'billing refund' }] });
  const summary = suggestAliases(root);
  assert.deepEqual(rows(root), [{ note_path: 'notes/n1.md', candidates: [{ term: 'refund', question_ids: [DEV[0]] }] }]);
  assert.equal(summary.suggested_notes, 1);
  assert.equal(summary.suggested_terms, 1);
  assert.match(summary.reminder, /verify/i);
  assert.match(summary.reminder, /source_refs/);
});

test('treats partial, unanswerable and found:false as missed, complete and found:true as not', (t) => {
  const cases = [
    ['alpha', { coverage: 'complete' }],
    ['bravo', { coverage: 'partial' }],
    ['charlie', { coverage: 'unanswerable' }],
    ['delta', { coverage: 'complete', found: false }],
    ['echo', { coverage: 'partial', found: true }],
    ['foxtrot', null],
  ];
  const root = vault(t, {
    notes: [{ id: 'n1' }],
    questions: cases.map(([question, result], index) => ({ id: DEV[index], question, result })),
  });
  suggestAliases(root);
  assert.deepEqual(terms(root), ['bravo', 'charlie', 'delta']);
});

test('skips already-cited notes and counts notes missing from the catalog', (t) => {
  const root = vault(t, {
    notes: [{ id: 'n1' }, { id: 'n2' }],
    questions: [{ id: DEV[0], question: 'refund', required: ['n1', 'n2', 'ghost'], result: { coverage: 'partial', answer_note_ids: ['n1'] } }],
  });
  const summary = suggestAliases(root);
  assert.deepEqual(rows(root).map((row) => row.note_path), ['notes/n2.md']);
  assert.equal(summary.skipped_uncatalogued_notes, 1);
});

test('the last result row for a question wins', (t) => {
  const root = vault(t, {
    notes: [{ id: 'n1' }],
    questions: [{ id: DEV[0], question: 'alpha' }, { id: DEV[1], question: 'bravo' }],
    results: [
      { question_id: DEV[0], coverage: 'partial' },
      { question_id: DEV[1], coverage: 'complete' },
      { question_id: DEV[0], coverage: 'complete' },
      { question_id: DEV[1], coverage: 'partial' },
    ],
  });
  suggestAliases(root);
  assert.deepEqual(terms(root), ['bravo']);
});

test('a holdout question contributes no term, id or stem attestation', (t) => {
  const root = vault(t, {
    notes: [{ id: 'n1' }],
    questions: [{ id: DEV[0], question: '정산주기를' }, { id: HOLDOUT[0], question: 'secretword 정산주기' }],
  });
  const summary = suggestAliases(root);
  assert.deepEqual(terms(root), ['정산주기를']);
  assert.ok(!read(root, OUTPUT).includes(HOLDOUT[0]));
  assert.equal(summary.skipped_holdout_questions, 1);
});

test('the holdout ratio decides which questions are held out', (t) => {
  const id = ids.find((item) => splitBucket(item) >= 0.1 && splitBucket(item) < 0.35);
  const root = vault(t, { notes: [{ id: 'n1' }], questions: [{ id, question: 'refund' }] });
  suggestAliases(root);
  assert.deepEqual(terms(root), []);
  suggestAliases(root, { holdout: 0.1 });
  assert.deepEqual(terms(root), ['refund']);
});

test('drops function words, numbers, single characters and bare particles', (t) => {
  assert.deepEqual(suggest(t, "what's how does the 2024 3.5 x 팀 어떻게 무엇을 언제 왜 인가요 Redis에서 Kafka에는", { body: 'redis kafka' }), []);
});

test('drops whole Korean tokens ending in a verb or question ending', (t) => {
  assert.deepEqual(suggest(t, '처리하나요 호출하면 처리하는지는 설정해야 저장됩니다'), []);
});

test('drops casual Korean question endings and function words', (t) => {
  assert.deepEqual(suggest(t, '이게 뭐야 그거 이야 있어 없어 돼 는데 근데 정산이야 바꾸는데 가능해요 안돼요 되는거야 맞죠 알려줘 해줘'), []);
});

test('strips stacked particles when the stem stands alone elsewhere', (t) => {
  assert.deepEqual(suggest(t, '정산주기에서는 화면에는', {}, { others: [{ id: 'n2', body: '정산주기 화면' }] }), ['정산주기', '화면']);
});

test('keeps the word when its stem is only part of another token', (t) => {
  assert.deepEqual(suggest(t, '재시도 정산주기를', {}, { others: [{ id: 'n2', body: '재시도 정산주기표' }] }), ['재시도', '정산주기를']);
});

test('a stem attested by another non-holdout question replaces the word', (t) => {
  const root = vault(t, {
    notes: [{ id: 'n1' }],
    questions: [{ id: DEV[0], question: '정산주기를' }, { id: DEV[1], question: '정산주기', result: null }],
  });
  suggestAliases(root);
  assert.deepEqual(terms(root), ['정산주기']);
});

test('excludes a term found in any field of the note or its chunks', (t) => {
  const note = {
    title: 'titleword', body: 'bodyword', summary: 'summaryword', tags: ['tagword'], aliases: ['aliasword'],
    user_terms: ['userword'], source_symbols: ['symbolword'], entities: ['entityword'],
  };
  const chunks = [{ id: 'c1', note_id: 'n1', text: 'chunkword', aliases: ['chunkalias'] }];
  const question = 'titleword bodyword summaryword tagword aliasword userword symbolword entityword chunkword chunkalias';
  assert.deepEqual(suggest(t, question, note, { chunks }), []);
});

test('matches case, width, composition and simple plurals', (t) => {
  const body = `Redis pools query classes connection_string ${'환불'.normalize('NFD')}`;
  assert.deepEqual(suggest(t, 'REDIS ｒｅｄｉｓ pool queries class connection 환불', { body }), []);
});

test('a Latin word is matched whole, a Korean word as a substring', (t) => {
  assert.deepEqual(suggest(t, 'data 화면에는', { body: 'database 화면' }), ['data']);
});

test('a one-syllable noun the note has blocks the noun with particles', (t) => {
  const question = '값을 키를 락이 큐에서 값은 키가 값에는 키로는';
  assert.deepEqual(suggest(t, question, { body: '값 키 락 큐' }), []);
  assert.deepEqual(suggest(t, '값을 키가', { body: '값은 키를' }), []);
});

test('a one-syllable stem is not matched inside a longer word', (t) => {
  assert.deepEqual(suggest(t, '값을', { body: '값어치' }), ['값을']);
});

test('strips the extra particles and plurals, alone or stacked', (t) => {
  const question = '화면처럼 화면마다 화면보다 화면한테 화면이나 화면이랑 화면이란 화면밖에 화면조차 화면이라도 '
    + '화면에게서 화면께서 화면대로 화면이라는 서버들을 서버들이 API들을 API조차 API이라도';
  assert.deepEqual(suggest(t, question, { body: '화면 서버 api' }), []);
});

test('a bare noun spelled like an ending is kept', (t) => {
  assert.deepEqual(suggest(t, '인가 인가를'), ['인가']);
});

test('drops further generic question words and endings', (t) => {
  assert.deepEqual(suggest(t, '어디서 왜냐면 만들어야'), []);
});

test('ignores a null results row and a catalogued note without a path', (t) => {
  const root = vault(t, {
    notes: [{ id: 'n1' }, { id: 'n2', path: '' }],
    questions: [{ id: DEV[0], question: 'refund', required: ['n1', 'n2'] }],
    results: [null, { question_id: DEV[0], coverage: 'partial' }],
  });
  const summary = suggestAliases(root);
  assert.deepEqual(rows(root).map((row) => row.note_path), ['notes/n1.md']);
  assert.equal(summary.skipped_uncatalogued_notes, 1);
});

test('merges questions on one note and is byte-identical on a second run', (t) => {
  const root = vault(t, {
    notes: [{ id: 'n2' }, { id: 'n1' }],
    questions: [
      { id: DEV[1], question: 'refund zebra', required: ['n2', 'n1'] },
      { id: DEV[0], question: 'refund' },
    ],
  });
  suggestAliases(root);
  const first = read(root, OUTPUT);
  assert.deepEqual(rows(root), [
    { note_path: 'notes/n1.md', candidates: [
      { term: 'refund', question_ids: [DEV[0], DEV[1]].sort() },
      { term: 'zebra', question_ids: [DEV[1]] },
    ] },
    { note_path: 'notes/n2.md', candidates: [
      { term: 'refund', question_ids: [DEV[1]] },
      { term: 'zebra', question_ids: [DEV[1]] },
    ] },
  ]);
  suggestAliases(root);
  assert.equal(read(root, OUTPUT), first);
});

const cli = (root) => spawnSync(process.execPath, [CLI, 'suggest-aliases', '--root', root], { encoding: 'utf8' });

test('CLI prints a JSON summary, leaves the catalog alone and builds no index', (t) => {
  const root = vault(t, { notes: [{ id: 'n1' }], questions: [{ id: DEV[0], question: 'refund' }] });
  const catalog = read(root, '_knowledge/catalog.jsonl');
  const run = cli(root);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).suggested_terms, 1);
  assert.equal(read(root, '_knowledge/catalog.jsonl'), catalog);
  assert.ok(!existsSync(join(root, '.knowledge')));
});

test('nothing to suggest writes an empty file and exits 0', (t) => {
  const root = vault(t, { notes: [{ id: 'n1' }], questions: [{ id: DEV[0], question: 'refund', result: { coverage: 'complete' } }] });
  const run = cli(root);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(read(root, OUTPUT), '');
});

for (const file of ['questions.jsonl', 'question-results.jsonl']) {
  test(`a missing ${file} fails by name and keeps the old suggestions`, (t) => {
    const root = vault(t, { notes: [{ id: 'n1' }], questions: [{ id: DEV[0], question: 'refund' }] });
    writeFileSync(join(root, OUTPUT), 'old\n');
    rmSync(join(root, '_knowledge', file));
    const run = cli(root);
    assert.notEqual(run.status, 0);
    assert.ok(run.stderr.includes(join('_knowledge', file)), run.stderr);
    assert.equal(read(root, OUTPUT), 'old\n');
  });
}
