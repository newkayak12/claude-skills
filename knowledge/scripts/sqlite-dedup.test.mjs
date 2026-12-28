import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { fixture, jsonl, write } from './fixtures/engine-kit.mjs';
import { STORE_CONFIG_SCHEMA } from './knowledge-config.mjs';
import { openIndex, readMetadata } from './sqlite-db.mjs';
import { DEDUP_DEFAULT, dedupSetting, readDedupGroups } from './sqlite-dedup.mjs';
import { buildIndex, getDocument, indexStatus } from './sqlite-knowledge.mjs';

delete process.env.KNOWLEDGE_DEDUP;

const HASH = { provider: 'hash', dimensions: 128 };

// Writes notes (`{ id: body }` or `{ id: { body, ...catalog fields } }`), chunks, nodes and config.
function vault(root, { notes = {}, chunks = [], nodes = [], config }) {
  const catalog = Object.entries(notes).map(([id, value]) => {
    const { body, ...fields } = typeof value === 'string' ? { body: value } : value;
    write(join(root, 'notes', `${id}.md`), body);
    return { id, path: `notes/${id}.md`, title: id, ...fields };
  });
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(catalog));
  write(join(root, '_rag', 'chunks.jsonl'), chunks.length ? jsonl(chunks) : '');
  write(join(root, '_graph', 'nodes.jsonl'), nodes.length ? jsonl(nodes) : '');
  if (config) configure(root, config);
}

function configure(root, config) {
  write(join(root, '_knowledge', 'config.json'), JSON.stringify(config));
}

// Groups as `kind:id` names, representative first, plus the raw metadata.
function read(root) {
  const { db } = openIndex(root);
  try {
    const metadata = readMetadata(db);
    const name = new Map(db.prepare('SELECT rowid, kind, document_id FROM documents').all()
      .map((row) => [Number(row.rowid), `${row.kind}:${row.document_id}`]));
    const byRowid = readDedupGroups(metadata);
    const groups = [...new Set(byRowid.values())].map((group) => [...group.keys()].map((rowid) => name.get(rowid)));
    const classes = new Map([...byRowid].map(([rowid, group]) => [name.get(rowid), group.get(rowid)]));
    return { metadata, groups, classes };
  } finally {
    db.close();
  }
}

// An Ollama `/api/embed` whose vector is chosen by a marker word in the input.
const VECTORS = {
  vecA: [1, 0, 0, 0],
  vecB: [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6), 0, 0],
  vecC: [Math.cos(Math.PI / 3), Math.sin(Math.PI / 3), 0, 0],
};

async function withOllama(run) {
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const embeddings = JSON.parse(body).input
        .map((text) => VECTORS[/vec[ABC]/.exec(text)?.[0]] ?? [0, 0, 0, 1]);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ embeddings }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const ollama = (url, model = 'stub') => ({ provider: 'ollama', model, ollamaUrl: url });

async function withEnv(value, run) {
  process.env.KNOWLEDGE_DEDUP = value;
  try {
    return await run();
  } finally {
    delete process.env.KNOWLEDGE_DEDUP;
  }
}

test('dedup ships off and the config schema default is the same constant', () => {
  assert.equal(DEDUP_DEFAULT, false);
  assert.equal(STORE_CONFIG_SCHEMA.properties.dedup.default, DEDUP_DEFAULT);
  assert.equal(STORE_CONFIG_SCHEMA.properties.calibration.additionalProperties.additionalProperties, true);
});

test('groups bodies that differ only in whitespace runs, NFC/NFD form or leading frontmatter', () => fixture(async (root) => {
  const text = '결제 승인은  재시도한다.\n\n두 번째 문단.';
  vault(root, {
    config: { dedup: true },
    notes: {
      base: text,
      spaced: '결제 승인은\t재시도한다.\n두 번째   문단.\n\n',
      decomposed: text.normalize('NFD'),
      fronted: `---\ntags: [x]\n---\n\n${text}`,
      bare: `---\n---\n${text}`,
      other: '전혀 다른 노트.',
    },
  });
  const built = await buildIndex(root, HASH);
  assert.equal(built.dedup, 4);
  const { groups, classes, metadata } = read(root);
  assert.equal(metadata.dedup, 'exact');
  assert.deepEqual(groups, [['note:base', 'note:spaced', 'note:decomposed', 'note:fronted', 'note:bare']]);
  assert.equal(new Set(classes.values()).size, 1);
}));

