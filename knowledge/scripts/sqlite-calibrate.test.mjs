import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { after } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { fixture, jsonl, write } from './fixtures/engine-kit.mjs';
import {
  buildTempVault, calibrate, calibrateAndIndex, formatTable, selectCandidate, selectGraphCandidate, windowCandidates,
} from './sqlite-calibrate.mjs';
import { modelContextTokens } from './sqlite-embed.mjs';
import { buildIndex, searchIndex } from './sqlite-knowledge.mjs';

// A private temp directory, so a calibrate directory left behind is visible.
process.env.TMPDIR = mkdtempSync(join(realpathSync(process.env.TMPDIR || '/tmp'), 'calibrate-test-'));
after(() => rmSync(process.env.TMPDIR, { recursive: true, force: true }));
const leftovers = () => readdirSync(process.env.TMPDIR).filter((name) => name.startsWith('knowledge-calibrate-'));

const NOTES = 44;
const FILLER = [
  'harbour tide ledger records every mooring before dawn',
  'winter crews mend torn netting inside dry sheds',
  'spare anchors rest beside coiled chain near stairs',
  'quiet mornings suit careful counting of hanging socks',
  'storm warnings send small boats back toward shelter',
];
const letters = (i) => `${'abcdefghij'[Math.floor(i / 10)]}${'abcdefghij'[i % 10]}`;
const tags = (i) => `q${letters(i)}x w${letters(i)}z`;
const sentencesFor = (i) => FILLER.map((words) => `${tags(i)} ${words}.`);

function seed(root, count = NOTES) {
  const notes = Array.from({ length: count }, (_, i) => ({ id: `note-${i}`, i, sentences: sentencesFor(i) }));
  for (const { id, i, sentences } of notes) {
    write(join(root, 'notes', `${id}.md`), `# Ledger q${letters(i)}x\n\n${sentences.join(' ')}\n`);
  }
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(notes.map(({ id, i, sentences }) => (
    { id, path: `notes/${id}.md`, title: `Ledger q${letters(i)}x`, summary: sentences.join(' ') }))));
  write(join(root, '_rag', 'chunks.jsonl'), jsonl(notes.map(({ id, sentences }) => (
    { id: `${id}-1`, note_id: id, text: sentences.join('\n') }))));
  write(join(root, '_graph', 'nodes.jsonl'), jsonl([{ id: 'n0', canonical_name: 'Ledger', description: sentencesFor(0).join(' ') }]));
  write(join(root, '_graph', 'edges.jsonl'), jsonl([{ source: 'n0', target: 'n0', type: 'SELF' }]));
  write(join(root, '_knowledge', 'questions.jsonl'), jsonl([{ id: 'q1', question: tags(1), note_ids: ['note-1'] }]));
  write(join(root, '_knowledge', 'question-results.jsonl'), '{}\n');
  write(join(root, '_graph', 'question-reachability.jsonl'), '{}\n');
}

const files = (root) => readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((item) => item.isFile())
  .map((item) => relative(root, join(item.parentPath, item.name)))
  .sort();
const digest = (root, paths) => paths.map((path) => `${path} ${createHash('sha256').update(readFileSync(join(root, path))).digest('hex')}`);
const configOf = (root) => JSON.parse(readFileSync(join(root, '_knowledge', 'config.json'), 'utf8'));
const comparable = ({ rows, chosen, queries }) => ({ rows, chosen, queries });

