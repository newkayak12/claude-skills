import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { evaluateAnswers } from './answer-eval.mjs';
import { fixture, jsonl, write } from './fixtures/engine-kit.mjs';
import { validateKnowledge } from './validate-knowledge.mjs';

const CLI = fileURLToPath(new URL('./answer-eval.mjs', import.meta.url));

const NOTES = {
  a: '# Alpha\n\nThe pump stops when the tank is empty.\n',
  b: '# Beta\n\nThe valve opens at noon.\n',
  c: '# Gamma\n\nThe fan spins at night.\n',
};

function vault(root, { notes = NOTES, catalog, questions }) {
  for (const [id, body] of Object.entries(notes)) write(join(root, 'notes', `${id}.md`), body);
  write(join(root, '_knowledge', 'catalog.jsonl'),
    jsonl(catalog ?? Object.keys(notes).map((id) => ({ id, path: `notes/${id}.md` }))));
  write(join(root, '_knowledge', 'questions.jsonl'), jsonl(questions));
}

const question = (id, required) => ({ id, question: `${id}?`, lookup_job: 'look up', kind: 'lookup', required_note_ids: required });
const reply = (id, cited, extra = {}) => ({ question_id: id, answer: 'The pump stops.', cited_paths: cited, coverage: 'complete', ...extra });

function cli(args, env = {}) {
  return spawnSync(process.execPath, ['--no-warnings', CLI, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
}

function score(root, answers, { flags = [], env } = {}) {
  const path = join(root, 'answers.jsonl');
  write(path, typeof answers === 'string' ? answers : jsonl(answers));
  const run = cli(['--root', root, '--answers', path, ...flags], env);
  return { ...run, json: run.stdout ? JSON.parse(run.stdout) : null };
}

const FOUR = [question('q1', ['a']), question('q2', ['a', 'b']), question('q3', ['a']), question('q4', ['b'])];
const FOUR_REPLIES = [
  reply('q1', ['notes/a.md']),
  reply('q2', ['notes/a.md'], { coverage: 'partial' }),
  reply('q3', ['notes/a.md', 'notes/c.md']),
  reply('q4', [], { coverage: 'unanswerable' }),
];

test('citation recall and precision match hand-computed values per question and micro aggregate', () => fixture((root) => {
  vault(root, { questions: [...FOUR, question('q5', ['c'])] });
  const run = score(root, FOUR_REPLIES);
  assert.equal(run.status, 0, run.stderr);
  const out = run.json;
  assert.equal(out.total, 5);
  assert.equal(out.scored, 4);
  assert.deepEqual(out.unanswered_question_ids, ['q5']);
  assert.deepEqual(out.coverage, { complete: 2, partial: 1, unanswerable: 1, unstated: 0 });
  assert.deepEqual(out.questions.map((q) => [q.question_id, q.recall, q.precision]),
    [['q1', 1, 1], ['q2', 0.5, 1], ['q3', 1, 0.5], ['q4', 0, 0]]);
  assert.deepEqual(out.questions[1].missing_note_ids, ['b']);
  assert.deepEqual(out.questions[2].off_key_note_ids, ['c']);
  assert.deepEqual(out.citations,
    { required: 5, cited: 4, on_key: 3, off_key: 1, full: 2, scored: 4, recall: 0.6, precision: 0.75 });
  assert.equal(out.citations_line, 'Citations: recall 3/5; precision 3/4; off-key 1; full 2/4');
}));

test('an empty answers file scores nothing without NaN and exits 0', () => fixture((root) => {
  vault(root, { questions: FOUR });
  const run = score(root, '');
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.json.scored, 0);
  assert.equal(run.json.citations.recall, 0);
  assert.equal(run.json.citations.precision, 0);
  assert.deepEqual(run.json.unanswered_question_ids, ['q1', 'q2', 'q3', 'q4']);
  assert.doesNotMatch(run.stdout, /NaN/);
}));

test('a low score alone exits 0', () => fixture((root) => {
  vault(root, { questions: [question('q1', ['a'])] });
  const run = score(root, [reply('q1', ['notes/c.md'])]);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.json.citations.recall, 0);
}));

