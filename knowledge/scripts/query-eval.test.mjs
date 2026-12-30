import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { writeAssocVault } from './fixtures/assoc-vault.mjs';
import {
  appendNeighbors, applyOrder, collectNeighbors, computeMetrics, decomposeQueries, expansionStats, gateOpen, rrfFuse, splitMetrics,
} from './query-eval.mjs';
import { buildIndex, evalQuestions } from './sqlite-knowledge.mjs';

const SCRIPT = fileURLToPath(new URL('./query-eval.mjs', import.meta.url));
const VAULT = fileURLToPath(new URL('./fixtures/eval-vault', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'query-eval-test-'));

// Stub claude: logs one line per call, answers by the schema it was given.
const STUB = join(work, 'stub-claude.mjs');
const LOG = join(work, 'calls.log');
writeFileSync(STUB, `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(process.env.STUB_LOG, 'call\\n');
const prompt = args[args.indexOf('-p') + 1];
const schema = args[args.indexOf('--json-schema') + 1];
let structured;
if (schema.includes('paraphrases')) structured = { paraphrases: ['storage notes', 'crew rules'] };
else if (schema.includes('passage')) structured = { passage: 'storage rules for the crew' };
else if (schema.includes('subquestions')) structured = { subquestions: ['storage rules', 'crew rules'] };
else if (!schema.includes('order')) structured = { query: 'storage rules' };
else {
  const ids = [...prompt.matchAll(/^### (.+)$/gm)].map((match) => match[1]);
  structured = { order: ['not-a-note', ...ids.reverse(), ids[0] || 'x'] };
}
process.stdout.write(JSON.stringify({ total_cost_usd: Number(process.env.STUB_COST || 0.1), structured_output: structured }));
`);
chmodSync(STUB, 0o755);

const PROCEDURES = join(work, 'procedures.md');
writeFileSync(PROCEDURES, '## Multi-query RRF\n\nwrite paraphrases\n\n## Evidence rerank\n\norder the notes\n\n## HyDE\n\nwrite a passage\n\n## Decompose\n\nsplit it\n\n## Conversational rewrite\n\nrewrite it\n');
const ONLY_RRF = join(work, 'only-rrf.md');
writeFileSync(ONLY_RRF, '## Multi-query RRF\n\nwrite paraphrases\n');

let counter = 0;
function runEval(args, env = {}) {
  counter += 1;
  const out = join(work, `out-${counter}.json`);
  const child = spawnSync(process.execPath, [SCRIPT, '--root', VAULT, '--provider', 'hash', '--cache', join(work, 'cache'), '--out', out, ...args], {
    encoding: 'utf8',
    env: { ...process.env, QUERY_EVAL_CLAUDE: STUB, STUB_LOG: LOG, ...env },
  });
  return { ...child, out, json: existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null };
}
const calls = () => (existsSync(LOG) ? readFileSync(LOG, 'utf8').split('\n').filter(Boolean).length : 0);

test('rrfFuse sums 1/(60 + rank) per list and keeps the top', () => {
  // y: 1/62 + 1/61 + 1/62; x: 1/61 + 1/63; z: 1/62
  assert.deepEqual(rrfFuse([['x', 'y'], ['y'], ['y', 'x'], ['z', 'z2']], 3).slice(0, 2), ['y', 'x']);
  assert.deepEqual(rrfFuse([['x', 'y'], ['y'], ['y', 'x']], 1), ['y']);
  // equal scores keep first-seen order
  assert.deepEqual(rrfFuse([['a', 'b'], ['b', 'a']]), ['a', 'b']);
});

test('applyOrder keeps only the given ids once and appends the missing ones in input order', () => {
  assert.deepEqual(applyOrder(['a', 'b', 'c', 'd'], ['c', 'zzz', 'c', 'a']), ['c', 'a', 'b', 'd']);
  assert.deepEqual(applyOrder(['a', 'b'], undefined), ['a', 'b']);
});

test('computeMetrics follows the metric definitions on a hand-built case', () => {
  const metrics = computeMetrics([
    { first_rank: 1, ranks: [1, 7], ranks5: [1, null] },
    { first_rank: 6, ranks: [6], ranks5: [null] },
    { first_rank: null, ranks: [null], ranks5: [null] },
    { first_rank: 2, ranks: [2, 3], ranks5: [2, 3] },
  ]);
  assert.equal(metrics.found_at_5, 0.5);
  assert.equal(metrics.found_at_8, 0.75);
  assert.equal(metrics.all_at_5, 0.25);
  assert.equal(metrics.all_at_8, 0.75);
  assert.equal(metrics.recall_at_5, 3 / 6);
  assert.equal(metrics.recall_at_8, 5 / 6);
  assert.equal(metrics.mrr_at_8, (1 + 1 / 6 + 0 + 1 / 2) / 4);
});

