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
import { buildTempVault, calibrate, selectCandidate, windowCandidates } from './sqlite-calibrate.mjs';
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

import { stagesFor as graphStages } from './sqlite-calibrate.mjs';

// Each note has a decoy that holds all its sentences as one unpunctuated run (no held-out
// query of its own), so a query ranks the decoy first and the note behind it only by its link.
function seedDecoys(root, linked = true) {
  const ids = Array.from({ length: 40 }, (_, i) => i);
  // A table row is no sentence; it only makes the note longer than its decoy, so the decoy scores higher.
  const pad = `| ${Array.from({ length: 150 }, (_, n) => `pad${n % 30}`).join(' ')} |`;
  const note = (i) => ({ id: `note-${i}`, title: `Ledger q${letters(i)}x`, text: `${sentencesFor(i).join(' ')}\n${pad}` });
  // Five decoys fill the seed slots, so the note is outside the top five and can only be reached by a link.
  const decoys = [0, 1, 2, 3, 4];
  const decoy = (i, d) => ({ id: `decoy-${i}-${d}`, title: `Decoy q${letters(i)}x`, text: sentencesFor(i).map((s) => s.replace(/\.$/, '')).join(' ') });
  const all = ids.flatMap((i) => [note(i), ...decoys.map((d) => decoy(i, d))]);
  for (const { id, title, text } of all) write(join(root, 'notes', `${id}.md`), `# ${title}\n\n${text}\n`);
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(all.map(({ id, title, text }) => ({ id, path: `notes/${id}.md`, title, summary: text }))));
  write(join(root, '_rag', 'chunks.jsonl'), jsonl(all.map(({ id, text }) => ({ id: `${id}-1`, note_id: id, text }))));
  write(join(root, '_graph', 'nodes.jsonl'), jsonl(all.map(({ id }) => ({ id: `node:${id}`, canonical_name: id, label: 'Note', note_path: `notes/${id}.md` }))));
  write(join(root, '_graph', 'edges.jsonl'), jsonl(linked ? ids.flatMap((i) => decoys.map((d) => ({ id: `e${i}-${d}`, source: `node:decoy-${i}-${d}`, target: `node:note-${i}`, type: 'LINKS' })))
    : [{ id: 'e0', source: 'node:note-0', target: 'node:note-0', type: 'SELF' }]));
  write(join(root, '_knowledge', 'questions.jsonl'), '{}\n');
}

test('graph_expand stage: the fixed candidates come first', () => {
  const stage = graphStages('hash').find(({ name }) => name === 'graph_expand');
  assert.deepEqual(stage.values.slice(0, 4), ['0.1:1', '0.2:1', '0.35:1', '0.2:2']);
});

test('graph_expand: no edge that helps stores no graph_expand key', () => fixture(async (root) => {
  seed(root);
  const result = await calibrate(root, { provider: 'hash' });
  assert.ok(result.rows.some((row) => row.stage === 'graph_expand'));
  assert.ok(!('graph_expand' in result.chosen));
  assert.ok(!('graph_expand' in configOf(root).calibration['hash/local-hash-v1:384']));
}));

test('graph_expand: a vault where the link beats the decoy stores it and search applies it', () => fixture(async (root) => {
  seedDecoys(root, true);
  const result = await calibrate(root, { provider: 'hash' });
  assert.ok(result.chosen.graph_expand, JSON.stringify(result.rows.filter((row) => row.stage === 'graph_expand')));
  assert.equal(configOf(root).calibration['hash/local-hash-v1:384'].graph_expand, result.chosen.graph_expand);
  await buildIndex(root, { provider: 'hash' });
  const search = await searchIndex(root, sentencesFor(3)[1], { provider: 'hash' });
  assert.ok(search.graph_expand, 'search applies the stored setting');
}));