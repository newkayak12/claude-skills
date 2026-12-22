import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { generateLatencyVault, groupMetrics } from './eval-run.mjs';
import { buildIndex, collectKnowledge, evalQuestions, textWindows } from './sqlite-knowledge.mjs';
import { validateKnowledge } from './validate-knowledge.mjs';

// The fixture is frozen: these cases state what it holds. They assert no recall,
// MRR or rank, because retrieval changes are expected to move those.
const VAULT = fileURLToPath(new URL('./fixtures/eval-vault', import.meta.url));
const GROUPS = ['late-window', 'table-or-code', 'invented-synonym', 'general'];
const WINDOW = 1800;
const STRIDE = Math.floor(WINDOW * 0.85);
const LATE_OFFSET = STRIDE + WINDOW;

const read = (path) => readFileSync(join(VAULT, path), 'utf8');
const lines = (path) => read(path).trim().split('\n').map((line) => JSON.parse(line));
const catalog = lines('_knowledge/catalog.jsonl');
const questions = lines('_knowledge/questions.jsonl');
const negatives = lines('_knowledge/negatives.jsonl');
const chunks = lines('_rag/chunks.jsonl');
const nodes = lines('_graph/nodes.jsonl');
const edges = lines('_graph/edges.jsonl');
const noteText = new Map(catalog.map((record) => [record.id, read(record.path)]));
const inGroup = (name) => questions.filter((question) => question.group === name);

// Character ranges of pipe tables (with a delimiter row) and fenced blocks.
function blocks(text) {
  const found = [];
  for (const match of text.matchAll(/^```[^\n]*\n[\s\S]*?^```/gm)) {
    found.push({ type: 'fence', start: match.index, end: match.index + match[0].length });
  }
  for (const match of text.matchAll(/^\|.*\|\n\|[ :|-]+\|\n(?:\|.*\|(?:\n|$))+/gm)) {
    found.push({ type: 'table', start: match.index, end: match.index + match[0].length });
  }
  return found;
}

// A window ends at WINDOW + n * STRIDE; a block that crosses one is cut there.
const straddles = ({ start, end }) => {
  for (let edge = WINDOW; edge < end; edge += STRIDE) if (edge > start) return true;
  return false;
};

test('the fixture vault passes the answerability validator', () => {
  for (const requireAnswerability of [false, true]) {
    const result = validateKnowledge(VAULT, { requireAnswerability });
    assert.deepEqual(result.errors, []);
    assert.equal(result.counts.graph_questions, 2);
  }
});

test('questions carry unique ids, one group each, and the required fields', () => {
  assert.ok(questions.length >= 36 && questions.length <= 44, `${questions.length} questions`);
  assert.equal(new Set(questions.map((question) => question.id)).size, questions.length);
  for (const question of questions) {
    assert.ok(GROUPS.includes(question.group), question.id);
    assert.ok(question.question && question.lookup_job && question.kind, question.id);
    assert.ok(question.required_note_ids.every((id) => noteText.has(id)), question.id);
  }
});