test('baseline arm equals evalQuestions at k=5 and k=8 and makes no model call', async () => {
  const before = calls();
  const result = runEval(['--arm', 'baseline']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.json.model_calls, 0);
  assert.equal(calls(), before);
  const db = join(work, 'ref.sqlite');
  await buildIndex(VAULT, { db, backend: 'sqlite', provider: 'hash', embedChars: null });
  const search = { db, backend: 'sqlite', lexicalWeight: 0.3, vectorPath: 'auto' };
  const at5 = await evalQuestions(VAULT, { ...search, k: 5 });
  const at8 = await evalQuestions(VAULT, { ...search, k: 8 });
  const m = result.json.metrics;
  assert.equal(result.json.n, at5.evaluated);
  assert.equal(Number(m.recall_at_5.toFixed(6)), at5.recall_at_k);
  assert.equal(Number(m.recall_at_8.toFixed(6)), at8.recall_at_k);
  assert.equal(Number(m.mrr_at_8.toFixed(6)), at8.mrr);
});

test('baseline runs with no procedures file', () => {
  const result = runEval(['--arm', 'baseline', '--limit', '5', '--procedures', join(work, 'absent.md')]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.json.n, 5);
  assert.equal(result.json.questions.length, 5);
});

test('a missing section exits non-zero and names the heading', () => {
  const result = runEval(['--arm', 'rerank', '--limit', '5', '--procedures', ONLY_RRF]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /## Evidence rerank/);
});

test('a cache hit spawns nothing; a different salt spawns again', () => {
  const args = ['--arm', 'rrf', '--limit', '2', '--procedures', PROCEDURES];
  const first = runEval(args);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.json.model_calls, 2);
  const afterFirst = calls();
  const second = runEval(args);
  assert.equal(second.json.model_calls, 0);
  assert.equal(second.json.cache_hits, 2);
  assert.equal(calls(), afterFirst);
  assert.deepEqual(second.json.metrics, first.json.metrics);
  const salted = runEval([...args, '--salt', 's2']);
  assert.equal(salted.json.model_calls, 2);
  assert.equal(calls(), afterFirst + 2);
});

test('rerank and rrf-rerank run end to end and return only known notes', () => {
  for (const arm of ['rerank', 'rrf-rerank']) {
    const result = runEval(['--arm', arm, '--limit', '3', '--procedures', PROCEDURES]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.json.n, 3);
    for (const question of result.json.questions) {
      assert.ok(question.ranks.every((rank) => rank === null || (rank >= 1 && rank <= 8)));
    }
  }
});

test('depth runs with no spawn and needs no procedures file', () => {
  const before = calls();
  const result = runEval(['--arm', 'depth', '--limit', '3', '--procedures', join(work, 'absent.md')], { QUERY_EVAL_CLAUDE: join(work, 'no-such-claude') });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.json.n, 3);
  assert.equal(result.json.model_calls, 0);
  assert.equal(result.json.cost_usd, 0);
  assert.equal(calls(), before);
  assert.ok(result.json.questions.every((question) => question.ranks.every((rank) => rank === null || (rank >= 1 && rank <= 8))));
});

test('hyde, decompose and rewrite run end to end, then replay from the cache', () => {
  for (const arm of ['hyde', 'decompose', 'rewrite']) {
    const args = ['--arm', arm, '--limit', '3', '--procedures', PROCEDURES];
    const first = runEval(args);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.json.n, 3);
    assert.equal(first.json.model_calls, 3);
    for (const question of first.json.questions) {
      assert.ok(question.ranks.every((rank) => rank === null || (rank >= 1 && rank <= 8)));
    }
    const afterFirst = calls();
    const second = runEval(args);
    assert.equal(second.json.cache_hits, 3);
    assert.equal(second.json.model_calls, 0);
    assert.equal(calls(), afterFirst);
    assert.deepEqual(second.json.questions, first.json.questions);
  }
});

test('decompose never searches a sub-question equal to the question', () => {
  assert.deepEqual(decomposeQueries('q', ['q', 'a', 'q', 'b']), ['q', 'a', 'b']);
  assert.deepEqual(decomposeQueries('q', ['a']), ['q', 'a']);
});