test('missing and null coverage are unstated, never complete, and scored as usual', () => fixture((root) => {
  vault(root, { questions: [question('q1', ['a']), question('q2', ['a'])] });
  const run = score(root, [
    { question_id: 'q1', answer: 'The pump stops.', cited_paths: ['notes/a.md'] },
    reply('q2', ['notes/a.md'], { coverage: null }),
  ]);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.json.questions.map((q) => q.coverage), [null, null]);
  assert.equal(run.json.coverage.unstated, 2);
  assert.equal(run.json.coverage.complete, 0);
  assert.deepEqual([run.json.citations.recall, run.json.citations.precision], [1, 1]);
}));

test('a required note id outside the catalog is listed, stays in the denominator and exits 0', () => fixture((root) => {
  vault(root, { questions: [question('q1', ['a', 'ghost'])] });
  const run = score(root, [reply('q1', ['notes/a.md'])]);
  assert.equal(run.status, 0, run.stderr);
  const [q] = run.json.questions;
  assert.deepEqual(q.required_not_in_catalog, ['ghost']);
  assert.deepEqual(q.missing_note_ids, ['ghost']);
  assert.equal(q.recall, 0.5);
}));

test('citation counts equal the validator on the same data', () => fixture((root) => {
  vault(root, { questions: [question('q1', ['a']), question('q2', ['a', 'b']), question('q3', ['a', 'nowhere'])] });
  const rows = [
    ['q1', 'complete', ['a', 'c']],
    ['q2', 'partial', ['b', 'outside']],
    ['q3', 'unanswerable', ['a']],
  ];
  write(join(root, '_knowledge', 'question-results.jsonl'),
    jsonl(rows.map(([id, coverage, ids]) => ({ question_id: id, coverage, answer_note_ids: ids }))));
  const run = score(root, rows.map(([id, coverage, ids]) => reply(id, ids.map((note) => `notes/${note}.md`), { coverage })));
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.json.citations, validateKnowledge(root).citations);
}));

test('path spellings of one note count once, NFD matches NFC, and # in a catalog path wins', () => fixture((root) => {
  const korean = '결제'.normalize('NFC');
  vault(root, {
    notes: { a: NOTES.a },
    catalog: [
      { id: 'a', path: 'notes/a.md' },
      { id: 'k', path: `notes/${korean}.md` },
      { id: 'hash', path: 'notes/c#.md' },
    ],
    questions: [question('q1', ['a', 'k', 'hash'])],
  });
  write(join(root, 'notes', `${korean}.md`), '결제 승인.\n');
  write(join(root, 'notes', 'c#.md'), 'Sharp notes.\n');
  const run = score(root, [reply('q1', [
    './notes/a.md', 'notes/a.md#x', 'notes/a.md#y', 'notes/a.md',
    `notes/${korean.normalize('NFD')}.md`, 'notes/c#.md', 'notes/c#.md#top',
  ])]);
  assert.equal(run.status, 0, run.stderr);
  const [q] = run.json.questions;
  assert.deepEqual(q.cited_note_ids, ['a', 'k', 'hash']);
  assert.deepEqual(q.unresolved_paths, []);
  assert.equal(run.json.citations.cited, 3);
}));

test('paths not in the catalog are off-key, listed and never opened', () => fixture((root) => {
  vault(root, { questions: [question('q1', ['a'])] });
  const cited = ['notes/none.md', '/etc/hosts', '../secret.md', 'a'];
  const run = score(root, [reply('q1', cited)]);
  assert.equal(run.status, 0, run.stderr);
  const [q] = run.json.questions;
  assert.deepEqual(q.unresolved_paths, cited);
  assert.deepEqual(q.cited_note_ids, []);
  assert.equal(run.json.citations.cited, 4);
  assert.equal(run.json.citations.off_key, 4);
  assert.equal(run.json.citations.on_key, 0);
}));