test('keeps apart changed text, different case, kinds, empty bodies, nodes, relations and contexts', () => fixture(async (root) => {
  const relation = { body: 'same relation text', type: 'relation', participants: ['a', 'b'] };
  vault(root, {
    config: { dedup: true },
    notes: {
      a: 'Retry the payment twice.',
      b: 'Retry the payment thrice.',
      c: 'retry the payment twice.',
      d: '',
      e: '---\nk: v\n---\n',
      r1: relation,
      r2: relation,
    },
    chunks: [
      { id: 'as-note', text: 'Retry the payment twice.' },
      { id: 'ctx-one', text: 'shared passage', context: 'From the refund page.' },
      { id: 'ctx-two', text: 'shared passage', context: 'From the order page.' },
    ],
    nodes: [
      { id: 'n1', description: 'identical node description' },
      { id: 'n2', description: 'identical node description' },
    ],
  });
  const built = await buildIndex(root, HASH);
  const { metadata, groups } = read(root);
  assert.equal(metadata.dedup, 'exact');
  assert.equal('dedup_groups' in metadata, false);
  assert.equal('dedup' in built, false);
  assert.deepEqual(groups, []);
}));

test('keeps prose between a leading "---" and a later "---" in the key, for notes and chunks', () => fixture(async (root) => {
  const shapes = {
    gap: (days) => `---\n\nRefund within ${days} days.\n\n---\n\ntail`,
    tight: (days) => `---\nExchange within ${days} days.\n---\n\ntail`,
    heading: (days) => `---\n\n# Refund within ${days} days\n\n---\n\ntail`,
    labelled: (days) => `---\n\nNote: refunds\n\nRefund within ${days} days.\n\n---\n\ntail`,
  };
  const texts = Object.entries(shapes)
    .flatMap(([name, shape]) => [7, 30].map((days) => [`${name}-${days}`, shape(days)]));
  vault(root, {
    config: { dedup: true },
    notes: Object.fromEntries(texts),
    chunks: texts.map(([id, text]) => ({ id: `c-${id}`, text })),
  });
  await buildIndex(root, HASH);
  assert.deepEqual(read(root).groups, []);
}));

test('strips a leading block that reads as YAML: comments, blank lines, lists, nesting, CRLF', () => fixture(async (root) => {
  vault(root, {
    config: { dedup: true },
    notes: {
      base: 'body text',
      rich: '---\n# generated\n\ntitle: "a: b"\ntags:\n- x\n  - y\nflow: [a,\n  b\n]\nsummary: |\n  two\n\n  lines\n---\nbody text',
      crlf: '---\r\ntags: [x]\r\n---\r\n\r\nbody text',
      empty: '---\n\n---\nbody text',
    },
  });
  await buildIndex(root, HASH);
  assert.deepEqual(read(root).groups, [['note:base', 'note:rich', 'note:crlf', 'note:empty']]);
}));

test('groups identical chunks with chunks only',() => fixture(async (root) => {
  vault(root, {
    config: { dedup: true },
    notes: { a: 'shared passage', b: 'unrelated' },
    chunks: [{ id: 'c1', text: 'shared passage' }, { id: 'c2', text: 'shared   passage' }],
  });
  await buildIndex(root, HASH);
  assert.deepEqual(read(root).groups, [['chunk:c1', 'chunk:c2']]);
}));

test('groups notes with one stub body even when frontmatter, title and terms differ', () => fixture(async (root) => {
  vault(root, {
    config: { dedup: true },
    notes: {
      busan: { body: '---\nstation: busan\n---\nTBD: fill in.', title: 'Busan', summary: 'southern port' },
      seoul: { body: '---\nstation: seoul\n---\nTBD: fill in.', title: 'Seoul', aliases: ['capital'] },
    },
  });
  await buildIndex(root, HASH);
  const { groups, classes } = read(root);
  assert.deepEqual(groups, [['note:busan', 'note:seoul']]);
  assert.equal(classes.get('note:busan'), classes.get('note:seoul'));
}));

const NEAR_NOTES = { a: 'vecA alpha', b: 'vecB beta', c: 'vecC gamma', 'a-copy': 'vecA alpha' };