test('the temporary vault holds the allow-listed files without the held-out sentences', () => fixture(async (base) => {
  const root = join(base, 'live');
  const vault = join(base, 'vault');
  seed(root);
  const queries = buildTempVault(root, vault);
  assert.equal(queries.length, NOTES);
  assert.deepEqual(files(vault), [
    '_graph/edges.jsonl', '_graph/nodes.jsonl', '_knowledge/catalog.jsonl', '_rag/chunks.jsonl',
    ...Array.from({ length: NOTES }, (_, i) => `notes/note-${i}.md`),
  ].sort());
  const everything = files(vault).map((path) => readFileSync(join(vault, path), 'utf8')).join('\n');
  const held = queries.flatMap((query) => query.sentences);
  for (const query of queries) assert.equal(new Set(query.sentences.map((item) => item.full)).size, 3);
  for (const { full, low } of held) {
    assert.ok(!everything.includes(full), full);
    assert.ok(low.split(' ').length < full.split(' ').length);
  }
  // Two of the five sentences stay, so the note can still be found.
  assert.equal(readFileSync(join(vault, 'notes', 'note-0.md'), 'utf8').match(/qaax waaz/g).length, 2);
  await buildIndex(vault, { provider: 'hash', db: join(base, 'temp.sqlite') });
  const db = new DatabaseSync(join(base, 'temp.sqlite'), { readOnly: true });
  try {
    for (const { full } of held) {
      const phrase = `"${full.replace(/\.$/, '')}"`;
      assert.equal(db.prepare('SELECT count(*) AS n FROM documents_fts WHERE documents_fts MATCH ?').get(phrase).n, 0, phrase);
    }
  } finally {
    db.close();
  }
}));

test('hash: repeatable, reads no question set, keeps the defaults without gain, leaves the store alone', () => fixture(async (root) => {
  seed(root);
  await buildIndex(root, { provider: 'hash' });
  write(join(root, '_knowledge', 'config.json'), JSON.stringify({
    notes_dir: 'notes',
    calibration: { 'ollama/other': { lexical_weight: 0.1 }, 'hash/local-hash-v1:384': { lexical_weight: 0.3 } },
  }));
  const watched = files(root).filter((path) => path.startsWith('notes/') || path.endsWith('knowledge.sqlite'));
  const before = digest(root, watched);

  const first = await calibrate(root, { provider: 'hash' });
  assert.deepEqual(first.chosen, {});
  assert.equal(first.reindex_needed, false);
  assert.equal(first.queries, NOTES);
  assert.deepEqual(digest(root, watched), before);
  assert.deepEqual(leftovers(), []);
  const config = configOf(root);
  assert.equal(config.notes_dir, 'notes');
  assert.deepEqual(config.calibration['ollama/other'], { lexical_weight: 0.1 });
  // The older entry is replaced, and an entry without values behaves as none.
  assert.deepEqual(Object.keys(config.calibration['hash/local-hash-v1:384']), ['measured']);
  const search = await searchIndex(root, tags(3));
  assert.equal(search.calibration, undefined);
  assert.equal(search.fusion_weights.lexical, first.default.lexical_weight);

  write(join(root, '_knowledge', 'questions.jsonl'), 'not json {');
  const garbage = await calibrate(root, { provider: 'hash' });
  rmSync(join(root, '_knowledge', 'questions.jsonl'));
  const missing = await calibrate(root, { provider: 'hash' });
  assert.deepEqual(comparable(garbage), comparable(first));
  assert.deepEqual(comparable(missing), comparable(first));
}));

test('refusals and errors write nothing and leave no temporary directory', () => fixture(async (base) => {
  const few = join(base, 'few');
  seed(few, 39);
  const result = await calibrate(few, { provider: 'hash' });
  assert.equal(result.saved, false);
  assert.match(result.reason, /39 notes .* 40 are needed/);
  assert.ok(!files(few).includes('_knowledge/config.json'));

  const root = join(base, 'root');
  seed(root);
  const config = join(root, '_knowledge', 'config.json');
  for (const broken of ['{ nope', '[1]']) {
    write(config, broken);
    await assert.rejects(calibrate(root, { provider: 'hash' }), /config\.json/);
    assert.equal(readFileSync(config, 'utf8'), broken);
  }
  write(config, JSON.stringify({ storage: { backend: 'pgvector' } }));
  await assert.rejects(calibrate(root, { provider: 'hash' }), /sqlite backend only.*pgvector/);
  write(config, '{}');
  await assert.rejects(calibrate(root, { provider: 'ollama', model: 'e5:fake', ollamaUrl: 'http://127.0.0.1:9' }));
  assert.equal(readFileSync(config, 'utf8'), '{}');
  assert.deepEqual(leftovers(), []);
}));