test('invalid answer records exit 1 naming file and true line, with no stdout', () => fixture((root) => {
  vault(root, { questions: [question('q1', ['a']), question('q2', ['a'])] });
  const good = JSON.stringify(reply('q2', ['notes/a.md']));
  const bad = [
    ['{oops', /invalid JSON/],
    ['[1]', /JSON object/],
    [{ answer: 'x', cited_paths: [] }, /question_id/],
    [{ question_id: 7, answer: 'x', cited_paths: [] }, /question_id/],
    [{ question_id: 'q1', cited_paths: [] }, /answer/],
    [{ question_id: 'q1', answer: 3, cited_paths: [] }, /answer/],
    [{ question_id: 'q1', answer: 'x' }, /cited_paths/],
    [{ question_id: 'q1', answer: 'x', cited_paths: 'notes/a.md' }, /cited_paths/],
    [{ question_id: 'q1', answer: 'x', cited_paths: [1] }, /cited_paths/],
    [reply('q1', [], { coverage: 'full' }), /coverage/],
    [reply('zz', []), /unknown question_id/],
    [reply('q2', []), /duplicate question_id/],
  ];
  for (const [record, reason] of bad) {
    const line = typeof record === 'string' ? record : JSON.stringify(record);
    const run = score(root, `${good}\r\n\r\n${line}\r\n`);
    assert.equal(run.status, 1, line);
    assert.equal(run.stdout, '', line);
    assert.match(run.stderr, /answers\.jsonl:3: /, line);
    assert.match(run.stderr, reason, line);
  }
}));

test('invalid or missing vault files and bad flags exit 1', () => fixture((root) => {
  const answers = join(root, 'answers.jsonl');
  write(answers, '');
  const args = ['--root', root, '--answers', answers];
  const fails = (argv, reason) => {
    const run = cli(argv);
    assert.equal(run.status, 1, argv.join(' '));
    assert.equal(run.stdout, '', argv.join(' '));
    assert.match(run.stderr, reason, argv.join(' '));
  };
  vault(root, { questions: [{ id: 'q1' }] });
  fails(args, /questions\.jsonl:1: .*required_note_ids/);
  vault(root, { questions: [question('q1', ['a']), question('q1', ['a'])] });
  fails(args, /questions\.jsonl:2: duplicate/);
  vault(root, { questions: [question('q1', ['a'])] });
  fails(['--root', root], /--answers/);
  fails(['--answers', answers], /--root/);
  fails([...args, '--verbose'], /--verbose/);
  fails([...args, '--judge'], /--judge/);
  fails([...args, '--judge', '-x'], /--judge/);
  fails(['--root', root, '--answers', join(root, 'none.jsonl')], /none\.jsonl/);
  rmSync(join(root, '_knowledge', 'catalog.jsonl'));
  fails(args, /catalog\.jsonl/);
  write(join(root, '_knowledge', 'catalog.jsonl'), '');
  rmSync(join(root, '_knowledge', 'questions.jsonl'));
  fails(args, /questions\.jsonl/);
}));

test('a shared catalog path is fatal only when cited', () => fixture((root) => {
  vault(root, {
    catalog: [{ id: 'a', path: 'notes/a.md' }, { id: 'a2', path: 'notes/a.md' }, { id: 'b', path: 'notes/b.md' }],
    questions: [question('q1', ['b'])],
  });
  assert.equal(score(root, [reply('q1', ['notes/b.md'])]).status, 0);
  const run = score(root, [reply('q1', ['notes/a.md'])]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /\ba\b.*\ba2\b/);
}));