test('without dedup_cos only exact duplicates group, and a key for another model is ignored', () => fixture(async (root) => {
  await withOllama(async (url) => {
    vault(root, { config: { dedup: true }, notes: NEAR_NOTES });
    await buildIndex(root, ollama(url));
    assert.deepEqual(read(root).groups, [['note:a', 'note:a-copy']]);

    configure(root, { dedup: true, calibration: { 'ollama/other': { dedup_cos: 0.1 } } });
    await buildIndex(root, ollama(url));
    assert.deepEqual(read(root).groups, [['note:a', 'note:a-copy']]);
    assert.equal(read(root).metadata.dedup, 'exact');
  });
}));

test('near grouping splits on the threshold and does not chain through a member', () => fixture(async (root) => {
  await withOllama(async (url) => {
    vault(root, {
      config: { dedup: true, calibration: { 'ollama/stub': { dedup_cos: 0.8 } } },
      notes: NEAR_NOTES,
      chunks: [{ id: 'k', text: 'vecA chunk' }],
    });
    await buildIndex(root, ollama(url));
    const { groups, classes, metadata } = read(root);
    // cos(a,b) = cos(b,c) = 0.87, cos(a,c) = 0.5; the chunk never joins a note.
    assert.deepEqual(groups, [['note:a', 'note:b', 'note:a-copy']]);
    assert.equal(classes.get('note:a'), classes.get('note:a-copy'));
    assert.notEqual(classes.get('note:a'), classes.get('note:b'));
    assert.equal(metadata.dedup, 'exact+cos>=0.8');

    configure(root, { dedup: true, calibration: { 'ollama/stub': { dedup_cos: 0.9 } } });
    await buildIndex(root, ollama(url));
    assert.deepEqual(read(root).groups, [['note:a', 'note:a-copy']]);
  });
}));

test('the threshold key drops ":latest" and keeps every other tag', () => fixture(async (root) => {
  await withOllama(async (url) => {
    vault(root, {
      config: { dedup: true, calibration: { 'ollama/embeddinggemma': { dedup_cos: 0.8 } } },
      notes: { a: 'vecA alpha', b: 'vecB beta' },
    });
    for (const model of ['embeddinggemma:latest', 'embeddinggemma']) {
      await buildIndex(root, ollama(url, model));
      assert.deepEqual(read(root).groups, [['note:a', 'note:b']], model);
      assert.equal(indexStatus(root).stale, false, model);
    }
    await buildIndex(root, ollama(url, 'embeddinggemma:0.6b'));
    assert.deepEqual(read(root).groups, []);
    assert.equal(dedupSetting(root, 'ollama', 'embeddinggemma:0.6b').threshold, null);
  });
}));

test('a dedup_cos outside (0, 1] or non-numeric fails the build but not status', () => fixture(async (root) => {
  vault(root, { notes: { a: 'one' } });
  await buildIndex(root, HASH);
  const key = 'hash/local-hash-v1:128';
  for (const dedupCos of [0, -0.5, 1.01, '0.9', null, true]) {
    configure(root, { dedup: true, calibration: { [key]: { dedup_cos: dedupCos } } });
    await assert.rejects(async () => buildIndex(root, HASH), /dedup_cos/, String(dedupCos));
    assert.equal(indexStatus(root).stale, true);
  }
  configure(root, { dedup: true, calibration: { [key]: { dedup_cos: 1 } } });
  await buildIndex(root, HASH);
  assert.equal(read(root).metadata.dedup, 'exact+cos>=1');
  // Off never reads the threshold.
  configure(root, { dedup: false, calibration: { [key]: { dedup_cos: 7 } } });
  await buildIndex(root, HASH);
  assert.equal(indexStatus(root).stale, false);
}));

test('KNOWLEDGE_DEDUP overrides the config, empty counts as unset, anything else fails the build', () => fixture(async (root) => {
  vault(root, { config: { dedup: true }, notes: { a: 'same', b: 'same' } });
  await withEnv('off', () => buildIndex(root, HASH));
  assert.equal('dedup' in read(root).metadata, false);
  await withEnv('', () => buildIndex(root, HASH));
  assert.equal(read(root).metadata.dedup, 'exact');
  configure(root, { dedup: false });
  await withEnv('on', () => buildIndex(root, HASH));
  assert.equal(read(root).metadata.dedup, 'exact');

  await withEnv('1', async () => {
    await assert.rejects(async () => buildIndex(root, HASH), /KNOWLEDGE_DEDUP/);
    assert.equal(indexStatus(root).stale, true);
  });
  configure(root, { dedup: 'yes' });
  await assert.rejects(async () => buildIndex(root, HASH), /dedup.*true or false/);
  assert.equal(indexStatus(root).exists, true);
}));