test('saving keeps the mode and a symlink of config.json, and leaves no draft when it fails', (t) => fixture(async (base) => {
  const root = join(base, 'root');
  seed(root);
  const config = join(root, '_knowledge', 'config.json');
  const real = join(base, 'private.json');
  write(real, '{"embed":{"api_key":"secret"}}');
  chmodSync(real, 0o600);
  symlinkSync(real, config);

  const drafts = [];
  const rename = fs.renameSync;
  const failing = t.mock.method(fs, 'renameSync', (from, to) => {
    if (!from.endsWith('.tmp')) return rename(from, to);
    drafts.push({ from, mode: fs.statSync(from).mode & 0o777 });
    throw new Error('rename refused');
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(calibrate(root, { provider: 'hash' }), /rename refused/);
  } finally {
    failing.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(drafts.map(({ mode }) => mode), [0o600]);
  assert.ok(!fs.existsSync(drafts[0].from), 'the draft can hold the key');

  await calibrate(root, { provider: 'hash' });
  assert.ok(lstatSync(config).isSymbolicLink());
  assert.equal(statSync(real).mode & 0o777, 0o600);
  assert.equal(configOf(root).embed.api_key, 'secret');
  assert.ok(configOf(root).calibration['hash/local-hash-v1:384']);
}));

test("a catalog path that climbs out with '../' still writes only into the copy", () => fixture(async (base) => {
  const root = join(base, 'live');
  seed(root);
  // Resolves to the live note from the store and from any directory below it.
  const climbing = `${'../'.repeat(40)}${join(realpathSync(root), 'notes', 'note-0.md').slice(1)}`;
  const catalog = join(root, '_knowledge', 'catalog.jsonl');
  write(catalog, readFileSync(catalog, 'utf8').replace('"notes/note-0.md"', JSON.stringify(climbing)));
  const before = digest(root, files(root));
  const vault = join(base, 'vault');
  const queries = buildTempVault(realpathSync(root), vault);
  assert.deepEqual(digest(root, files(root)), before);
  const copy = readFileSync(join(vault, 'notes', 'note-0.md'), 'utf8');
  for (const { full } of queries.find((query) => query.id === 'note-0').sentences) assert.ok(!copy.includes(full));
}));

test('the reindex command carries dimensions that are not the default', () => fixture(async (root) => {
  seed(root);
  const result = await calibrate(root, { provider: 'hash', dimensions: 128 });
  assert.equal(result.key, 'hash/local-hash-v1:128');
  assert.match(result.reindex_command, / --provider hash --dimensions 128$/);
  const plain = await calibrate(root, { provider: 'hash' });
  assert.match(plain.reindex_command, / --provider hash$/);
}));

test('an interrupted run removes its temporary copy and still dies of the signal', () => fixture(async (root) => {
  seed(root);
  const cli = fileURLToPath(new URL('./sqlite-knowledge.mjs', import.meta.url));
  for (const signal of ['SIGINT', 'SIGTERM']) {
    const child = spawn(process.execPath, ['--no-warnings', cli, 'calibrate', '--root', root, '--provider', 'hash'], { stdio: 'ignore' });
    const exit = new Promise((done) => child.on('exit', (code, killedBy) => done(killedBy)));
    while (!leftovers().length && child.exitCode === null) await setTimeout(5);
    await setTimeout(100);
    child.kill(signal);
    assert.equal(await exit, signal);
    assert.deepEqual(leftovers(), []);
  }
}));

// A stand-in for ollama. 'near' puts a query next to its own note; 'far' puts it
// next to another note and furthest from its own, so only its words find it.
async function fakeOllama(state) {
  const vectorFor = (text) => {
    const vector = new Array(NOTES + 1).fill(0);
    vector[NOTES] = 0.001;
    const found = /q([a-j])([a-j])x/.exec(text);
    if (!found) return vector;
    const note = 'abcdefghij'.indexOf(found[1]) * 10 + 'abcdefghij'.indexOf(found[2]);
    if (!text.startsWith('query: ') || state.mode === 'near') vector[note] = 1;
    else {
      vector[(note + 1) % NOTES] = 1;
      vector[note] = -1;
    }
    return vector;
  };
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const show = request.url === '/api/show';
      const status = show && !state.show ? 404 : 200;
      response.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
      response.end(JSON.stringify(show ? state.show : { embeddings: JSON.parse(body).input.map(vectorFor) }));
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => server.close(done)) };
}