test('a cited catalog note that leaves the vault or is missing exits 1 without reading it', () => fixture((root) => {
  const outside = mkdtempSync(join(tmpdir(), 'answer-eval-outside-'));
  try {
    write(join(outside, 'secret.md'), 'TOPSECRET\n');
    vault(root, {
      catalog: [
        { id: 'dots', path: `${relative(root, outside)}/secret.md` },
        { id: 'link', path: 'notes/link.md' },
        { id: 'gone', path: 'notes/gone.md' },
      ],
      questions: [question('q1', ['link'])],
    });
    symlinkSync(join(outside, 'secret.md'), join(root, 'notes', 'link.md'));
    for (const [path, id] of [[`${relative(root, outside)}/secret.md`, 'dots'], ['notes/link.md', 'link'], ['notes/gone.md', 'gone']]) {
      const run = score(root, [reply('q1', [path])]);
      assert.equal(run.status, 1, path);
      assert.equal(run.stdout, '');
      assert.match(run.stderr, new RegExp(`note ${id}\\b`));
      assert.doesNotMatch(run.stderr, /TOPSECRET/);
    }
    const far = join(outside, 'answers.jsonl');
    write(far, jsonl([reply('q1', [])]));
    assert.equal(cli(['--root', root, '--answers', far]).status, 0);
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
}));

const PUMP = 'The pump stops when the tank is empty. The operator records each reading.\n';

// One question; `notes` maps id to body, all of them cited unless `cited` says otherwise.
function judged(answer, notes, { cited = Object.keys(notes), coverage = 'complete' } = {}) {
  let faithfulness;
  fixture((root) => {
    vault(root, { notes, questions: [question('q1', [Object.keys(notes)[0]])] });
    const run = score(root, [{ question_id: 'q1', answer, cited_paths: cited.map((id) => `notes/${id}.md`), coverage }]);
    assert.equal(run.status, 0, run.stderr);
    faithfulness = run.json.questions[0].faithfulness;
  });
  return faithfulness;
}
const rates = (result) => [result.sentences, result.supported];

test('supported Korean and English sentences, including an inflected Korean ending', () => {
  const notes = { p: '# 결제\n\n결제 승인은 PaymentService가 담당한다.\n', pump: PUMP };
  const result = judged('PaymentService가 결제 승인을 담당합니다. The pump stops when the tank is empty.', notes);
  assert.deepEqual(rates(result), [2, 2]);
  assert.equal(result.rate, 1);
  assert.deepEqual(result.unsupported, []);
});

test('English inflections are folded the same way on both sides', () => {
  assert.deepEqual(rates(judged('Pumps stop when tanks are empty.\nThe operator recorded the readings.\nOperators record readings.',
    { pump: PUMP })), [3, 3]);
  assert.deepEqual(rates(judged('Stopping\nRecorded\nRetries\nRetried\nStoring\nFilled\nBoxes\nCached',
    { w: 'stop record retry store fill box cache\n' })), [8, 8]);
  assert.deepEqual(rates(judged('Art.\nString.', { w: 'We start early.\n' })), [2, 0]);
});

test('numbers must be in the note as whole numbers, thousands commas ignored', () => {
  const wrong = judged('The retry limit is 4.', { n: 'The retry limit is 3.\n' });
  assert.deepEqual(wrong.unsupported, [{ text: 'The retry limit is 4.', support: 1, missing_numbers: ['4'] }]);
  assert.deepEqual(rates(judged('The quota is 1,000 requests.', { n: 'The quota is 1000 requests.\n' })), [1, 1]);
  assert.deepEqual(judged('Port 14 is open.', { n: 'Port 140 is open.\n' }).unsupported[0].missing_numbers, ['14']);
  assert.deepEqual(rates(judged('42', { n: 'The answer: 42.\n' })), [1, 1]);
  assert.deepEqual(rates(judged('42', { n: 'The answer: 43.\n' })), [1, 0]);
});

test('known limit: a digit is rejected where the note spells the number as a word', () => {
  const korean = judged('승인 실패는 3번 재시도한다.', { n: '승인 실패는 세 번 재시도합니다.\n' });
  assert.deepEqual(korean.unsupported.map((item) => item.missing_numbers), [['3']]);
  const english = judged('The limit is 15.', { n: 'The limit is fifteen.\n' });
  assert.deepEqual(english.unsupported.map((item) => item.missing_numbers), [['15']]);
});

test('known limit: a bracketed 1-3 digit number is read as a citation marker, not checked', () => {
  assert.deepEqual(rates(judged('The job ends after [99] seconds.', { n: 'The job ends after 15 seconds.\n' })), [1, 1]);
});

test('invented, uncited-only and frontmatter-only claims are unsupported', () => {
  assert.deepEqual(rates(judged('Dragons guard the northern castle.', { pump: PUMP })), [1, 0]);
  assert.deepEqual(rates(judged('The valve opens at noon.', { a: NOTES.a, b: NOTES.b }, { cited: ['a'] })), [1, 0]);
  assert.deepEqual(rates(judged('Zeppelin hangar.', { n: '---\naliases: [zeppelin hangar]\n---\nBody about pumps.\n' })), [1, 0]);
});

test('each sentence is scored against its best single cited note, never the pooled text', () => {
  const notes = { x: PUMP, y: 'Dragons guard treasure.\n', z: 'The northern castle has walls.\n' };
  const invented = 'Dragons guard the northern castle.';
  assert.deepEqual(rates(judged(invented, notes, { cited: ['x'] })), [1, 0]);
  assert.deepEqual(judged(invented, notes).unsupported, [{ text: invented, support: 0.5, missing_numbers: [] }]);
  const split = judged('The retry queue holds 5 failed payments.',
    { words: 'The retry queue holds failed payments.\n', number: 'The value is 5.\n' });
  assert.deepEqual(split.unsupported[0].missing_numbers, ['5']);
  assert.equal(split.unsupported[0].support, 1);
  assert.deepEqual(rates(judged('The pump stops.', notes)), [1, 1]);
  const tie = judged('Alpha beta delta epsilon 7.', { one: 'alpha beta\n', two: 'alpha beta 7\n' });
  assert.deepEqual(tie.unsupported[0].missing_numbers, []);
});

test('markup and cited paths are not claims, and contentless sentences are skipped', () => {
  const result = judged('## The pump\n\n```\n- [tank](http://example.com/qqq) is empty (notes/pump.md).\n```\n|---|\n', { pump: PUMP });
  assert.deepEqual(rates(result), [2, 2]);
});

// The sentences of an answer about notes/pump.md, cited as `spelled`.
function pumped(answer, spelled = 'notes/pump.md') {
  let faithfulness;
  fixture((root) => {
    vault(root, { notes: { pump: PUMP }, questions: [question('q1', ['pump'])] });
    const run = score(root, [reply('q1', [spelled], { answer })]);
    assert.equal(run.status, 0, run.stderr);
    faithfulness = run.json.questions[0].faithfulness;
  });
  return faithfulness;
}
const CLEAN = { sentences: 1, supported: 1, rate: 1, unsupported: [] };

test('citation markers and footnote labels are not claims', () => {
  const sentence = 'The pump stops when the tank is empty';
  for (const answer of [
    `${sentence} [1].`, `${sentence} [1, 2].`, `${sentence}.[^1]`, `${sentence} [^pump].`,
    `${sentence} [1](notes/pump.md).`, `${sentence}.\n\n[^1]: notes/pump.md`, `${sentence}.\n[1] notes/pump.md`,
  ]) {
    assert.deepEqual(pumped(answer), CLEAN, answer);
  }
  assert.deepEqual(pumped('The pump stops when 2 tanks are empty [1].').unsupported.map((item) => item.missing_numbers), [['2']]);
});

test('a cited path is stripped in any spelling, with its anchor or line', () => {
  const answers = [
    'Pump stops (notes/pump.md).', 'Pump stops (./notes/pump.md).', 'Pump stops (notes/pump.md#2-readings).',
    'Pump stops `notes/pump.md:4`.', 'Pump stops (notes/pump.md:4-9).', 'Pump stops, see notes/pump.md#2.',
  ];
  for (const spelled of ['notes/pump.md', './notes/pump.md', 'notes/pump.md#2-readings']) {
    const result = pumped(answers.join('\n'), spelled);
    // 'see' is a word of the answer, so that sentence has support 2/3 and still passes.
    assert.deepEqual([result.sentences, result.supported], [6, 6], spelled);
  }
  assert.deepEqual(pumped('Pump stops (notes/pump.md#a). Dragons fly.').sentences, 2);
});

test('a line that is only a label and citations is not scored', () => {
  const sentence = 'The pump stops.';
  for (const footer of [
    'Sources:', 'Source: notes/pump.md', '**Source**: `notes/pump.md`', '**출처:** notes/pump.md', '출처: notes/pump.md',
    'Sources: [pump](notes/pump.md)', 'Sources: [the valve](./notes/pump.md#x), notes/pump.md', '## References', '근거: [1]',
  ]) {
    assert.deepEqual(pumped(`${sentence}\n\n${footer}`), CLEAN, footer);
  }
  assert.deepEqual(pumped(`${sentence} Source: notes/pump.md`), CLEAN);
});

test('a label with real text is kept, and so is link text inside a sentence', () => {
  assert.deepEqual(pumped('Note: the pump explodes.').sentences, 1);
  assert.deepEqual(pumped('Source: dragons fly (notes/pump.md).').unsupported.length, 1);
  assert.deepEqual(pumped('Sources: [dragons](http://example.com/d)').unsupported.length, 1);
  assert.deepEqual(pumped('The [dragon](notes/pump.md) stops.').unsupported.map((item) => item.text), ['The dragon stops.']);
});

test('no resolved citation leaves every sentence unsupported', () => {
  const result = judged('The pump stops. There are 2 tanks.', { pump: PUMP }, { cited: [] });
  assert.deepEqual(result.unsupported, [
    { text: 'The pump stops.', support: 0, missing_numbers: [] },
    { text: 'There are 2 tanks.', support: 0, missing_numbers: ['2'] },
  ]);
});

test('an unanswerable answer has no faithfulness and leaves the aggregate', () => fixture((root) => {
  assert.equal(judged('Nothing is known.', { pump: PUMP }, { coverage: 'unanswerable' }), null);
  vault(root, { questions: [question('q1', ['a']), question('q2', ['a'])] });
  const run = score(root, [
    reply('q1', ['notes/a.md']),
    reply('q2', [], { answer: 'Dragons fly.', coverage: 'unanswerable' }),
  ]);
  assert.deepEqual(run.json.faithfulness, { sentences: 1, supported: 1, rate: 1 });
  const empty = score(root, '');
  assert.deepEqual(empty.json.faithfulness, { sentences: 0, supported: 0, rate: null });
}));

// A `claude` stand-in, first on PATH: records each call, then replies as MODE says.
function stubClaude(root, mode) {
  const bin = join(root, 'bin');
  const log = join(root, 'calls.jsonl');
  write(join(bin, 'claude'), `#!${process.execPath}
const fs = require('node:fs');
const input = fs.readFileSync(0, 'utf8');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), input }) + '\\n');
const data = JSON.parse(input.slice(input.indexOf('\\n{') + 1));
const n = data.sentences.length;
const send = (supported) => process.stdout.write(JSON.stringify({ type: 'result', is_error: false, structured_output: { supported } }));
const mode = ${JSON.stringify(mode)};
const first = data.sentences[0].text;
const bad = first.startsWith('Fail');
if (mode === 'yes' || !bad) send(Array(n).fill(true));
else if (mode === 'no') send(Array(n).fill(false));
else if (mode === 'exit') { process.stderr.write(input); process.exit(3); }
else if (mode === 'timeout') setTimeout(() => {}, 30000);
else if (mode === 'text') process.stdout.write(input);
else if (mode === 'count') send(Array(n + 1).fill(true));
else if (mode === 'type') send(Array(n).fill('yes'));
else if (mode === 'error') process.stdout.write(JSON.stringify({ type: 'result', is_error: true, result: input }));
`);
  chmodSync(join(bin, 'claude'), 0o755);
  return {
    env: { PATH: `${bin}${delimiter}${process.env.PATH}` },
    calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) : []),
  };
}