test('every group has questions in both splits as the engine buckets them', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'eval-vault-'));
  try {
    const db = join(directory, 'index.sqlite');
    await buildIndex(VAULT, { db, provider: 'hash', embedChars: WINDOW });
    const run = await evalQuestions(VAULT, { db, k: 5 });
    const split = new Map(run.questions.map((question) => [question.question_id, question.split]));
    for (const group of GROUPS) {
      assert.deepEqual(
        [...new Set(inGroup(group).map((question) => split.get(question.id)))].sort(),
        ['dev', 'holdout'],
        group,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('late-window answers lie past the first two windows and outside every chunk', () => {
  assert.ok(inGroup('late-window').length > 0);
  for (const question of inGroup('late-window')) {
    const [noteId] = question.required_note_ids;
    const offset = noteText.get(noteId).indexOf(question.answer_anchor);
    assert.ok(offset >= LATE_OFFSET, `${question.id} anchor at ${offset}`);
    for (const chunk of chunks.filter((item) => item.note_id === noteId)) {
      assert.ok(!chunk.text.includes(question.answer_anchor), `${question.id} in ${chunk.id}`);
    }
  }
});

test('table-or-code answers sit inside a table or a fenced block', () => {
  const used = new Set();
  const straddling = new Set();
  for (const question of inGroup('table-or-code')) {
    const text = noteText.get(question.required_note_ids[0]);
    const offset = text.indexOf(question.answer_anchor);
    const block = blocks(text).find((item) => offset >= item.start
      && offset + question.answer_anchor.length <= item.end);
    assert.ok(offset >= 0 && block, question.id);
    used.add(block.type);
  }
  for (const text of noteText.values()) {
    for (const block of blocks(text)) {
      if (block.end - block.start > WINDOW && straddles(block)) straddling.add(block.type);
    }
  }
  assert.deepEqual([...used].sort(), ['fence', 'table']);
  assert.deepEqual([...straddling].sort(), ['fence', 'table']);
});

test('invented synonyms live only in concept aliases that lead to the required note', () => {
  const haystack = [...noteText.values(), read('_knowledge/catalog.jsonl'), read('_rag/chunks.jsonl')]
    .join('\n').toLowerCase();
  for (const question of inGroup('invented-synonym')) {
    const term = question.synonym.toLowerCase();
    assert.ok(question.question.toLowerCase().includes(term), question.id);
    assert.ok(!haystack.includes(term), `${question.id}: ${term} leaks into the notes`);
    const concept = nodes.find((node) => !node.note_path && node.aliases?.includes(question.synonym));
    assert.ok(concept, question.id);
    const note = catalog.find((record) => record.id === question.required_note_ids[0]);
    assert.ok(concept.source_refs.includes(note.path), question.id);
    const noteNode = nodes.find((node) => node.note_path === note.path);
    assert.ok(edges.some((edge) => edge.source === concept.id && edge.target === noteNode?.id), question.id);
  }
});

test('notes cover many, one and no chunks, and a relation note', () => {
  const counts = catalog.map((record) => chunks.filter((chunk) => chunk.note_id === record.id).length);
  assert.ok(counts.some((count) => count >= 3));
  assert.ok(counts.includes(1));
  assert.ok(counts.includes(0));
  const relation = catalog.find((record) => record.type === 'relation');
  assert.ok(relation.relation_type && relation.participants.length >= 2);
  assert.ok(relation.participants.every((id) => relation.evidence_by_participant[id]?.length));
});

test('negatives are fifteen questions with their own ids', () => {
  assert.equal(negatives.length, 15);
  const ids = new Set([...questions, ...negatives].map((item) => item.id));
  assert.equal(ids.size, questions.length + negatives.length);
  assert.ok(negatives.every((item) => item.question));
});

test('the vault lists every note in its catalog', () => {
  assert.deepEqual(
    readdirSync(join(VAULT, 'notes')).map((name) => `notes/${name}`).sort(),
    catalog.map((record) => record.path).sort(),
  );
});

const RUNNER = fileURLToPath(new URL('./eval-run.mjs', import.meta.url));
const KEYS = ['provider', 'model', 'prompt', 'fusion_weights', 'embed_chars', 'vector_path',
  'split', 'vault', 'node', 'platform'];

// Asynchronous, so a stub server in this process can answer the runner.
const start = (args, env = {}) => new Promise((done) => {
  execFile(process.execPath, [RUNNER, ...args], { env: { ...process.env, ...env } },
    (error, stdout, stderr) => done({ code: error ? error.code : 0, stderr }));
});
const hashArgs = (out, root = VAULT) => ['--root', root, '--provider', 'hash',
  '--lexical-weight', '0.3', '--embed-chars', String(WINDOW), '--out', out];

async function scratch(use) {
  const directory = mkdtempSync(join(tmpdir(), 'eval-run-test-'));
  try {
    return await use(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function outputOf(args, env) {
  const { code, stderr } = await start(args, env);
  assert.equal(code, 0, stderr);
  return JSON.parse(readFileSync(args[args.indexOf('--out') + 1], 'utf8'));
}

// Every file under a directory with the hash of its content.
const tree = (directory) => readdirSync(directory, { recursive: true }).sort()
  .filter((name) => statSync(join(directory, name)).isFile())
  .map((name) => `${name} ${createHash('sha256').update(readFileSync(join(directory, name))).digest('hex')}`);

// An ollama-shaped endpoint with made-up vectors; it can refuse the queries.
async function stubEndpoint(use, { failQueries = false } = {}) {
  const seen = { queries: 0 };
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const { input } = JSON.parse(body);
      const isQuery = input[0].startsWith('task: search result');
      if (isQuery) seen.queries += 1;
      if (isQuery && failQueries) {
        response.writeHead(500).end('stub refuses queries');
        return;
      }
      const embeddings = input.map((text) => [...createHash('sha256').update(text).digest()].map((byte) => byte - 127));
      response.end(JSON.stringify({ embeddings }));
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  try {
    return await use({ OLLAMA_HOST: `http://127.0.0.1:${server.address().port}` }, seen);
  } finally {
    server.close();
  }
}

test('the runner rejects anything outside its fixed command line', () => scratch(async (directory) => {
  const out = join(directory, 'run.json');
  const good = hashArgs(out);
  const without = (flag) => good.filter((_, index) => good[index] !== flag && good[index - 1] !== flag);
  const cases = [
    [...good, '--k', '5'],
    [...good, 'extra'],
    [...good, '--model'],
    [...good, '--split', 'train'],
    [...good, '--vector-path', 'fast'],
    [...without('--provider'), '--provider', 'cohere'],
    [...without('--lexical-weight'), '--lexical-weight', '1.5'],
    [...without('--lexical-weight'), '--lexical-weight', 'much'],
    [...without('--embed-chars'), '--embed-chars', '10'],
    ...['--root', '--provider', '--lexical-weight', '--out'].map(without),
  ];
  for (const args of cases) {
    const { code, stderr } = await start(args);
    assert.notEqual(code, 0, args.join(' '));
    assert.ok(stderr.trim(), args.join(' '));
  }
  assert.ok(!existsSync(out));
}));

test('a run writes the fixed keys, leaves the fixture alone and cleans up', () => scratch(async (directory) => {
  const before = tree(VAULT);
  const temporary = mkdtempSync(join(directory, 'tmp-'));
  const result = await outputOf(hashArgs(join(directory, 'run.json')), { TMPDIR: temporary });

  assert.deepEqual(tree(VAULT), before);
  assert.deepEqual(readdirSync(temporary), []);
  assert.deepEqual(Object.keys(result), ['conditions', 'runs', 'latency_ms', 'negatives']);
  assert.deepEqual(Object.keys(result.conditions), KEYS);
  assert.equal(result.conditions.vector_path, 'js');
  assert.equal(result.conditions.vault, 'fixture');
  assert.equal(result.conditions.split, 'all');
  assert.equal(result.conditions.embed_chars, WINDOW);
  assert.equal(result.negatives.total, 15);
  for (const k of ['5', '8']) {
    const run = result.runs[k];
    assert.equal(run.k, Number(k));
    assert.equal(run.split, 'all');
    assert.equal(run.evaluated, questions.length);
    for (const key of ['recall_at_k', 'mrr', 'holdout_ratio']) assert.ok(key in run, key);
    for (const key of ['root', 'database', 'questions_path']) assert.ok(!(key in run), key);
  }
  for (const latency of [result.latency_ms, result.latency_ms.by_k['5'], result.latency_ms.by_k['8']]) {
    for (const measure of ['search', 'end_to_end']) {
      for (const point of ['p50', 'p95']) assert.ok(Number.isFinite(latency[measure][point]));
    }
  }
  assert.ok(!JSON.stringify(result).includes(VAULT));
  assert.ok(!JSON.stringify(result).includes(temporary));
}));

test('--split reaches evalQuestions and decides whether a baseline compares', () => scratch(async (directory) => {
  const dev = join(directory, 'dev.json');
  const saved = await outputOf([...hashArgs(dev), '--split', 'dev']);
  assert.equal(saved.conditions.split, 'dev');
  assert.equal(saved.runs['5'].split, 'dev');
  assert.ok(saved.runs['5'].skipped_by_split > 0);

  const same = await outputOf([...hashArgs(join(directory, 'same.json')), '--split', 'dev', '--baseline', dev]);
  const other = await outputOf([...hashArgs(join(directory, 'other.json')), '--split', 'holdout', '--baseline', dev]);
  for (const k of ['5', '8']) {
    assert.notEqual(same.runs[k].baseline.verdict, 'incomparable');
    assert.deepEqual(same.runs[k].baseline.mismatches, []);
    assert.equal(same.runs[k].baseline.path, 'dev.json');
    assert.equal(other.runs[k].baseline.verdict, 'incomparable');
  }
}));

test('a real provider records its built window and embeds each cold query anew', () => scratch(async (directory) => {
  await stubEndpoint(async (env, seen) => {
    const result = await outputOf(['--root', VAULT, '--provider', 'ollama', '--lexical-weight', '0.3',
      '--out', join(directory, 'run.json')], env);
    assert.equal(result.conditions.model, 'embeddinggemma');
    assert.equal(result.conditions.embed_chars, WINDOW);
    // One cold process per k, then one warming pass that everything else reuses.
    assert.equal(seen.queries, questions.length * 3);
  });
}));

test('a failed query embedding or a dead endpoint writes no output', () => scratch(async (directory) => {
  const out = join(directory, 'run.json');
  const args = ['--root', VAULT, '--provider', 'ollama', '--lexical-weight', '0.3', '--out', out];
  const temporary = mkdtempSync(join(directory, 'tmp-'));
  await stubEndpoint(async (env) => {
    const { code, stderr } = await start(args, { ...env, TMPDIR: temporary });
    assert.notEqual(code, 0);
    assert.match(stderr, /query embedding failed/);
  }, { failQueries: true });
  const dead = await start(args, { OLLAMA_HOST: 'http://127.0.0.1:9', TMPDIR: temporary });
  assert.notEqual(dead.code, 0);
  assert.ok(!existsSync(out));
  assert.deepEqual(readdirSync(temporary), []);
}));

test('the generated vault is repeatable, sized in windows and labelled', () => scratch(async (directory) => {
  const [first, second] = ['first', 'second'].map((name) => join(directory, name));
  const made = generateLatencyVault(first, { windows: 60, seed: 7 });
  generateLatencyVault(second, { windows: 60, seed: 7 });
  assert.deepEqual(tree(second), tree(first));

  const counts = collectKnowledge(first).documents.map((document) => textWindows(
    [document.title, document.section, document.text].filter(Boolean).join('\n'), WINDOW).length);
  const total = counts.reduce((sum, count) => sum + count, 0);
  const marker = JSON.parse(readFileSync(join(first, '_knowledge/eval-generated.json'), 'utf8'));
  assert.deepEqual(marker, { seed: 7, windows: total });
  assert.equal(made.windows, total);
  assert.ok(total >= 60 && total - 60 < counts.at(-1), `${total} windows`);

  const result = await outputOf(hashArgs(join(directory, 'run.json'), first));
  assert.equal(result.conditions.vault, 'generated');
  assert.equal(result.negatives.total, 0);
}));

test('groupMetrics scores each question group of a saved run', () => {
  const run = {
    questions: [
      { question_id: 'a', first_rank: 2, required_notes: [{ rank: 2 }, { rank: null }] },
      { question_id: 'b', first_rank: null, required_notes: [{ rank: null }] },
      { question_id: 'c', first_rank: 1, required_notes: [{ rank: 1 }] },
    ],
  };
  const grouped = [{ id: 'a', group: 'general' }, { id: 'b', group: 'general' }, { id: 'c', group: 'late-window' }];
  assert.deepEqual(groupMetrics(run, grouped), {
    general: { questions: 2, recall_at_k: 0.333333, mrr: 0.25 },
    'late-window': { questions: 1, recall_at_k: 1, mrr: 1 },
  });
});