test('a lexical weight that wins on held-out queries is saved and then used by search', () => fixture(async (root) => {
  const state = { mode: 'far', show: null };
  const server = await fakeOllama(state);
  const options = { provider: 'ollama', model: 'e5:fake', ollamaUrl: server.url };
  try {
    seed(root);
    await buildIndex(root, options);
    const result = await calibrate(root, options);
    assert.ok(result.chosen.lexical_weight > 0.3, JSON.stringify(result.chosen));
    assert.equal(configOf(root).calibration['ollama/e5:fake'].lexical_weight, result.chosen.lexical_weight);
    assert.ok(!result.rows.some((row) => row.stage === 'embed_chars'), 'a failed lookup skips the window stage');
    assert.equal(result.reindex_needed, false);
    const search = await searchIndex(root, tags(3), options);
    assert.deepEqual(search.calibration, { key: 'ollama/e5:fake', applied: true });
    assert.equal(search.fusion_weights.lexical, result.chosen.lexical_weight);

    state.mode = 'near';
    state.show = { parameters: null, model_info: { 'fake.context_length': 300 } };
    rmSync(join(root, '.knowledge'), { recursive: true });
    const near = await calibrate(root, options);
    assert.ok(!(near.chosen.lexical_weight > 0.3), JSON.stringify(near.chosen));
    assert.ok(near.rows.some((row) => row.stage === 'embed_chars' && row.candidate === 264));
    assert.equal(near.reindex_needed, true);
    assert.match(near.reindex_command, /sqlite-knowledge\.mjs" index --root .* --provider ollama --model e5:fake --ollama-url "http:\/\/127\.0\.0\.1:\d+"$/);
    assert.match(near.reindex_note, /keeps the defaults/);
    assert.ok(!files(root).includes('.knowledge/knowledge.sqlite'), 'calibrate does not reindex');

    write(join(root, '_knowledge', 'config.json'), JSON.stringify({ calibration: { 'ollama/e5:fake': { embed_chars: 200 } } }));
    assert.equal((await buildIndex(root, options)).embedding_context_chars, 200);
  } finally {
    await server.close();
  }
}));

test('the window cap is the smaller of the loaded and trained context', async () => {
  const state = { show: null };
  const server = await fakeOllama(state);
  const tokens = () => modelContextTokens('ollama', 'some-model', { ollamaUrl: server.url });
  try {
    state.show = { parameters: 'temperature 1\nnum_ctx                        2048', model_info: { 'a.context_length': 8192 } };
    assert.equal(await tokens(), 2048);
    state.show = { parameters: null, model_info: { 'a.context_length': 32768 } };
    assert.equal(await tokens(), 32768);
    state.show = null;
    assert.equal(await tokens(), null);
  } finally {
    await server.close();
  }
  assert.equal(await modelContextTokens('hash', 'local-hash-v1:384'), null);
  assert.equal(await modelContextTokens('openai', 'intfloat/multilingual-e5-base'), 512);
});

test('window candidates drop near copies and windows that change nothing', () => {
  assert.deepEqual(windowCandidates(1800, 2048, 4000), [901, 450]);
  assert.deepEqual(windowCandidates(0, 32768, 4000), [2000, 1000]);
  assert.deepEqual(windowCandidates(0, 2048, 4000), [1802, 901, 450]);
  assert.deepEqual(windowCandidates(1800, 2048, 500), [250]);
  assert.deepEqual(windowCandidates(0, null, 4000), []);
});

// Sixty notes, alternating halves; a list gives each note's rank in both views.
const halves = Array.from({ length: 60 }, (_, note) => (note % 2 ? 'B' : 'A'));
const ranks = (of, sentences = 1) => halves.map((_, note) => (
  { full: Array(sentences).fill(of(note)), low: Array(sentences).fill(of(note)), title: 1 }));
const chosenOf = (incumbent, ...candidates) => selectCandidate({ halves, incumbent, candidates }).chosen;

test('selection: a clear winner replaces the incumbent', () => {
  assert.equal(chosenOf(ranks(() => 4), ranks(() => 3), ranks(() => 1)), 1);
});

test('selection: a winner on one half only is refused', () => {
  assert.equal(chosenOf(ranks(() => 4), ranks((note) => (note % 2 ? 6 : 1))), null);
});

test('selection: a higher MRR with fewer found at 8 is refused', () => {
  assert.equal(chosenOf(ranks(() => 4), ranks((note) => (note < 2 ? null : 1))), null);
});

test('selection: all equal keeps the default', () => {
  assert.equal(chosenOf(ranks(() => 2), ranks(() => 2), ranks(() => 2)), null);
});

test('selection: more sentences of one note do not inflate t', () => {
  const of = (note) => (note % 5 ? 3 : 5);
  const run = (sentences) => selectCandidate({ halves, incumbent: ranks(() => 4, sentences), candidates: [ranks(of, sentences)] });
  assert.ok(Number.isFinite(run(1).t) && run(1).t > 0);
  assert.ok(Math.abs(run(3).t - run(1).t) < 1e-9, `${run(3).t} ${run(1).t}`);
});

test('selection: a note is scored by the mean over its sentences', () => {
  const note = (full) => halves.map(() => ({ full, low: full, title: 1 }));
  const { means } = selectCandidate({ halves, incumbent: note([null, null, null]), candidates: [note([1, 2, null])] });
  assert.equal(means[0].all, 0.5);
});

// --- the graph_expand stage ---------------------------------------------------

const GRAPH_KEY = 'ollama/e5:fake';
// Note i (even) links to note i + 1: 22 pairs. `edges` 19 is one under the minimum.
function seedGraph(root, edges = NOTES / 2) {
  seed(root);
  write(join(root, '_graph', 'nodes.jsonl'), jsonl(Array.from({ length: NOTES }, (_, i) => (
    { id: `note-${i}`, canonical_name: `Node ${i}`, label: 'Note' }))));
  write(join(root, '_graph', 'edges.jsonl'), jsonl(Array.from({ length: edges }, (_, i) => (
    { source: `note-${2 * i}`, target: `note-${(2 * i) + 1}`, type: 'links' }))));
  // Meaning only: the second answer of a pair query cannot be found by words.
  write(join(root, '_knowledge', 'config.json'), JSON.stringify({ calibration: { [GRAPH_KEY]: { lexical_weight: 0 } } }));
}

// A stand-in for ollama. A one-note query is that note and much noise, so its
// gate stays shut. A two-note query puts the first note ahead of seven decoys
// and the second note: ninth with `far`, second with `near`.
async function graphOllama(state = { mode: 'far' }) {
  const NOISE = NOTES;
  const UNTAGGED = NOTES + 1;
  const vectorFor = (text) => {
    const vector = new Array(NOTES + 2).fill(0);
    const tagged = [...new Set([...text.matchAll(/q([a-j])([a-j])x/g)]
      .map(([, a, b]) => ('abcdefghij'.indexOf(a) * 10) + 'abcdefghij'.indexOf(b)))];
    const [first, second] = tagged;
    if (first === undefined) vector[UNTAGGED] = 1;
    else vector[first] = 1;
    if (!text.startsWith('query: ')) return vector;
    if (second === undefined) vector[NOISE] = 5;
    else {
      vector[second] = state.mode === 'near' ? 0.95 : 0.8;
      for (let k = 0, decoys = 0; decoys < 7; k += 1) {
        const decoy = (first + 10 + k) % NOTES;
        if (decoy === first || decoy === second) continue;
        vector[decoy] = 0.9;
        decoys += 1;
      }
    }
    return vector;
  };
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const show = request.url === '/api/show';
      response.writeHead(show ? 404 : 200, { 'content-type': 'application/json', connection: 'close' });
      response.end(JSON.stringify(show ? null : { embeddings: JSON.parse(body).input.map(vectorFor) }));
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    options: { provider: 'ollama', model: 'e5:fake', ollamaUrl: url },
    close: () => new Promise((done) => server.close(done)),
  };
}
const withGraphOllama = async (run) => {
  const state = { mode: 'far' };
  const server = await graphOllama(state);
  try {
    await run(server.options, state);
  } finally {
    await server.close();
  }
};
const entryOf = (root, key = GRAPH_KEY) => configOf(root).calibration[key];
// engine-kit turns calibrate-before-index off; these tests are about it.
async function indexing(root, options) {
  process.env.KNOWLEDGE_CALIBRATE = '';
  try {
    return await calibrateAndIndex(root, options);
  } finally {
    process.env.KNOWLEDGE_CALIBRATE = 'off';
  }
}
const graphRows = (result) => result.rows.filter((row) => row.stage === 'graph_expand');