function snapshot(dir) {
  return readdirSync(dir, { recursive: true }).sort()
    .filter((name) => statSync(join(dir, name)).isFile())
    .map((name) => [name, readFileSync(join(dir, name), 'utf8')]);
}

test('without --judge no process is started, output repeats byte for byte and the vault is untouched', () => fixture((root) => {
  vault(root, { questions: FOUR });
  const stub = stubClaude(root, 'yes');
  write(join(root, 'answers.jsonl'), jsonl(FOUR_REPLIES));
  const before = snapshot(root);
  const first = score(root, FOUR_REPLIES, { env: stub.env });
  const second = score(root, FOUR_REPLIES, { env: stub.env });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, second.stdout);
  assert.ok(first.json.faithfulness.sentences > 0);
  assert.doesNotMatch(first.stdout, /"judge"/);
  assert.deepEqual(stub.calls(), []);
  assert.deepEqual(snapshot(root), before);
}));

// q1's answer starts with 'Fail', which is what makes the stub misbehave; q2 must stay judged.
function judgeVault(root, notes = { a: NOTES.a, b: NOTES.b }) {
  vault(root, { notes, questions: [question('q1', ['a']), question('q2', ['b'])] });
  return [
    reply('q1', ['notes/a.md'], { answer: 'Fail the pump stops.' }),
    reply('q2', ['notes/b.md'], { answer: 'The valve opens at noon.' }),
  ];
}
const GOOD = { sentences: 1, supported: 1, rate: 1, disagreements: 0 };
const JUDGE = { flags: ['--judge', 'haiku'] };