test('rewrite: the same question with a different prior turn is a cache miss', () => {
  const args = ['--arm', 'rewrite', '--procedures', PROCEDURES, '--salt', 'prior'];
  const lines = readFileSync(join(VAULT, '_knowledge/questions.jsonl'), 'utf8').split(/\r?\n/).filter((line) => line.trim());
  const alone = join(work, 'vault-alone');
  mkdirSync(join(alone, '_knowledge'), { recursive: true });
  writeFileSync(join(alone, '_knowledge/questions.jsonl'), `${lines[1]}\n`);
  cpSync(VAULT, alone, { recursive: true, filter: (source) => !source.endsWith('questions.jsonl') });
  const full = runEval([...args, '--limit', '2']);
  assert.equal(full.json.model_calls, 2);
  const miss = runEval([...args, '--root', alone]);
  assert.equal(miss.status, 0, miss.stderr);
  assert.equal(miss.json.model_calls, 1);
  assert.equal(miss.json.cache_hits, 0);
  assert.equal(runEval([...args, '--limit', '2']).json.cache_hits, 2);
});

test('a procedures file missing a new heading exits non-zero and names it', () => {
  const result = runEval(['--arm', 'hyde', '--limit', '1', '--procedures', ONLY_RRF]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /## HyDE/);
});

test('an unknown arm lists all eight arms', () => {
  const result = runEval(['--arm', 'bogus']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /baseline, rrf, rerank, rrf-rerank, depth, hyde, decompose, rewrite/);
});

test('--max-total-usd stops with partial:true and exit 3', () => {
  const result = runEval(['--arm', 'rrf', '--limit', '5', '--procedures', PROCEDURES, '--salt', 'budget', '--max-total-usd', '0.5'], { STUB_COST: '0.4' });
  assert.equal(result.status, 3, result.stderr);
  assert.equal(result.json.partial, true);
  assert.ok(result.json.n < 5);
  assert.ok(result.json.cost_usd > 0.5);
});

test('ollama provider fails the run when the embedder is unreachable', () => {
  const result = runEval(['--arm', 'baseline', '--limit', '1', '--provider', 'ollama'], { OLLAMA_HOST: '127.0.0.1:9' });
  assert.notEqual(result.status, 0);
});

test('gateOpen: always is open, sides needs a marker (KO and EN, whole words)', () => {
  assert.equal(gateOpen('always', 'anything'), true);
  assert.equal(gateOpen('sides', 'A와 B의 차이는?'), true);
  assert.equal(gateOpen('sides', 'Redis versus Kafka'), true);
  assert.equal(gateOpen('sides', 'compare the two'), true);
  assert.equal(gateOpen('sides', 'how is canvas stored'), false);
  assert.equal(gateOpen('sides', 'storage rules'), false);
});

test('appendNeighbors puts neighbours in the last slots, at most half the window, no duplicates', () => {
  const list = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  assert.deepEqual(appendNeighbors(list, ['x', 'y'], 8), ['a', 'b', 'c', 'd', 'e', 'f', 'x', 'y']);
  assert.deepEqual(appendNeighbors(list, ['x', 'x', 'a', 'y', 'z', 'w', 'v'], 8), ['a', 'b', 'c', 'd', 'x', 'y', 'z', 'w']);
  assert.deepEqual(appendNeighbors(['a', 'b', 'c', 'd', 'e'], ['x', 'y', 'z'], 5), ['a', 'b', 'c', 'x', 'y']);
  assert.deepEqual(appendNeighbors(list, [], 8), list);
  assert.equal(appendNeighbors(list.slice(0, 3), ['x', 'y', 'z', 'w', 'v'], 8).length, 7);
});

test('splitMetrics separates single-note and multi-note questions', () => {
  const split = splitMetrics([
    { required_count: 1, first_rank: 1, ranks: [1], ranks5: [1] },
    { required_count: 2, first_rank: null, ranks: [null, null], ranks5: [null, null] },
    { required_count: 2, first_rank: 2, ranks: [2, 3], ranks5: [2, 3] },
  ]);
  assert.equal(split.single.n, 1);
  assert.equal(split.multi.n, 2);
  assert.equal(split.single.all_at_8, 1);
  assert.equal(split.multi.all_at_8, 0.5);
  assert.equal(split.multi.recall_at_8, 0.5);
});

test('baseline output carries graph_expand null, neighbors_gate null, required_count and the split', () => {
  const result = runEval(['--arm', 'baseline', '--limit', '5']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.json.graph_expand, null);
  assert.equal(result.json.neighbors_gate, null);
  assert.ok(result.json.questions.every((question) => Number.isInteger(question.required_count)));
  assert.equal(result.json.metrics_by_size.single.n + result.json.metrics_by_size.multi.n, 5);
  assert.match(result.stdout, /all@8 \| recall@8/);
});

test('--graph-expand and --neighbors-gate are accepted and recorded; a gate needs the neighbors arm', () => {
  const sides = runEval(['--arm', 'neighbors', '--neighbors-gate', 'sides', '--graph-expand', 'on', '--limit', '5']);
  assert.equal(sides.status, 0, sides.stderr);
  assert.equal(sides.json.neighbors_gate, 'sides');
  assert.equal(sides.json.graph_expand, 'on');
  assert.equal(sides.json.model_calls, 0);
  const always = runEval(['--arm', 'neighbors', '--limit', '5']);
  assert.equal(always.json.neighbors_gate, 'always');
  const bad = runEval(['--arm', 'baseline', '--neighbors-gate', 'always']);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /neighbors/);
  const gate = runEval(['--arm', 'neighbors', '--neighbors-gate', 'never']);
  assert.notEqual(gate.status, 0);
  assert.match(gate.stderr, /always, sides/);
  const off = runEval(['--arm', 'baseline', '--graph-expand', 'off', '--limit', '5']);
  assert.deepEqual(off.json.questions, runEval(['--arm', 'baseline', '--limit', '5']).json.questions);
});