test('graph_expand: a link that helps is saved as an object, and search then applies it', () => fixture((root) => (
  withGraphOllama(async (options) => {
    seedGraph(root);
    const result = await calibrate(root, { ...options, stages: 'graph_expand' });
    assert.deepEqual(result.graph_expand, { pairs: 22 });
    assert.deepEqual([...new Set(result.rows.map((row) => row.stage))], ['graph_expand']);
    assert.equal(graphRows(result).length, 11, 'off and ten candidates');
    const saved = entryOf(root).graph_expand;
    assert.deepEqual(Object.keys(saved).sort(), ['gap', 'hops', 'merge', 'min_cos', 'mode']);
    assert.equal(saved.mode, 'auto');
    assert.equal(saved.merge, 'slots', 'beat cannot place a note that is weaker than the decoy it would replace');
    assert.deepEqual(result.chosen, { graph_expand: saved });
    const winner = graphRows(result).find((row) => row.chosen);
    assert.ok(winner.pair_recall > graphRows(result)[0].pair_recall);

    await buildIndex(root, options);
    const found = await searchIndex(root, `${tags(0)} ${tags(1)}`, options);
    assert.equal(found.graph_expand.mode, 'auto');
    assert.deepEqual(found.graph_expand.placed_ids, ['note-1']);
  }))));