test('an index without the dedup keys opens, and dedup off writes neither', () => fixture(async (root) => {
  vault(root, { notes: { a: 'same', b: 'same' } });
  const built = await buildIndex(root, HASH);
  const { metadata, groups } = read(root);
  assert.equal(metadata.schema_version, '5');
  assert.equal('dedup' in metadata || 'dedup_groups' in metadata, false);
  assert.equal('dedup' in built, false);
  assert.deepEqual(groups, []);
  const status = indexStatus(root);
  assert.equal(status.stale, false);
  assert.equal('dedup_folded' in status, false);
}));

test('status reports a changed switch or threshold as stale until a re-index, which embeds nothing', () => fixture(async (root) => {
  vault(root, { notes: { a: 'same', b: 'same', c: 'same' } });
  await buildIndex(root, HASH);
  const changes = [
    { dedup: true },
    { dedup: true, calibration: { 'hash/local-hash-v1:128': { dedup_cos: 0.9 } } },
    { dedup: true, calibration: { 'hash/local-hash-v1:128': { dedup_cos: 0.95 } } },
    { dedup: false },
  ];
  for (const config of changes) {
    configure(root, config);
    assert.equal(indexStatus(root).stale, true, JSON.stringify(config));
    const built = await buildIndex(root, HASH);
    assert.equal(built.embeddings_computed, 0);
    assert.equal(indexStatus(root).stale, false, JSON.stringify(config));
  }
  await withEnv('on', async () => {
    assert.equal(indexStatus(root).stale, true);
    await buildIndex(root, HASH);
    const status = indexStatus(root);
    assert.equal(status.stale, false);
    assert.equal(status.metadata.dedup, 'exact');
    assert.equal('dedup_groups' in status.metadata, false);
    assert.equal(status.dedup_folded, 2);
  });
}));

test('a re-index recomputes groups after the representative is deleted or a copy is edited', () => fixture(async (root) => {
  const config = { dedup: true };
  vault(root, { config, notes: { a: 'same', b: 'same', c: 'same' } });
  await buildIndex(root, HASH);
  assert.deepEqual(read(root).groups, [['note:a', 'note:b', 'note:c']]);
  await buildIndex(root, HASH);
  assert.deepEqual(read(root).groups, [['note:a', 'note:b', 'note:c']]);

  rmSync(join(root, 'notes', 'a.md'));
  vault(root, { notes: { b: 'same', c: 'same' } });
  await buildIndex(root, HASH);
  assert.deepEqual(read(root).groups, [['note:b', 'note:c']]);

  write(join(root, 'notes', 'c.md'), 'edited');
  assert.equal(indexStatus(root).stale, true);
  await buildIndex(root, HASH);
  assert.deepEqual(read(root).groups, []);
}));

test('folding deletes nothing: counts match dedup off, get finds a folded id, note files are untouched', () => fixture(async (root) => {
  vault(root, { notes: { a: 'same\n', b: 'same\n' }, chunks: [{ id: 'c1', text: 'p' }, { id: 'c2', text: 'p' }] });
  const files = ['notes/a.md', 'notes/b.md', '_knowledge/catalog.jsonl', '_rag/chunks.jsonl'];
  const bytes = () => files.map((file) => readFileSync(join(root, file), 'utf8'));
  const before = bytes();
  const off = await buildIndex(root, HASH);
  const offCounts = indexStatus(root).counts;
  configure(root, { dedup: true });
  const on = await buildIndex(root, HASH);
  assert.equal(on.dedup, 2);
  assert.equal(on.documents, off.documents);
  assert.deepEqual(indexStatus(root).counts, offCounts);
  assert.equal(getDocument(root, 'b').results[0].id, 'b');
  assert.equal(getDocument(root, 'c2').results[0].id, 'c2');
  assert.deepEqual(bytes(), before);
}));