test('--graph-expand takes off, auto or on, and --weights pinned or store', () => {
  for (const [args, message] of [
    [['--graph-expand', '0.2:1'], /--graph-expand must be one of off, auto, on/],
    [['--weights', 'mine'], /--weights must be one of pinned, store/],
  ]) {
    const result = runEval(['--arm', 'baseline', '--limit', '1', ...args]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
  }
});

test('--weights store uses the stored lexical weight; pinned, the default, keeps 0.3', () => {
  const root = join(work, 'vault-weights');
  cpSync(VAULT, root, { recursive: true });
  writeFileSync(join(root, '_knowledge', 'config.json'), JSON.stringify({
    calibration: { 'hash/local-hash-v1:384': { lexical_weight: 0.55 } },
  }));
  const run = (...args) => runEval(['--root', root, '--arm', 'baseline', '--limit', '3', ...args]).json;
  const pinned = run();
  assert.equal(pinned.weights, 'pinned');
  assert.equal(pinned.fusion_weights.lexical, 0.3);
  const stored = run('--weights', 'store');
  assert.equal(stored.weights, 'store');
  assert.equal(stored.fusion_weights.lexical, 0.55);
});

test('expansionStats counts opened, reached, kept and placed, and the right answers in each', () => {
  const step = (open, kept, dropped, placed) => ({
    gate: { open }, kept_ids: kept, dropped: dropped.map((id) => ({ id, reason: 'min_cos' })), placed_ids: placed,
  });
  assert.deepEqual(expansionStats([
    { required: ['a', 'b', 'c'], graph: step(true, ['a', 'x'], ['b', 'y', 'z'], ['x']) },
    { required: ['q'], graph: step(true, ['q'], [], ['q']) },
    { required: ['m'], graph: step(false, [], [], []) },
    { required: ['m'], graph: undefined },
  ]), {
    opened: 2, reached: 6, kept: 3, kept_right: 2, precision: 2 / 3,
    placed: 2, placed_right: 1, placed_precision: 0.5, dropped_right: 1, kept_not_placed_right: 1,
  });
  const none = expansionStats([{ required: ['a'], graph: step(true, [], ['a'], []) }]);
  assert.equal(none.precision, null);
  assert.equal(none.placed_precision, null);
  assert.equal(none.dropped_right, 1);
});

test('the output carries the expansion of each limit-8 search', () => {
  const root = join(work, 'vault-assoc');
  writeAssocVault(root);
  const on = runEval(['--root', root, '--arm', 'baseline', '--limit', '6', '--graph-expand', 'on']);
  assert.equal(on.status, 0, on.stderr);
  assert.equal(on.json.expansion.opened, 6);
  assert.ok(on.json.expansion.reached >= on.json.expansion.kept && on.json.expansion.kept > 0);
  const off = runEval(['--root', root, '--arm', 'baseline', '--limit', '6', '--graph-expand', 'off']);
  assert.equal(off.json.expansion.opened, 0);
  assert.equal(off.json.expansion.precision, null);
});

test('--seed-db copies the index into the work dir and leaves the source untouched', async () => {
  const seed = join(work, 'seed.sqlite');
  await buildIndex(VAULT, { db: seed, backend: 'sqlite', provider: 'hash', embedChars: null });
  const stamp = () => {
    const stat = statSync(seed);
    return [stat.size, stat.mtimeMs, createHash('sha256').update(readFileSync(seed)).digest('hex')];
  };
  const before = stamp();
  const seeded = runEval(['--arm', 'baseline', '--limit', '5', '--seed-db', seed]);
  assert.equal(seeded.status, 0, seeded.stderr);
  assert.deepEqual(stamp(), before);
  assert.deepEqual(seeded.json.questions, runEval(['--arm', 'baseline', '--limit', '5']).json.questions);
  const missing = runEval(['--arm', 'baseline', '--seed-db', join(work, 'nope.sqlite')]);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /--seed-db/);
});