test('graph_expand: the list is five for hash and merges are slots only', () => fixture(async (root) => {
  seed(root);
  write(join(root, '_graph', 'nodes.jsonl'), jsonl(Array.from({ length: NOTES }, (_, i) => (
    { id: `note-${i}`, canonical_name: `Node ${i}`, label: 'Note' }))));
  write(join(root, '_graph', 'edges.jsonl'), jsonl(Array.from({ length: NOTES / 2 }, (_, i) => (
    { source: `note-${2 * i}`, target: `note-${(2 * i) + 1}`, type: 'links' }))));
  const result = await calibrate(root, { provider: 'hash', stages: ['graph_expand'] });
  const candidates = graphRows(result).slice(1).map((row) => row.candidate);
  assert.equal(candidates.length, 5);
  assert.deepEqual([...new Set(candidates.map((value) => value.merge))], ['slots']);
  assert.deepEqual(candidates.map(({ gap, hops }) => `${gap}/${hops}`).sort(), ['0.05/1', '0.1/1', '0.1/1', '0.1/1', '0.1/2']);
  const cosines = candidates.map((value) => value.min_cos);
  assert.deepEqual(cosines, [...cosines].sort((a, b) => b - a), 'ties go to the higher threshold');
}));

test('graph_expand: no gain writes no key and removes an old one', () => fixture((root) => (
  withGraphOllama(async (options, state) => {
    state.mode = 'near';
    seedGraph(root);
    const config = configOf(root);
    config.calibration[GRAPH_KEY].graph_expand = { mode: 'auto', min_cos: 0.5 };
    write(join(root, '_knowledge', 'config.json'), JSON.stringify(config));
    const result = await calibrate(root, { ...options, stages: 'graph_expand' });
    assert.deepEqual(result.chosen, {});
    assert.equal(entryOf(root).graph_expand, undefined);
    assert.equal(entryOf(root).lexical_weight, 0);
    assert.ok(graphRows(result)[0].chosen);
  }))));

test('graph_expand: under 20 pairs the stage is skipped with a reason', () => fixture((root) => (
  withGraphOllama(async (options) => {
    seedGraph(root, 19);
    const result = await calibrate(root, { ...options, stages: 'graph_expand' });
    assert.equal(result.graph_expand.pairs, 19);
    assert.match(result.graph_expand.reason, /20/);
    assert.deepEqual(graphRows(result), []);
    assert.equal(entryOf(root).graph_expand, undefined);
    assert.match(formatTable(result), /graph_expand: .*19/);
  }))));