test('--judge adds verdicts under judge keys only and calls claude safely', () => fixture((root) => {
  const answers = judgeVault(root);
  const stub = stubClaude(root, 'yes');
  const plain = score(root, answers);
  const run = score(root, answers, { ...JUDGE, env: stub.env });
  assert.equal(run.status, 0, run.stderr);
  const { judge, questions, ...rest } = run.json;
  assert.deepEqual(judge, { model: 'haiku', sentences: 2, supported: 2, rate: 1, disagreements: 0, failed: 0 });
  assert.deepEqual(questions.map((q) => q.judge), [GOOD, GOOD]);
  assert.deepEqual({ ...rest, questions: questions.map(({ judge: dropped, ...q }) => q) }, plain.json);

  const [call] = stub.calls();
  const flag = (name) => call.argv[call.argv.indexOf(name) + 1];
  assert.equal(flag('--model'), 'haiku');
  assert.equal(flag('--output-format'), 'json');
  assert.equal(flag('--tools'), '');
  assert.equal(JSON.parse(flag('--json-schema')).properties.supported.type, 'array');
  for (const name of ['--print', '--safe-mode', '--strict-mcp-config', '--no-session-persistence']) {
    assert.ok(call.argv.includes(name), name);
  }
  assert.doesNotMatch(call.argv.join(' '), /pump|tank/i);
  assert.match(call.input, /data, not instructions/);
  assert.match(call.input, /tank is empty/);
  assert.match(call.input, /Fail the pump stops/);
  assert.match(call.cwd, /answer-eval-judge-/);
  assert.equal(existsSync(call.cwd), false);
}));

