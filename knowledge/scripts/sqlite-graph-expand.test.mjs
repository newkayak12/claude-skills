import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIndex, searchIndex } from './sqlite-knowledge.mjs';

// Graph expansion off (option unset) must stay byte-identical to the engine
// before the feature. The golden was generated on the unmodified engine; regenerate
// it only by deliberate decision: GRAPH_EXPAND_GOLDEN_WRITE=1 node this-file.
process.env.npm_config_registry = 'http://127.0.0.1:9';
process.env.HOME = mkdtempSync(join(tmpdir(), 'graph-expand-home-'));

const VAULT = fileURLToPath(new URL('./fixtures/eval-vault', import.meta.url));
const GOLDEN = fileURLToPath(new URL('./fixtures/graph-expand-off-golden.json', import.meta.url));
const questions = readFileSync(join(VAULT, '_knowledge/questions.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const text = (id) => questions.find((question) => question.id === id).question;

const CASES = [];
for (const id of ['lw-01', 'lw-02', 'lw-03', 'lw-04']) {
  for (const limit of [5, 8]) CASES.push({ id: `${id}-l${limit}-note`, query: text(id), options: { limit, group: 'note', lexicalWeight: 0.3 } });
}
CASES.push({ id: 'lw-01-l8-none', query: text('lw-01'), options: { limit: 8, group: 'none', lexicalWeight: 0.3 } });
CASES.push({ id: 'lw-03-l5-none', query: text('lw-03'), options: { limit: 5, group: 'none', lexicalWeight: 0.3 } });
CASES.push({ id: 'lw-01-l8-kind-note', query: text('lw-01'), options: { limit: 8, kind: 'note', lexicalWeight: 0.3 } });
CASES.push({ id: 'lw-03-l8-mmr', query: text('lw-03'), options: { limit: 8, mmr: 0.7, lexicalWeight: 0.3 } });
CASES.push({ id: 'lw-04-l8-recency', query: text('lw-04'), options: { limit: 8, recency: true, lexicalWeight: 0.3 } });

// Strip the temp database path and the fixture root; everything else is kept.
function normalise(value, root, database) {
  return JSON.parse(JSON.stringify(value, (key, item) => {
    if (key === 'database') return '<database>';
    if (key === 'root') return '<root>';
    return typeof item === 'string' ? item.split(root).join('<root>').split(database).join('<database>') : item;
  }));
}

async function live() {
  const dir = mkdtempSync(join(tmpdir(), 'graph-expand-off-'));
  const db = join(dir, 'knowledge.sqlite');
  try {
    await buildIndex(VAULT, { db, provider: 'hash', embedChars: 1800 });
    const entries = [];
    for (const { id, query, options } of CASES) {
      const output = await searchIndex(VAULT, query, { db, ...options });
      entries.push({ id, options: { query, ...options }, output: normalise(output, VAULT, db) });
    }
    return entries;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.env.GRAPH_EXPAND_GOLDEN_WRITE === '1') {
  writeFileSync(GOLDEN, `${JSON.stringify(await live(), null, 1)}\n`);
}

test('graph expansion unset: searchIndex output equals the pre-feature golden', async () => {
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));
  assert.ok(golden.length >= 12);
  const entries = await live();
  assert.deepEqual(entries.map((entry) => entry.id), golden.map((entry) => entry.id));
  for (const [index, entry] of entries.entries()) {
    assert.equal(JSON.stringify(entry.output), JSON.stringify(golden[index].output), entry.id);
    assert.ok(!('graph_expand' in entry.output), entry.id);
  }
});