test('a partial run on a fresh store leaves the full calibration still to run', () => fixture((root) => (
  withGraphOllama(async (options) => {
    seedGraph(root);
    rmSync(join(root, '_knowledge', 'config.json'));
    await calibrate(root, { ...options, stages: 'graph_expand' });
    const partial = entryOf(root);
    assert.equal(partial.measured, undefined);
    assert.deepEqual(partial.partial.stages, ['graph_expand']);

    const again = await calibrate(root, { ...options, stages: 'graph_expand' });
    assert.ok(again.saved);
    const built = await indexing(root, options);
    assert.deepEqual(built.auto_calibration, { key: GRAPH_KEY, saved: true });
    assert.equal(entryOf(root).partial, undefined);
    assert.ok(entryOf(root).measured);
    assert.equal((await indexing(root, options)).auto_calibration, undefined);
  }))));

test('a partial run keeps the full calibration, its measured block and its other keys', () => fixture((root) => (
  withGraphOllama(async (options) => {
    seedGraph(root);
    const measured = { at: 'earlier', queries: 1 };
    write(join(root, '_knowledge', 'config.json'), JSON.stringify({ calibration: {
      [GRAPH_KEY]: { lexical_weight: 0, trigram_share: 0.5, dedup_cos: 0.98, measured },
    } }));
    await calibrate(root, { ...options, stages: 'graph_expand' });
    const entry = entryOf(root);
    assert.deepEqual(entry.measured, measured);
    assert.equal(entry.lexical_weight, 0);
    assert.equal(entry.trigram_share, 0.5);
    assert.equal(entry.dedup_cos, 0.98);
    assert.ok(entry.graph_expand);
    assert.equal(entry.partial.uncalibrated, false);
    assert.equal((await indexing(root, options)).auto_calibration, undefined);
  }))));

test('a partial run that changes the first pass drops the graph_expand measured on the old one', () => fixture(async (root) => {
  const state = { mode: 'near', show: null };
  const server = await fakeOllama(state);
  const options = { provider: 'ollama', model: 'e5:fake', ollamaUrl: server.url };
  const stored = { mode: 'auto', min_cos: 0.5 };
  try {
    seed(root);
    write(join(root, '_knowledge', 'config.json'), JSON.stringify({ calibration: {
      'ollama/e5:fake': { lexical_weight: 0.1, graph_expand: stored },
    } }));
    const same = await calibrate(root, { ...options, stages: 'lexical_weight' });
    assert.deepEqual(entryOf(root, 'ollama/e5:fake').graph_expand, stored, 'the first pass did not change');
    assert.equal(same.graph_expand, undefined);

    state.mode = 'far';
    const moved = await calibrate(root, { ...options, stages: 'lexical_weight' });
    assert.notEqual(entryOf(root, 'ollama/e5:fake').lexical_weight, 0.1);
    assert.equal(entryOf(root, 'ollama/e5:fake').graph_expand, undefined);
    assert.match(moved.graph_expand.reason, /--stages graph_expand/);
  } finally {
    await server.close();
  }
}));

test('an unknown stage name is refused before anything runs',() => fixture(async (root) => {
  seed(root);
  await assert.rejects(calibrate(root, { provider: 'hash', stages: 'graph_expand,spam' }), /unknown calibrate stage "spam".*graph_expand/);
  await assert.rejects(calibrate(root, { provider: 'hash', stages: '' }), /stage/);
  assert.ok(!files(root).includes('_knowledge/config.json'));
  assert.deepEqual(leftovers(), []);
}));