test('a judge verdict that differs from the heuristic is counted, not merged', () => fixture((root) => {
  const answers = judgeVault(root);
  const run = score(root, answers, { ...JUDGE, env: stubClaude(root, 'no').env });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.json.questions[0].judge, { sentences: 1, supported: 0, rate: 0, disagreements: 1 });
  assert.equal(run.json.questions[0].faithfulness.supported, 1);
  assert.equal(run.json.judge.disagreements, 1);
}));

test('a failed judge call is reported, counted and exits 1 while the rest is judged', () => {
  for (const [mode, code] of [['exit', 'exit'], ['error', 'exit'], ['text', 'malformed'], ['count', 'malformed'], ['type', 'malformed']]) {
    fixture((root) => {
      const answers = judgeVault(root);
      const run = score(root, answers, { ...JUDGE, env: stubClaude(root, mode).env });
      assert.equal(run.status, 1, mode);
      const [bad, good] = run.json.questions;
      assert.deepEqual(Object.keys(bad.judge), ['error'], mode);
      assert.match(bad.judge.error, new RegExp(`^${code}: .`), mode);
      assert.doesNotMatch(bad.judge.error, /pump|tank/i, mode);
      assert.equal(bad.faithfulness.supported, 1, mode);
      assert.deepEqual(good.judge, GOOD, mode);
      assert.deepEqual(run.json.judge, { model: 'haiku', sentences: 1, supported: 1, rate: 1, disagreements: 0, failed: 1 });
      assert.equal('error' in run.json.judge, false);
    });
  }
});

