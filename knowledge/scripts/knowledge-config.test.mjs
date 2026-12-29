import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { GRAPH_RRF_WEIGHT, STORE_CONFIG_SCHEMA, calibrationEntry, calibrationKey, graphExpandSetting, resolveSettings } from './knowledge-config.mjs';
import { fixture, jsonl, seed, write } from './fixtures/engine-kit.mjs';
import { buildIndex, callMcpTool, evalQuestions, parseArgs, searchIndex } from './sqlite-knowledge.mjs';

const KEY = 'hash/local-hash-v1:128';
const HASH = { provider: 'hash', dimensions: 128 };
const QUERY = '결제 승인 재시도';

const calibrate = (root, calibration) => write(join(root, '_knowledge', 'config.json'), JSON.stringify({ calibration }));
const indexedWindow = async (root, options) => (await buildIndex(root, { ...HASH, ...options })).embedding_context_chars;

async function withEnv(values, run) {
  const before = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
  Object.assign(process.env, values);
  try {
    return await run();
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

// [result key, option, env, read from the resolved settings]
const TUNABLES = [
  ['embed_chars', 'embedChars', 'KNOWLEDGE_EMBED_CHARS', [500, 600, 700], (s) => s.embed_chars, (v) => ({ embed_chars: v })],
  ['lexical_weight', 'lexicalWeight', 'KNOWLEDGE_LEXICAL_WEIGHT', [0.1, 0.2, 0.4], (s) => s.lexical_weight, (v) => ({ lexical_weight: v })],
  ['trigram_share', 'trigramShare', 'KNOWLEDGE_TRIGRAM_SHARE', [0.1, 0.2, 0.4], (s) => s.trigram_share, (v) => ({ trigram_share: v })],
  ['span.chars', 'spanChars', 'KNOWLEDGE_SPAN_CHARS', [200, 250, 450], (s) => s.span.chars, (v) => ({ span: { chars: v } })],
  ['span.neighbors', 'spanNeighbors', 'KNOWLEDGE_SPAN_NEIGHBORS', [2, 3, 4], (s) => s.span.neighbors, (v) => ({ span: { neighbors: v } })],
  ['span.weight', 'spanWeight', 'KNOWLEDGE_SPAN_WEIGHT', [0.1, 0.2, 0.4], (s) => s.span.weight, (v) => ({ span: { weight: v } })],
  ['span.candidates', 'spanCandidates', 'KNOWLEDGE_SPAN_CANDIDATES', [5, 6, 7], (s) => s.span.candidates, (v) => ({ span: { candidates: v } })],
];

test('every tunable: option beats env, env beats entry, entry beats default', () => {
  for (const [name, option, variable, [a, b, c], read, stored] of TUNABLES) {
    const env = { [variable]: String(b) };
    assert.equal(read(resolveSettings({ [option]: a }, env, stored(c))), a, name);
    assert.equal(read(resolveSettings({ [option]: null }, env, stored(c))), b, name);
    assert.equal(read(resolveSettings({}, { [variable]: '' }, stored(c))), c, name);
    assert.throws(() => resolveSettings({ [option]: -1 }, {}), new RegExp(option), name);
    assert.throws(() => resolveSettings({}, { [variable]: 'x' }), new RegExp(variable), name);
    assert.throws(() => resolveSettings({}, {}, stored(-1)), new RegExp(`calibration ${name.replace('.', '\\.')}`), name);
  }
  assert.deepEqual(resolveSettings({}, {}), { embed_chars: null, lexical_weight: null, trigram_share: null, span: null });
  const entry = { span: { chars: 200, weight: 0.2 } };
  assert.equal(resolveSettings({ spanChars: 0 }, {}, entry).span, null);
  assert.equal(resolveSettings({}, { KNOWLEDGE_SPAN_CHARS: '0' }, entry).span, null);
  assert.equal(parseArgs(['search', 'x', '--trigram-share', '0.5']).trigramShare, 0.5);
});

test('the entry key is provider and model without :latest; the schema describes it', () => fixture((root) => {
  assert.equal(calibrationKey('ollama', 'embeddinggemma:latest'), 'ollama/embeddinggemma');
  assert.equal(calibrationKey('ollama', 'qwen3-embedding:0.6b'), 'ollama/qwen3-embedding:0.6b');
  calibrate(root, { 'ollama/m': { lexical_weight: 0.1 }, 'ollama/empty': { measured: {} } });
  assert.deepEqual(calibrationEntry(root, 'ollama', 'm:latest'), { lexical_weight: 0.1 });
  assert.equal(calibrationEntry(root, 'ollama', 'empty'), null);
  assert.equal(calibrationEntry(root, 'openai', 'm'), null);
  assert.ok(STORE_CONFIG_SCHEMA.properties.calibration.description);
}));

test('search applies the entry of the index model, option and env first', () => fixture(async (root) => {
  seed(root);
  await buildIndex(root, HASH);
  const plain = await searchIndex(root, QUERY);
  calibrate(root, { [KEY]: { lexical_weight: 0.2, trigram_share: 0.5, span: { chars: 200, weight: 0.4 } } });

  const found = await searchIndex(root, QUERY);
  assert.deepEqual(found.calibration, { key: KEY, applied: true });
  assert.deepEqual(found.fusion_weights, { semantic: 0.8, lexical: 0.2 });
  assert.equal(found.trigram_share, 0.5);
  assert.deepEqual(found.span_options, { chars: 200, neighbors: 1, weight: 0.4, candidates: 20 });

  await withEnv({ KNOWLEDGE_LEXICAL_WEIGHT: '0.6', KNOWLEDGE_TRIGRAM_SHARE: '0.1' }, async () => {
    const env = await searchIndex(root, QUERY, { trigramShare: 0.2, spanChars: 0 });
    assert.equal(env.fusion_weights.lexical, 0.6);
    assert.equal(env.trigram_share, 0.2);
    assert.ok(!('span_options' in env));
  });

  const ignored = await searchIndex(root, QUERY, { calibration: false });
  assert.deepEqual(ignored, plain);

  calibrate(root, { 'hash/local-hash-v1:384': { lexical_weight: 0.2 } });
  assert.deepEqual(await searchIndex(root, QUERY), plain);
}));

test('an entry measured under another window is not applied until the reindex', () => fixture(async (root) => {
  seed(root);
  await buildIndex(root, HASH);
  calibrate(root, { [KEY]: { embed_chars: 200, lexical_weight: 0.2 } });
  const before = await searchIndex(root, QUERY);
  assert.deepEqual(before.calibration, { key: KEY, applied: false });
  assert.equal(before.fusion_weights.lexical, 1);

  assert.equal(await indexedWindow(root), 200);
  const after = await searchIndex(root, QUERY);
  assert.deepEqual(after.calibration, { key: KEY, applied: true });
  assert.equal(after.fusion_weights.lexical, 0.2);

  // An entry without a window was measured under the model's default one.
  calibrate(root, { [KEY]: { lexical_weight: 0.2 } });
  assert.equal((await searchIndex(root, QUERY)).calibration.applied, false);
}));

test('index and search read the entry window through the same resolver', () => fixture(async (root) => {
  seed(root);
  calibrate(root, { [KEY]: { embed_chars: '900', lexical_weight: 0.2 } });
  assert.equal(await indexedWindow(root), 900);
  const found = await searchIndex(root, QUERY);
  assert.deepEqual(found.calibration, { key: KEY, applied: true });
  assert.equal(found.fusion_weights.lexical, 0.2);

  calibrate(root, { [KEY]: { embed_chars: 50 } });
  await assert.rejects(indexedWindow(root), /calibration embed_chars/);
  await assert.rejects(searchIndex(root, QUERY), /calibration embed_chars/);
}));

test('index takes the window from option, env, entry, default; a replaced note keeps it', () => fixture(async (root) => {
  seed(root);
  calibrate(root, { [KEY]: { embed_chars: 200 } });
  assert.equal(await indexedWindow(root), 200);
  assert.equal(await indexedWindow(root, { calibration: false }), null);
  await withEnv({ KNOWLEDGE_EMBED_CHARS: '300' }, async () => {
    assert.equal(await indexedWindow(root), 300);
    assert.equal(await indexedWindow(root, { embedChars: 400 }), 400);
  });
  calibrate(root, { 'hash/local-hash-v1:384': { embed_chars: 200 } });
  assert.equal(await indexedWindow(root), null);

  const { database } = await buildIndex(root, { ...HASH, embedChars: 400 });
  calibrate(root, { [KEY]: { embed_chars: 200 } });
  await callMcpTool(root, null, 'knowledge_note_replace', { path: 'notes/shipping.md', content: '---\nid: shipping\n---\n# Shipping\n\n반품 회수.\n' });
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(database, { readOnly: true });
  assert.equal(db.prepare("SELECT value FROM metadata WHERE key = 'embedding_context_chars'").get().value, '400');
  db.close();
}));

test('eval names the settings only when something set them', () => fixture(async (root) => {
  seed(root);
  write(join(root, '_knowledge', 'questions.jsonl'), jsonl([{ id: 'q1', question: QUERY, required_note_ids: ['payments'] }]));
  await buildIndex(root, HASH);
  const plain = await evalQuestions(root, { k: 5 });
  for (const key of ['span', 'trigram_share', 'calibration']) assert.ok(!(key in plain), key);
  const baseline = join(root, 'baseline.json');
  write(baseline, JSON.stringify(plain));
  calibrate(root, { [KEY]: { trigram_share: 0.5, span: { weight: 0.2 } } });
  const set = await evalQuestions(root, { k: 5, baseline });
  assert.equal(set.trigram_share, 0.5);
  assert.equal(set.span.weight, 0.2);
  assert.deepEqual(set.baseline.differences.map((item) => item.field), ['span', 'trigram_share', 'calibration']);
}));

const GE_META = { embedding_provider: 'hash', embedding_model: 'm' };
const geConfig = (root, config) => write(join(root, '_knowledge', 'config.json'), JSON.stringify(config));

test('graphExpandSetting parses every grammar form and returns null for off or unset', async () => fixture(async (root) => {
  const parse = (graphExpand) => graphExpandSetting(root, GE_META, { graphExpand }, {});
  assert.equal(graphExpandSetting(root, GE_META, {}, {}), null);
  assert.equal(parse('off'), null);
  assert.deepEqual(parse('on'), { weight: GRAPH_RRF_WEIGHT, hops: 1, rank: 'degree' });
  assert.deepEqual(parse('0.35'), { weight: 0.35, hops: 1, rank: 'degree' });
  assert.deepEqual(parse(0.1), { weight: 0.1, hops: 1, rank: 'degree' });
  assert.deepEqual(parse('0.2:2'), { weight: 0.2, hops: 2, rank: 'degree' });
  assert.deepEqual(parse('1:1'), { weight: 1, hops: 1, rank: 'degree' });
  assert.deepEqual(parse('0.2:2:pagerank'), { weight: 0.2, hops: 2, rank: 'pagerank' });
  assert.deepEqual(parse({ weight: 0.3, hops: 2, rank: 'pagerank' }), { weight: 0.3, hops: 2, rank: 'pagerank' });
  assert.deepEqual(parse({ weight: 0.3 }), { weight: 0.3, hops: 1, rank: 'degree' });
}));

test('graphExpandSetting precedence: option, env, search.graph_expand, calibration, fallback', async () => fixture(async (root) => {
  geConfig(root, { search: { graph_expand: '0.2' }, calibration: { 'hash/m': { graph_expand: '0.35:2' } } });
  const env = { KNOWLEDGE_GRAPH_EXPAND: '0.1' };
  assert.equal(graphExpandSetting(root, GE_META, { graphExpand: '0.5' }, env).weight, 0.5);
  assert.equal(graphExpandSetting(root, GE_META, {}, env).weight, 0.1);
  assert.equal(graphExpandSetting(root, GE_META, { graphExpand: null }, { KNOWLEDGE_GRAPH_EXPAND: '' }).weight, 0.2);
  geConfig(root, { calibration: { 'hash/m': { graph_expand: '0.35:2' } } });
  assert.deepEqual(graphExpandSetting(root, GE_META, {}, {}), { weight: 0.35, hops: 2, rank: 'degree' });
  assert.equal(graphExpandSetting(root, { embedding_provider: 'hash', embedding_model: 'other' }, {}, {}), null);
  assert.equal(graphExpandSetting(root, GE_META, { calibration: false }, {}), null);
}));

test('graphExpandSetting: an explicit off beats every lower level', async () => fixture(async (root) => {
  geConfig(root, { search: { graph_expand: '0.2' }, calibration: { 'hash/m': { graph_expand: '0.35' } } });
  assert.equal(graphExpandSetting(root, GE_META, { graphExpand: 'off' }, { KNOWLEDGE_GRAPH_EXPAND: '0.1' }), null);
  assert.equal(graphExpandSetting(root, GE_META, {}, { KNOWLEDGE_GRAPH_EXPAND: 'off' }), null);
  geConfig(root, { search: { graph_expand: 'off' }, calibration: { 'hash/m': { graph_expand: '0.35' } } });
  assert.equal(graphExpandSetting(root, GE_META, {}, {}), null);
  geConfig(root, { search: { graph_expand: false }, calibration: { 'hash/m': { graph_expand: '0.35' } } });
  assert.equal(graphExpandSetting(root, GE_META, {}, {}), null);
  geConfig(root, { calibration: { 'hash/m': { graph_expand: { weight: 0.2, hops: 2, rank: 'pagerank' } } } });
  assert.deepEqual(graphExpandSetting(root, GE_META, {}, {}), { weight: 0.2, hops: 2, rank: 'pagerank' });
}));

test('graphExpandSetting rejects invalid values and names the source', async () => fixture(async (root) => {
  const bads = ['0', '1.5', '-0.1', '0.5:3', '0.5:0', '0.2:1:bogus', '0.2:1:pagerank:x', 'junk', ':1', '0.2:', 'NaN', ['x'],
    { weight: 0.2, rank: 'bogus' }, { weight: 0.2, extra: 1 }, { weight: '0.2' }];
  for (const bad of bads) {
    assert.throws(() => graphExpandSetting(root, GE_META, { graphExpand: bad }, {}), /option graphExpand/, JSON.stringify(bad));
  }
  assert.throws(() => graphExpandSetting(root, GE_META, {}, { KNOWLEDGE_GRAPH_EXPAND: 'junk' }), /env KNOWLEDGE_GRAPH_EXPAND/);
  geConfig(root, { search: { graph_expand: '0.2:3' } });
  assert.throws(() => graphExpandSetting(root, GE_META, {}, {}), /config search\.graph_expand/);
  geConfig(root, { calibration: { 'hash/m': { graph_expand: 'junk' } } });
  assert.throws(() => graphExpandSetting(root, GE_META, {}, {}), /calibration graph_expand/);
}));

test('the store schema accepts graph_expand in search and calibration and keeps search closed', () => {
  assert.ok(STORE_CONFIG_SCHEMA.properties.search.properties.graph_expand);
  assert.ok(STORE_CONFIG_SCHEMA.properties.calibration.additionalProperties.properties.graph_expand);
  assert.equal(STORE_CONFIG_SCHEMA.properties.search.additionalProperties, false);
});