test('nodes of sampled notes are kept first when nodes are sampled', () => fixture(async (base) => {
  const root = join(base, 'live');
  seed(root);
  const concepts = Array.from({ length: 800 }, (_, i) => ({ id: `concept-${i}`, canonical_name: `Concept ${i}` }));
  const own = Array.from({ length: NOTES }, (_, i) => (i % 2
    ? { id: `note-${i}`, canonical_name: `Node ${i}` }
    : { id: `by-path-${i}`, canonical_name: `Node ${i}`, note_path: `notes/note-${i}.md` }));
  write(join(root, '_graph', 'nodes.jsonl'), jsonl([...concepts, ...own]));
  const vault = join(base, 'vault');
  buildTempVault(root, vault);
  const kept = readFileSync(join(vault, '_graph', 'nodes.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line).id);
  assert.equal(kept.length, 400);
  for (const { id } of own) assert.ok(kept.includes(id), id);
}));

// Per-note ranks of the single-answer queries, and one score per pair.
const singles = (of, title = () => 1) => halves.map((_, note) => (
  { full: [of(note)], low: [of(note)], title: title(note) }));
const scores = (value) => halves.map(() => value);
const chosenGraph = (...candidates) => selectGraphCandidate({
  halves, incumbent: { singles: singles(() => 2), pairs: scores(0.5) }, candidates,
}).chosen;

test('graph selection: the bigger pair gain that loses one single answer gives way to the smaller one', () => {
  const safe = { singles: singles(() => 2), pairs: scores(0.75) };
  const lossy = (of, title) => ({ singles: singles(of, title), pairs: scores(1) });
  const one = (value) => (note) => (note ? 2 : value);
  assert.equal(chosenGraph(lossy(() => 2), safe), 0, 'the bigger gain wins when it loses nothing');
  for (const [name, candidate] of [
    ['MRR@8', lossy(one(3))],
    ['found@5', lossy(one(6))],
    ['found@8', lossy(one(null))],
    ['title found@8', lossy(() => 2, (note) => (note ? 1 : null))],
  ]) {
    assert.equal(chosenGraph(candidate, safe), 1, name);
    assert.equal(chosenGraph(candidate), null, name);
  }
});

test('graph selection: a gain on one half only is refused', () => {
  const half = { singles: singles(() => 2), pairs: halves.map((side) => (side === 'A' ? 1 : 0.25)) };
  assert.equal(chosenGraph(half), null);
});

test('the CLI prints a table, or the same rows as JSON',() => fixture(async (root) => {
  seed(root);
  const cli = fileURLToPath(new URL('./sqlite-knowledge.mjs', import.meta.url));
  const run = (...args) => execFileSync(process.execPath, ['--no-warnings', cli, 'calibrate', '--root', root, '--provider', 'hash', ...args], { encoding: 'utf8' });
  mkdirSync(join(root, '.knowledge'));
  const table = run();
  assert.match(table, /^hash\/local-hash-v1:384: 44 query notes, 132 held-out sentences/);
  assert.match(table, /stage +candidate +both @5\/@8\/MRR/);
  const json = JSON.parse(run('--json'));
  assert.equal(table.split('\n').filter((line) => /^(lexical_weight|trigram_share|span|graph_expand) /.test(line)).length, json.rows.length);
  assert.ok(json.elapsed_ms.total > 0 && 'span' in json.elapsed_ms.stages);
  assert.equal(json.reindex_needed, true);
}));

test('index calibrates first only when the store has no entry for its model', () => fixture(async (root) => {
  seed(root);
  const cli = fileURLToPath(new URL('./sqlite-knowledge.mjs', import.meta.url));
  const index = (value) => JSON.parse(execFileSync(process.execPath, ['--no-warnings', cli, 'index', '--root', root, '--provider', 'hash'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, KNOWLEDGE_CALIBRATE: value } }));
  const config = join(root, '_knowledge', 'config.json');

  assert.equal(index('off').auto_calibration, undefined);
  assert.equal(fs.existsSync(config), false);

  const first = index('');
  assert.deepEqual(first.auto_calibration, { key: 'hash/local-hash-v1:384', saved: true });
  const saved = readFileSync(config, 'utf8');
  assert.ok(configOf(root).calibration['hash/local-hash-v1:384'].measured);

  assert.equal(index('').auto_calibration, undefined);
  assert.equal(readFileSync(config, 'utf8'), saved);
  assert.deepEqual(leftovers(), []);

  // A hand-written dedup threshold alone is not a calibration, and survives one.
  write(config, JSON.stringify({ calibration: { 'hash/local-hash-v1:384': { dedup_cos: 0.98 } } }));
  assert.deepEqual(index('').auto_calibration, { key: 'hash/local-hash-v1:384', saved: true });
  const entry = configOf(root).calibration['hash/local-hash-v1:384'];
  assert.equal(entry.dedup_cos, 0.98);
  assert.ok(entry.measured);
}));