test('collectNeighbors maps bare seeds to note: graph ids, bridges concepts, returns bare note ids', () => {
  const edges = {
    'note:a': { node: { id: 'note:a' }, edges: [{ source: { id: 'note:a' }, target: { id: 'note:b' } }, { source: { id: 'concept:c' }, target: { id: 'note:a' } }] },
    'concept:c': { node: { id: 'concept:c' }, edges: [{ source: { id: 'concept:c' }, target: { id: 'note:a' } }, { source: { id: 'concept:c' }, target: { id: 'note:d' } }] },
  };
  const graph = (id) => edges[id] ?? { node: null, edges: [] };
  const isNote = (id) => ['a', 'b', 'd'].includes(id);
  assert.deepEqual(collectNeighbors(['a'], graph, isNote), ['b', 'd']);
  assert.deepEqual(collectNeighbors(['zzz'], graph, isNote), []);
});

test('neighbors arm adds notes reached by a note-to-note edge and by a concept bridge', () => {
  const root = mkdtempSync(join(tmpdir(), 'query-eval-vault-'));
  for (const dir of ['notes', '_graph', '_knowledge']) mkdirSync(join(root, dir));
  const fillers = Array.from({ length: 60 }, (_, index) => `filler${index}`);
  const bodies = { alpha: 'quartz tundra violin walnut', beta: 'mango papaya lychee', gamma: 'guava kumquat persimmon' };
  for (const name of fillers) bodies[name] = `quartz tundra ${name} about harbour things`;
  const names = Object.keys(bodies);
  for (const name of names) writeFileSync(join(root, 'notes', `${name}.md`), `# ${name}\n\n${bodies[name]}\n`);
  writeFileSync(join(root, '_knowledge/catalog.jsonl'), names.map((name) => `${JSON.stringify({ id: name, title: name, path: `notes/${name}.md`, domain: 'main' })}\n`).join(''));
  const nodes = [...names.map((name) => ({ id: `note:${name}`, canonical_name: name, label: 'Note', note_path: `notes/${name}.md` })), { id: 'concept:c', canonical_name: 'C', label: 'Concept' }];
  writeFileSync(join(root, '_graph/nodes.jsonl'), nodes.map((node) => `${JSON.stringify(node)}\n`).join(''));
  const edges = [['note:alpha', 'note:beta', 'LINKS'], ['concept:c', 'note:alpha', 'DESCRIBED_BY'], ['concept:c', 'note:gamma', 'DESCRIBED_BY']];
  writeFileSync(join(root, '_graph/edges.jsonl'), edges.map(([source, target, type], index) => `${JSON.stringify({ id: `e${index}`, source, target, type })}\n`).join(''));
  writeFileSync(join(root, '_knowledge/questions.jsonl'), `${JSON.stringify({ id: 'q1', question: 'quartz tundra violin walnut', required_note_ids: ['alpha', 'beta', 'gamma'] })}\n`);
  const found = (run) => run.json.questions[0].ranks.filter((rank) => rank !== null).length;
  const base = runEval(['--root', root, '--arm', 'baseline']);
  const neighbors = runEval(['--root', root, '--arm', 'neighbors']);
  assert.equal(neighbors.status, 0, neighbors.stderr);
  assert.ok(found(base) < 3, `baseline should miss a linked note, found ${found(base)}`);
  assert.equal(found(neighbors), 3);
});

test('compare prints deltas and refuses a different provider', () => {
  const a = runEval(['--arm', 'baseline', '--limit', '5']);
  const b = runEval(['--arm', 'rrf', '--limit', '5', '--procedures', PROCEDURES]);
  const ok = spawnSync(process.execPath, [SCRIPT, 'compare', a.out, b.out], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /wins \d+, losses \d+, ties \d+/);
  const other = join(work, 'other.json');
  writeFileSync(other, JSON.stringify({ ...b.json, provider: 'ollama' }));
  const refused = spawnSync(process.execPath, [SCRIPT, 'compare', a.out, other], { encoding: 'utf8' });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /provider/);
});