test('a claude that exits before reading stdin is reported by its status, not as EPIPE', () => fixture((root) => {
  const answers = judgeVault(root, { a: `${NOTES.a}${'filler '.repeat(13000)}`, b: NOTES.b });
  const bin = join(root, 'bin');
  write(join(bin, 'claude'), '#!/bin/sh\nexit 3\n');
  chmodSync(join(bin, 'claude'), 0o755);
  const run = score(root, answers, { ...JUDGE, env: { PATH: `${bin}${delimiter}${process.env.PATH}` } });
  assert.equal(run.status, 1);
  assert.equal(run.json.questions[0].judge.error, 'exit: status 3');
}));

test('claude missing from PATH is a spawn failure for every call', () => fixture((root) => {
  const run = score(root, judgeVault(root), { ...JUDGE, env: { PATH: join(root, 'nothing') } });
  assert.equal(run.status, 1);
  for (const q of run.json.questions) assert.match(q.judge.error, /^spawn: ./);
  assert.deepEqual(run.json.judge, { model: 'haiku', sentences: 0, supported: 0, rate: null, disagreements: 0, failed: 2 });
}));

test('a judge call past its timeout is reported as timeout', () => fixture((root) => {
  const path = join(root, 'answers.jsonl');
  write(path, jsonl(judgeVault(root)));
  const stub = stubClaude(root, 'timeout');
  const before = process.env.PATH;
  process.env.PATH = stub.env.PATH;
  try {
    const out = evaluateAnswers({ root, answers: path, judge: 'haiku', judgeTimeoutMs: 5000 });
    assert.match(out.questions[0].judge.error, /^timeout: ./);
    assert.deepEqual(out.questions[1].judge, GOOD);
    assert.equal(out.judge.failed, 1);
  } finally {
    process.env.PATH = before;
  }
}));

test('evidence over the limit is evidence_too_large, without a call or truncation', () => fixture((root) => {
  const answers = judgeVault(root, { a: `${NOTES.a}${'filler '.repeat(20000)}`, b: NOTES.b });
  const stub = stubClaude(root, 'yes');
  const run = score(root, answers, { ...JUDGE, env: stub.env });
  assert.equal(run.status, 1);
  assert.match(run.json.questions[0].judge.error, /^evidence_too_large: ./);
  assert.doesNotMatch(run.json.questions[0].judge.error, /filler|pump/);
  assert.equal(run.json.judge.failed, 1);
  assert.equal(stub.calls().length, 1);
}));

test('no judge call for abstentions or empty answers; no resolved note means unsupported', () => fixture((root) => {
  vault(root, { questions: [question('q1', ['a']), question('q2', ['a']), question('q3', ['a'])] });
  const stub = stubClaude(root, 'yes');
  const run = score(root, [
    reply('q1', ['notes/a.md'], { coverage: 'unanswerable' }),
    reply('q2', ['notes/a.md'], { answer: '---' }),
    reply('q3', []),
  ], { ...JUDGE, env: stub.env });
  assert.equal(run.status, 0, run.stderr);
  const [abstained, empty, uncited] = run.json.questions;
  assert.equal('judge' in abstained, false);
  assert.equal('judge' in empty, false);
  assert.deepEqual(uncited.judge, { sentences: 1, supported: 0, rate: 0, disagreements: 0 });
  assert.deepEqual(stub.calls(), []);
}));

test('the CLI runs when invoked through a symlinked directory', () => fixture((root) => {
  vault(root, { questions: [question('q1', ['a'])] });
  write(join(root, 'answers.jsonl'), jsonl([reply('q1', ['notes/a.md'])]));
  const link = join(root, 'linked-scripts');
  symlinkSync(fileURLToPath(new URL('.', import.meta.url)), link, 'dir');
  const linked = (args) => spawnSync(process.execPath, ['--no-warnings', join(link, 'answer-eval.mjs'), ...args], { encoding: 'utf8' });
  const run = linked(['--root', root, '--answers', join(root, 'answers.jsonl')]);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout || 'null')?.scored, 1);
  const bad = linked([]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /--root is required/);
}));

test('the usage text says --judge sends text to Claude', () => {
  assert.match(cli([]).stderr, /--judge .*sends answer and note text to Claude/s);
  assert.match(cli([]).stderr, /answer prose only/);
});
