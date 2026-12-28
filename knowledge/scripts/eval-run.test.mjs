import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { generateLatencyVault, groupMetrics } from './eval-run.mjs';
import { buildIndex, collectKnowledge, evalQuestions, searchIndex, textWindows } from './sqlite-knowledge.mjs';
import { validateKnowledge } from './validate-knowledge.mjs';

// No test reaches the public registry or the real ~/.cache.
process.env.npm_config_registry = 'http://127.0.0.1:9';
process.env.HOME = mkdtempSync(join(tmpdir(), 'eval-run-home-'));

// The fixture is frozen: these cases state what it holds. They assert no recall,
// MRR or rank, because retrieval changes are expected to move those.
const VAULT = fileURLToPath(new URL('./fixtures/eval-vault', import.meta.url));
const GROUPS = ['late-window', 'table-or-code', 'invented-synonym', 'general', 'paraphrase', 'multi-note'];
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
  assert.ok(questions.length >= 120, `${questions.length} questions`);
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

test('negatives are at least thirty questions with their own ids', () => {
  assert.ok(negatives.length >= 30, `${negatives.length} negatives`);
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

const SITES = /\b(?:marrowick|pellgate|sandhollow)\b/g;
const anchorsOf = (question) => question.answer_anchors
  ?? (question.answer_anchor ? { [question.required_note_ids[0]]: question.answer_anchor } : {});

test('the question groups are large enough and holdout keeps a floor', async () => {
  const floors = { 'late-window': 30, 'table-or-code': 24, paraphrase: 20, 'multi-note': 18 };
  for (const [group, floor] of Object.entries(floors)) {
    assert.ok(inGroup(group).length >= floor, `${group}: ${inGroup(group).length}`);
  }
  await scratch(async (directory) => {
    const db = join(directory, 'index.sqlite');
    await buildIndex(VAULT, { db, provider: 'hash', embedChars: WINDOW });
    const run = await evalQuestions(VAULT, { db, k: 5 });
    const holdout = run.questions.filter((question) => question.split === 'holdout').length;
    assert.ok(holdout >= 35, `${holdout} holdout questions`);
  });
});

test('at least 40 per cent of the notes are three windows long', () => {
  const long = catalog.filter((record) => textWindows(noteText.get(record.id).replace(/\s+/g, ' '), WINDOW).length >= 3);
  assert.ok(long.length / catalog.length >= 0.4, `${long.length}/${catalog.length}`);
});

test('no body paragraph is repeated and every added long note has a late question', () => {
  const seen = new Map();
  for (const [id, text] of noteText) {
    const body = text.replace(/^```[^\n]*\n[\s\S]*?^```/gm, '').split(/\n\s*\n/)
      .filter((part) => !/^\s*[#|]/.test(part));
    for (const part of body) {
      const key = part.toLowerCase().replace(SITES, '').replace(/\d+/g, '').replace(/\s+/g, ' ').trim();
      if (!key) continue;
      assert.ok(!seen.has(key), `${id} repeats a paragraph of ${seen.get(key)}`);
      seen.set(key, id);
    }
  }
  const families = ['pier-crane', 'ice-plant', 'workboat-engine', 'kelp-line', 'dive-boat', 'packing-line',
    'depuration-tank', 'slipway-cradle', 'fuel-store', 'smokehouse'];
  for (const id of families.flatMap((family) => ['marrowick', 'pellgate', 'sandhollow'].map((site) => `${family}-${site}`))) {
    assert.ok(questions.some((question) => {
      const anchor = anchorsOf(question)[id];
      return anchor && noteText.get(id).indexOf(anchor) >= LATE_OFFSET;
    }), `${id} has no late question`);
  }
});

test('questions are not templates of one another', () => {
  const texts = [...questions, ...negatives].map((item) => item.question.toLowerCase()
    .replace(SITES, '').replace(/\s+/g, ' ').trim());
  assert.equal(new Set(texts).size, texts.length);
  const keys = questions.filter((question) => Object.keys(anchorsOf(question)).length)
    .map((question) => JSON.stringify(Object.entries(anchorsOf(question)).sort()));
  assert.equal(new Set(keys).size, keys.length);
});

test('every anchor is found in its required note and in no other', () => {
  for (const question of questions) {
    for (const [noteId, anchor] of Object.entries(anchorsOf(question))) {
      assert.ok(question.required_note_ids.includes(noteId), `${question.id} ${noteId}`);
      const holders = [...noteText].filter(([, text]) => text.includes(anchor)).map(([id]) => id);
      assert.deepEqual(holders, [noteId], `${question.id}: ${anchor}`);
    }
  }
  for (const question of inGroup('multi-note')) {
    assert.ok(question.required_note_ids.length >= 2, question.id);
    assert.deepEqual(Object.keys(question.answer_anchors ?? {}).sort(), [...question.required_note_ids].sort(), question.id);
  }
});

test('paraphrase questions share few words with the sentence that answers them', () => {
  const stop = new Set(('a an and any are as at be been but by can do doe for from had has have how if in into is it its '
    + 'may must no not of off on one or our out over should so some someone than that the their them then there they '
    + 'this to up us we what when where which while who why will with without you your').split(' '));
  const words = (text) => new Set(text.toLowerCase().replace(SITES, '').match(/[a-z]+/g)
    .filter((word) => !stop.has(word))
    .map((word) => word.replace(/(?:ing|ed|s)$/, ''))
    .filter((word) => word && !stop.has(word)));
  for (const question of inGroup('paraphrase')) {
    const sentences = noteText.get(question.required_note_ids[0]).split(/(?<=[.!?])\s+|\n+/);
    const sentence = sentences.find((item) => item.includes(question.answer_anchor));
    assert.ok(sentence, question.id);
    const answer = words(sentence);
    const shared = [...words(question.question)].filter((word) => answer.has(word));
    assert.ok(shared.length <= 2, `${question.id} shares ${shared.join(', ')}`);
  }
});

test('refreshing a copy of the vault reproduces the committed derived files', () => scratch(async (directory) => {
  const copy = join(directory, 'vault');
  cpSync(VAULT, copy, { recursive: true });
  const derived = ['_knowledge/question-results.jsonl', '_knowledge/coverage.md'];
  for (const path of derived) writeFileSync(join(copy, path), '');
  const script = fileURLToPath(new URL('./fixtures/refresh-eval-results.mjs', import.meta.url));
  await new Promise((done, fail) => execFile(process.execPath, [script, copy], (error) => (error ? fail(error) : done())));
  for (const path of derived) assert.equal(readFileSync(join(copy, path), 'utf8'), read(path), path);
}));

const RUNNER = fileURLToPath(new URL('./eval-run.mjs', import.meta.url));
const KEYS = ['provider', 'model', 'prompt', 'fusion_weights', 'embed_chars', 'vector_path',
  'split', 'vault', 'node', 'platform', 'vault_hash', 'engine_hash', 'load_average'];

// Asynchronous, so a stub server in this process can answer the runner.
const start = (args, env = {}) => new Promise((done) => {
  execFile(process.execPath, [RUNNER, ...args], { env: { ...process.env, ...env } },
    (error, stdout, stderr) => done({ code: error ? error.code : 0, stdout, stderr }));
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
  // The runner's idle connection must outlive the blocking cold passes of a loaded machine.
  server.keepAliveTimeout = 600000;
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
  const result = await outputOf([...hashArgs(join(directory, 'run.json')), '--vector-path', 'js'], { TMPDIR: temporary });

  assert.deepEqual(tree(VAULT), before);
  assert.deepEqual(readdirSync(temporary), []);
  assert.deepEqual(Object.keys(result), ['conditions', 'runs', 'latency_ms', 'negatives', 'index']);
  assert.deepEqual(Object.keys(result.conditions), KEYS);
  assert.equal(result.conditions.vector_path, 'js');
  assert.equal(result.conditions.vault, 'fixture');
  assert.equal(result.conditions.split, 'all');
  assert.equal(result.conditions.embed_chars, WINDOW);
  assert.equal(result.negatives.total, negatives.length);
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

// Hash does not judge, so no negative is flagged either; that is the accepted cost.
test('a hash run judges no question weak', () => scratch(async (directory) => {
  const out = join(directory, 'run.json');
  const { code, stdout, stderr } = await start(hashArgs(out));
  assert.equal(code, 0, stderr);
  const result = JSON.parse(readFileSync(out, 'utf8'));
  for (const k of ['5', '8']) {
    assert.deepEqual(result.runs[k].questions.filter((item) => item.evidence_weak !== false), []);
  }

  const db = join(directory, 'index.sqlite');
  await buildIndex(VAULT, { db, provider: 'hash', embedChars: WINDOW });
  const direct = [];
  for (const { id, question } of negatives) {
    const found = await searchIndex(VAULT, question, { db, limit: 8, lexicalWeight: 0.3 });
    if (found.evidence.weak) direct.push(id);
  }
  assert.deepEqual(result.negatives, { total: negatives.length, weak: 0, weak_ids: [] });
  assert.deepEqual(direct, []);
  assert.ok(stdout.includes(`weak evidence: business 0/${questions.length}, negatives 0/${negatives.length}\n`));
}));

test('a calibrated store is measured as if it had no entry', () => scratch(async (directory) => {
  const copy = join(directory, 'vault');
  cpSync(VAULT, copy, { recursive: true });
  writeFileSync(join(copy, '_knowledge', 'config.json'), JSON.stringify({
    calibration: { 'hash/local-hash-v1:384': { embed_chars: 900, trigram_share: 0.7, span: { weight: 0.8 } } },
  }));
  const args = ['--root', copy, '--provider', 'hash', '--lexical-weight', '0.3', '--out', join(directory, 'run.json')];
  const { conditions, runs } = await outputOf(args);
  assert.equal(conditions.embed_chars, null);
  for (const key of ['span', 'trigram_share', 'calibration']) assert.ok(!(key in runs['8']), key);
}));

test('--vector-path vec0 without the library fails with the reason and writes no file', () => scratch(async (directory) => {
  const out = join(directory, 'run.json');
  const { code, stderr } = await start([...hashArgs(out), '--vector-path', 'vec0'], { KNOWLEDGE_SQLITE_VECTOR: 'off' });
  assert.notEqual(code, 0);
  assert.match(stderr, /sqlite-vector is off/);
  assert.ok(!existsSync(out));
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
    // The 32 evidence probes at index time, one cold process per k, one warming
    // pass that everything else reuses, each negative once, then one new process
    // per one-shot sample.
    assert.equal(seen.queries, 32 + questions.length * 3 + negatives.length + Math.min(30, questions.length));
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

// The cells of every pipe-table row in some output, the delimiter row left out.
const tableRows = (stdout) => stdout.split('\n').filter((line) => line.startsWith('|') && !/^\|[ |-]*$/.test(line))
  .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));
// The engine hash recomputed here: name, byte length and content of each engine module, in name order.
function engineModules() {
  const directory = fileURLToPath(new URL('.', import.meta.url));
  const names = readdirSync(directory)
    .filter((name) => name.startsWith('sqlite-') && name.endsWith('.mjs') && !name.endsWith('.test.mjs'))
    .sort();
  const hash = createHash('sha256');
  for (const name of names) {
    const content = readFileSync(join(directory, name));
    hash.update(`${name}\0${content.length}\0`).update(content);
  }
  return { names, hash: hash.digest('hex') };
}

// recall and MRR of some saved questions, as the table prints them.
const recallOf = (list) => {
  const need = list.flatMap((item) => item.required_notes);
  return (need.filter((note) => note.rank !== null).length / need.length).toFixed(3);
};
const mrrOf = (list) => (list.reduce((sum, item) => sum + (item.first_rank ? 1 / item.first_rank : 0), 0)
  / list.length).toFixed(3);
const pair = (latency) => `${latency.p50.toFixed(1)}/${latency.p95.toFixed(1)}`;

test('a run prints one table whose figures are those of its JSON', () => scratch(async (directory) => {
  const out = join(directory, 'run.json');
  const { code, stdout, stderr } = await start(hashArgs(out));
  assert.equal(code, 0, stderr);
  const result = JSON.parse(readFileSync(out, 'utf8'));
  const [header, ...rows] = tableRows(stdout);
  assert.deepEqual(header, ['split', 'questions', 'recall@5', 'recall@8', 'MRR@8',
    'one-shot p50/p95 ms', 'resident p50/p95 ms', 'index size']);
  assert.deepEqual(rows.map((row) => row[0]), ['all', 'dev', 'holdout']);
  for (const row of rows) {
    const of = (k) => result.runs[k].questions.filter((item) => row[0] === 'all' || item.split === row[0]);
    assert.deepEqual(row.slice(1, 5), [String(of(5).length), recallOf(of(5)), recallOf(of(8)), mrrOf(of(8))]);
  }
  assert.equal(rows[0][2], result.runs['5'].recall_at_k.toFixed(3));
  assert.equal(Number(rows[1][1]) + Number(rows[2][1]), Number(rows[0][1]));
  assert.deepEqual(rows[0].slice(5), [pair(result.latency_ms.one_shot), pair(result.latency_ms.end_to_end),
    `${(result.index.bytes / 1048576).toFixed(2)} MiB`]);
  for (const row of rows.slice(1)) assert.deepEqual(row.slice(5), ['', '', '']);

  assert.ok(stdout.includes(`one-shot samples: ${result.latency_ms.one_shot.samples}\n`));
  assert.equal(result.latency_ms.one_shot.samples, Math.min(30, questions.length));
  assert.ok(result.latency_ms.one_shot.p50 > 0 && result.latency_ms.one_shot.p95 >= result.latency_ms.one_shot.p50);
  assert.ok(result.index.bytes > 0);
  assert.ok(result.index.documents >= catalog.length + chunks.length);
  const engine = engineModules();
  assert.ok(engine.names.includes('sqlite-knowledge.mjs') && engine.names.includes('sqlite-search.mjs'), engine.names.join());
  assert.equal(result.conditions.engine_hash, engine.hash);
  assert.ok(Number.isFinite(result.conditions.load_average));
  const groups = groupMetrics(result.runs['5'], questions);
  for (const [group, metrics] of Object.entries(groups)) {
    assert.ok(stdout.includes(`  ${group}: ${metrics.recall_at_k.toFixed(3)} (${metrics.questions} questions)\n`), group);
  }
}));

test('--split dev prints the dev row alone', () => scratch(async (directory) => {
  const { code, stdout, stderr } = await start([...hashArgs(join(directory, 'run.json')), '--split', 'dev']);
  assert.equal(code, 0, stderr);
  assert.deepEqual(tableRows(stdout).slice(1).map((row) => row[0]), ['dev']);
  assert.ok(tableRows(stdout)[1].slice(5).every(Boolean));
}));

test('vault_hash follows the vault bytes, not its directory, and ungrouped questions get no group block', () => scratch(async (directory) => {
  const [first, copy, note, asked] = ['first', 'copy', 'note', 'asked'].map((name) => join(directory, name));
  generateLatencyVault(first, { windows: 20, seed: 3 });
  for (const to of [copy, note, asked]) cpSync(first, to, { recursive: true });
  appendFileSync(join(note, 'notes/gen-note-00001.md'), 'x');
  appendFileSync(join(asked, '_knowledge/questions.jsonl'), '\n');
  const hashes = [];
  for (const [index, root] of [first, copy, note, asked].entries()) {
    const out = join(directory, `${index}.json`);
    const { code, stdout, stderr } = await start(hashArgs(out, root));
    assert.equal(code, 0, stderr);
    assert.ok(!stdout.includes('by group'));
    const text = readFileSync(out, 'utf8');
    assert.ok(!text.includes(directory));
    hashes.push(JSON.parse(text).conditions.vault_hash);
  }
  assert.match(hashes[0], /^[0-9a-f]{64}$/);
  assert.equal(hashes[1], hashes[0]);
  assert.notEqual(hashes[2], hashes[0]);
  assert.notEqual(hashes[3], hashes[0]);
}));

// A saved result small enough to work out by hand. `ranks` holds the rank of the
// one required note of questions a (dev), b (dev) and c (holdout).
function savedResult(ranks, { conditions = {}, split = 'all', latency, bytes = 4096 } = {}) {
  const items = ['a', 'b', 'c'].map((id, index) => ({
    question_id: id,
    split: id === 'c' ? 'holdout' : 'dev',
    required_notes: [{ note_id: id, rank: ranks[index] }],
    hit: ranks[index] !== null,
    first_rank: ranks[index],
  }));
  const one = (k) => ({ k, split, holdout_ratio: 0.35, questions: items });
  return {
    conditions: { provider: 'hash', embed_chars: 1800, split, vault_hash: 'v1', ...conditions },
    runs: { 5: one(5), 8: one(8) },
    latency_ms: latency ?? { one_shot: { p50: 100, p95: 200 }, end_to_end: { p50: 10, p95: 20 } },
    index: { bytes },
  };
}

async function compareOf(directory, before, after) {
  const paths = [before, after].map((saved, index) => {
    const path = join(directory, `${index}.json`);
    writeFileSync(path, JSON.stringify(saved));
    return path;
  });
  const { code, stdout, stderr } = await start(['compare', ...paths]);
  assert.equal(code, 0, stderr);
  return stdout;
}

test('compare prints hand-computed deltas and the questions that moved', () => scratch(async (directory) => {
  const before = savedResult([1, null, 2]);
  const after = savedResult([1, 4, 2], {
    latency: { one_shot: { p50: 90, p95: 250 }, end_to_end: { p50: 12.5, p95: 20 } },
    bytes: 8192,
  });
  const stdout = await compareOf(directory, before, after);
  assert.deepEqual(tableRows(stdout), [
    ['metric', 'before', 'after', 'delta'],
    ['recall@5 all', '0.667', '1.000', '+0.333'],
    ['recall@5 dev', '0.500', '1.000', '+0.500'],
    ['recall@5 holdout', '1.000', '1.000', '+0.000'],
    ['recall@8 all', '0.667', '1.000', '+0.333'],
    ['recall@8 dev', '0.500', '1.000', '+0.500'],
    ['recall@8 holdout', '1.000', '1.000', '+0.000'],
    ['MRR@8 all', '0.500', '0.583', '+0.083'],
    ['MRR@8 dev', '0.500', '0.625', '+0.125'],
    ['MRR@8 holdout', '0.500', '0.500', '+0.000'],
    ['one-shot p50 ms', '100.0', '90.0', '-10.0'],
    ['one-shot p95 ms', '200.0', '250.0', '+50.0'],
    ['resident p50 ms', '10.0', '12.5', '+2.5'],
    ['resident p95 ms', '20.0', '20.0', '+0.0'],
    ['index bytes', '4096', '8192', '+4096'],
  ]);
  for (const k of [5, 8]) assert.ok(stdout.includes(`k=${k} verdict: improved\n  improved: b\n  regressed: none\n`));

  const back = await compareOf(directory, after, before);
  for (const k of [5, 8]) assert.ok(back.includes(`k=${k} verdict: regressed\n  improved: none\n  regressed: b\n`));

  const same = await compareOf(directory, before, before);
  for (const k of [5, 8]) assert.ok(same.includes(`k=${k} verdict: unchanged\n  improved: none\n  regressed: none\n`));
  assert.ok(!same.includes('differs:'));
}));

test('compare refuses another vault or split and names every other difference', () => scratch(async (directory) => {
  const before = savedResult([1, null, 2]);
  const verdicts = async (after, older = before) => {
    const stdout = await compareOf(directory, older, after);
    return { stdout, k: stdout.split('\n').filter((line) => line.startsWith('k=')) };
  };
  const incomparable = ['k=5 verdict: incomparable', 'k=8 verdict: incomparable'];

  const vault = await verdicts(savedResult([1, null, 2], { conditions: { vault_hash: 'v2' } }));
  assert.deepEqual(vault.k, incomparable);
  assert.match(vault.stdout, /reason: vault_hash differs/);

  const split = await verdicts(savedResult([1, null, 2], { split: 'dev' }));
  assert.deepEqual(split.k, incomparable);
  assert.match(split.stdout, /reason: split differs/);
  assert.match(split.stdout, /differs: split: "all" -> "dev"/);

  const older = savedResult([1, null, 2], { conditions: { vault_hash: undefined } });
  delete older.index;
  delete older.latency_ms.one_shot;
  const missing = await verdicts(before, older);
  assert.deepEqual(missing.k, incomparable);
  assert.match(missing.stdout, /reason: vault_hash missing/);
  const rows = new Map(tableRows(missing.stdout).map(([metric, ...cells]) => [metric, cells]));
  assert.deepEqual(rows.get('index bytes'), ['n/a', '4096', 'n/a']);
  assert.deepEqual(rows.get('one-shot p50 ms'), ['n/a', '100.0', 'n/a']);

  const window = await verdicts(savedResult([1, null, 2], { conditions: { embed_chars: 900, engine_hash: 'e2' } }));
  assert.deepEqual(window.k, ['k=5 verdict: unchanged', 'k=8 verdict: unchanged']);
  assert.match(window.stdout, /differs: embed_chars: 1800 -> 900/);
  assert.match(window.stdout, /differs: engine_hash: n\/a -> "e2"/);
}));

test('compare fails on a malformed or missing file and on wrong arguments', () => scratch(async (directory) => {
  const good = join(directory, 'good.json');
  const broken = join(directory, 'broken.json');
  const empty = join(directory, 'empty.json');
  writeFileSync(good, JSON.stringify(savedResult([1, null, 2])));
  writeFileSync(broken, '{');
  writeFileSync(empty, '{}');
  const cases = [
    [[good, broken], /broken\.json/],
    [[empty, good], /empty\.json/],
    [[good, join(directory, 'absent.json')], /absent\.json/],
    [[good], /two result files/],
    [[good, good, good], /two result files/],
  ];
  for (const [args, message] of cases) {
    const { code, stderr } = await start(['compare', ...args]);
    assert.notEqual(code, 0, args.join(' '));
    assert.match(stderr, message);
  }
}));

test('two real hash runs compare as unchanged with no quality delta', () => scratch(async (directory) => {
  const paths = ['a', 'b'].map((name) => join(directory, `${name}.json`));
  for (const path of paths) await outputOf(hashArgs(path));
  const { code, stdout, stderr } = await start(['compare', ...paths]);
  assert.equal(code, 0, stderr);
  for (const k of [5, 8]) assert.ok(stdout.split('\n').includes(`k=${k} verdict: unchanged`));
  const quality = tableRows(stdout).filter(([metric]) => /^(recall|MRR)/.test(metric));
  assert.equal(quality.length, 9);
  assert.ok(quality.every((row) => row[3] === '+0.000'));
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
