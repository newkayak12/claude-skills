import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fixture, jsonl, write } from './fixtures/engine-kit.mjs';
import { SCHEMA_VERSION, openSqlite, readMetadata } from './sqlite-db.mjs';
import { buildIndex, collectKnowledge, indexStatus, searchIndex } from './sqlite-knowledge.mjs';
import { parseYaml, vocabRows } from './sqlite-ontology.mjs';

const FILE = '_ontology/ontology.yml';
const CLI = fileURLToPath(new URL('./sqlite-knowledge.mjs', import.meta.url));
const YML = `classes:
  - name: SealListener
    label: Seal listening device
    synonyms: [zorbix quapple]
`;

// The variable is read on every call, so a test sets it around the calls it covers.
async function withOntology(value, run) {
  const before = process.env.KNOWLEDGE_ONTOLOGY;
  const set = (next) => {
    if (next === undefined) delete process.env.KNOWLEDGE_ONTOLOGY;
    else process.env.KNOWLEDGE_ONTOLOGY = next;
  };
  set(value);
  try {
    return await run();
  } finally {
    set(before);
  }
}

function vault(root, notes) {
  for (const note of notes) write(join(root, 'notes', `${note.id}.md`), `${note.body}\n`);
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(notes.map(({ body, ...record }) => ({
    path: `notes/${record.id}.md`, title: record.id, ...record,
  }))));
}

const NOTES = [
  { id: 'listener', title: 'Field kit', body: 'The seal listening device is charged overnight.' },
  { id: 'tides', title: 'Tide tables', body: 'High water is logged twice a day.' },
];

const config = (root, value) => write(join(root, '_knowledge', 'config.json'), JSON.stringify(value));
const ids = async (root, query) => (await searchIndex(root, query)).results.map((item) => item.id);
const found = async (root, query, id) => (await searchIndex(root, query)).results
  .some((item) => item.id === id && item.lexical_match);
const matched = async (root, query) => (await searchIndex(root, query)).concept_matches ?? [];

// Builds `notes` with `yml` in place and runs with the feature forced on.
function withVault(notes, yml, run) {
  return fixture(async (root) => {
    vault(root, notes);
    write(join(root, FILE), yml);
    await withOntology(FILE, async () => {
      await buildIndex(root);
      await run(root);
    });
  });
}

function cli(root, ontology, ...args) {
  const env = { ...process.env, KNOWLEDGE_ONTOLOGY: ontology ?? '' };
  const done = spawnSync(process.execPath, [CLI, ...args, '--root', root], { encoding: 'utf8', env });
  assert.equal(done.status, 0, done.stderr);
  return {
    out: done.stdout.replace(/"indexed_at": "[^"]*"/g, '"indexed_at": ""'),
    warnings: done.stderr.split('\n').filter((line) => line.startsWith('knowledge: ontology')),
  };
}

test('a synonym question finds the note that holds only the label', () => fixture(async (root) => {
  vault(root, NOTES);
  await withOntology(FILE, async () => {
    await buildIndex(root);
    assert.equal(await found(root, 'zorbix quapple', 'listener'), false, 'without the file');
    write(join(root, FILE), YML);
    await buildIndex(root);
    assert.equal(await found(root, 'zorbix quapple', 'listener'), true, 'with the file');
  });
}));

test('no file at the default location is silent, for ontology: true and unset', () => fixture(async (root) => {
  vault(root, NOTES);
  const commands = [['index', '--no-reuse-embeddings'], ['status'], ['search', 'zorbix quapple seal']];
  const run = () => commands.map((args) => cli(root, null, ...args));
  const unset = run();
  config(root, { ontology: true });
  const on = run();
  assert.deepEqual(on.map((item) => item.warnings), [[], [], []]);
  assert.deepEqual(on.map((item) => item.out), unset.map((item) => item.out));
  assert.equal(JSON.parse(on[0].out).ontology, undefined);
  assert.equal(JSON.parse(on[1].out).stale, false);
}));

test('a note the concept names ranks above one that only mentions the label in its body', () => withVault([
  { id: 'mention', title: 'Calibration schedule', body: 'Calibration schedule. The seal listening device is mentioned.' },
  { id: 'named', title: 'Seal listening device', body: 'Kept in the shed.' },
], YML, async (root) => {
  const query = 'zorbix quapple calibration schedule';
  await withOntology('off', async () => assert.equal((await ids(root, query))[0], 'mention'));
  const result = await searchIndex(root, query);
  assert.deepEqual(result.results.map((item) => item.id), ['named', 'mention']);
  assert.deepEqual(result.concept_matches, [{ term: 'zorbix quapple', labels: ['Seal listening device'] }]);
  // Lexical weight x 0.35 x 1/(60 + rank), rank from 1, on top of the lexical term.
  assert.equal(result.results[0].score, Number((1 / 62 + 0.35 / 61).toFixed(8)));
}));

test('a note that carries the synonym as a curated alias keeps its rank', () => withVault([
  { id: 'owner', title: 'Buoy notes', aliases: ['zorbix quapple'], body: 'Notes on the buoy.' },
  { id: 'titled', title: 'Seal listening device', body: 'Kept in the shed.' },
  { id: 'mention', title: 'Inventory', body: 'One seal listening device in stock.' },
], YML, async (root) => {
  await withOntology('off', async () => assert.equal((await ids(root, 'zorbix quapple'))[0], 'owner'));
  const on = await ids(root, 'zorbix quapple');
  assert.equal(on[0], 'owner');
  assert.deepEqual([...on].sort(), ['mention', 'owner', 'titled']);
}));

// A semantic lead plus the lexical gain of a label note outweighs the concept
// term, so the order itself has to hold. The hash provider has semantic weight 0
// unless a lexical weight is given.
test('with semantic weight, a note that carries the synonym as an alias never ranks lower', () => withVault([
  {
    id: 'owner',
    title: 'Buoy notes',
    aliases: ['zorbix quapple'],
    body: Array.from({ length: 200 }, (_, index) => `ballast${index}`).join(' '),
  },
  ...['shed', 'raft', 'pier'].map((id) => ({ id, title: 'Seal listening device', body: `Kept at the ${id}.` })),
  { id: 'mention', title: 'Inventory', body: 'One seal listening device in stock.' },
], YML, async (root) => {
  const search = async (lexicalWeight) => (await searchIndex(root, 'zorbix quapple', { lexicalWeight }))
    .results.map((item) => item.id);
  for (const lexicalWeight of [0.3, 0.5]) {
    const off = await withOntology('off', () => search(lexicalWeight));
    const on = await search(lexicalWeight);
    assert.ok(on.indexOf('owner') >= 0 && on.indexOf('owner') <= off.indexOf('owner'), `${lexicalWeight}: ${off} -> ${on}`);
    assert.deepEqual([...on].sort(), ['mention', 'owner', 'pier', 'raft', 'shed'], `${lexicalWeight}`);
  }
}));

// Only a curated alias protects a place. A word that is common in titles or
// summaries would otherwise shut the label notes out of a full result window.
test('a synonym that is only a title or summary word does not hold its notes above the label notes', async () => {
  const trips = (field) => [
    ...Array.from({ length: 8 }, (_, index) => ({
      id: `trip${index}`,
      title: field === 'title' ? `Raft trip ${index}` : `Trip ${index}`,
      ...(field === 'summary' ? { summary: 'A raft trip.' } : {}),
      body: 'The route was walked.',
    })),
    { id: 'shed', title: 'Seal listening device', body: 'Kept in the shed.' },
    { id: 'pier', title: 'Seal listening device', body: 'Kept at the pier.' },
  ];
  for (const [field, chunked] of [['title', false], ['title', true], ['summary', false]]) {
    await fixture(async (root) => {
      const notes = trips(field);
      vault(root, notes);
      if (chunked) {
        write(join(root, '_rag', 'chunks.jsonl'), jsonl(notes.map(({ id, body }) => ({ id: `${id}-1`, note_id: id, text: body }))));
      }
      write(join(root, FILE), 'classes:\n  - name: SealListener\n    label: Seal listening device\n    synonyms: [raft]\n');
      await withOntology(FILE, async () => {
        await buildIndex(root);
        const search = async () => (await searchIndex(root, 'raft', { lexicalWeight: 1 }))
          .results.map((item) => item.note_id);
        const labelled = (list) => list.some((id) => id === 'shed' || id === 'pier');
        assert.equal(labelled(await withOntology('off', search)), false, `${field}, chunked ${chunked}: off`);
        assert.equal(labelled(await search()), true, `${field}, chunked ${chunked}: on`);
      });
    });
  }
});

test('an alias owner split into chunks keeps its rank, by user_terms of its parent note too', () => fixture(async (root) => {
  const notes = [
    { id: 'owner', title: 'Buoy notes', user_terms: ['zorbix quapple'], body: 'Notes on the buoy.' },
    ...['shed', 'raft', 'pier'].map((id) => ({ id, title: 'Seal listening device', body: `Kept at the ${id}.` })),
  ];
  vault(root, notes);
  write(join(root, '_rag', 'chunks.jsonl'), jsonl([1, 2, 3].map((part) => ({
    id: `owner-${part}`, note_id: 'owner', text: `Buoy part ${part}.`,
  }))));
  write(join(root, FILE), YML);
  await withOntology(FILE, async () => {
    await buildIndex(root);
    for (const lexicalWeight of [0.3, 1]) {
      const search = async (group) => (await searchIndex(root, 'zorbix quapple', { lexicalWeight, group }))
        .results.map((item) => item.note_id);
      for (const group of ['note', 'none']) {
        const off = await withOntology('off', () => search(group));
        const on = await search(group);
        assert.ok(on.indexOf('owner') >= 0 && on.indexOf('owner') <= off.indexOf('owner'), `${lexicalWeight} ${group}: ${off} -> ${on}`);
      }
    }
  });
}));

const MATCHING = `classes:
  - name: SealListener
    label: Seal listening device
    synonyms: [zorbix quapple, seal ear, 결재, 왁자 지껄, q, PAY-AUTH, API]
  - name: Ear
    label: Listening organ
    synonyms: [quapple]
`;

test('matching takes whole words: case, spacing, punctuation and Korean particles', () => withVault(NOTES, MATCHING, async (root) => {
  const label = 'Seal listening device';
  for (const [query, term] of [
    ['ZORBIX Quapple', 'zorbix quapple'],
    ['zorbix  \t\n quapple', 'zorbix quapple'],
    ['(zorbix, quapple)?', 'zorbix quapple'],
    ['결재를 확인', '결재'],
    ['왁자 지껄은', '왁자 지껄'],
    ['where is the seal ear', 'seal ear'],
    ['pay-auth status', 'pay auth'],
    ['API를 확인', 'api'],
  ]) assert.deepEqual(await matched(root, query), [{ term, labels: [label] }], query);
  // The longer match wins over the one inside it; on its own the short one counts.
  assert.deepEqual(await matched(root, 'quapple'), [{ term: 'quapple', labels: ['Listening organ'] }]);
  for (const query of ['zorbix', 'seal earring', 'zorbix quapples', '결재자', 'q', 'apis']) {
    assert.deepEqual(await matched(root, query), [], query);
  }
}));

test('a question that already uses the only label gives the output it has without the ontology', () => withVault(NOTES, YML, async (root) => {
  const query = 'where is the Seal Listening Device';
  const on = await searchIndex(root, query);
  await withOntology('off', async () => assert.deepEqual(on, await searchIndex(root, query)));
}));

test('a language map links its languages, and evidence is judged on the question alone', () => withVault([
  { id: 'pay', title: 'Payments', body: 'Payment Authorization happens before capture.' },
], `classes:
  Approval:
    label: { ko: 결제 승인, en: Payment Authorization }
`, async (root) => {
  assert.deepEqual(await matched(root, '결제 승인이 언제'), [{ term: '결제 승인', labels: ['Payment Authorization'] }]);
  const on = await searchIndex(root, '결제 승인');
  assert.equal(on.results[0].id, 'pay');
  await withOntology('off', async () => assert.deepEqual((await searchIndex(root, '결제 승인')).evidence, on.evidence));
}));

test('a long question keeps every original token', () => withVault([
  ...NOTES,
  { id: 'last', title: 'Ledger', body: 'word23 is written here.' },
], YML, async (root) => {
  const query = `zorbix quapple ${Array.from({ length: 28 }, (_, index) => `word${index + 2}`).join(' ')}`;
  assert.equal(await found(root, query, 'last'), true);
  assert.equal(await found(root, query, 'listener'), true);
}));

test('the reader takes the YAML forms an ontology is written in', () => {
  const source = [
    '---', '# comment', 'classes:', '- name: A   # trailing', '  label: "x: \\"y\\" \\u00e9"',
    "  synonyms: ['it''s', b c,", '    d]', '  map: { ko: 가, en: a }', '  literal: |', '    one', '    two',
    '', '  folded: >-', '    one', '    two', '', '    three', '  long: first', '    second',
    '  quoted: "first', '    second"', '  empty:', '  none: ~', '  nested:', '    deep:', '      - - x', '        - y',
    'relations:', '  R:', '    label: r', '...',
  ].join('\r\n');
  assert.deepEqual(parseYaml(`\uFEFF${source}`), {
    classes: [{
      name: 'A', label: 'x: "y" é', synonyms: ["it's", 'b c', 'd'], map: { ko: '가', en: 'a' },
      literal: 'one\ntwo\n', folded: 'one two\nthree', long: 'first second', quoted: 'first second',
      empty: null, none: null, nested: { deep: [['x', 'y']] },
    }],
    relations: { R: { label: 'r' } },
  });
  assert.deepEqual(parseYaml('a: [x,\n\n  y,\n  z,\n  w, "v\n  u"]\nb: 1'), { a: ['x', 'y', 'z', 'w', 'v u'], b: '1' });
  assert.equal(parseYaml(''), null);
  assert.equal(parseYaml('# only a comment\n'), null);
  assert.equal(vocabRows(parseYaml('version: 1\n')).rows.length, 0);
});

test('unsupported or malformed YAML is an error with its line', () => {
  for (const [source, line] of [
    ['a: &x 1', 1], ['a: 1\nb: *x', 2], ['a: !!str 1', 1], ['a:\n  <<: {b: 1}', 2], ['a:\n\tb: 1', 2],
    ['a: 1\n---\nb: 2', 2], ['a: [x, y\nb: 1', 1], ['a: "open', 1], ['a: b: c', 1], ['a: 1\n  b: 2', 2],
    ['a:\n  - x\n y: 1', 3], ['a: [&x 1]', 1], ['? a\n: b', 1], ['a: "x" y', 1],
  ]) assert.throws(() => parseYaml(source), new RegExp(`^Error: line ${line}:`), JSON.stringify(source));
});

test('list and map sections, string and language-map synonyms, and conflicts', () => {
  const built = vocabRows(parseYaml(`classes:
  Order:
    synonyms: purchase
  Invoice:
    labels: [Invoice, Bill]
    aliases: { ko: 청구서, en: [order] }
relationships:
  - id: DEPENDS_ON
    label: depends on
    synonyms: [relies on]
`));
  assert.deepEqual(
    built.rows.map((row) => `${row.term}|${row.concept}|${row.label}`).sort(),
    [
      'bill|Invoice|Bill', 'bill|Invoice|Invoice', 'depends on|DEPENDS_ON|depends on', 'invoice|Invoice|Bill',
      'invoice|Invoice|Invoice', 'order|Order|Order', 'purchase|Order|Order', 'relies on|DEPENDS_ON|depends on',
      '청구서|Invoice|Bill', '청구서|Invoice|Invoice',
    ],
  );
  // "order" is Order's own label, so Invoice may not claim it.
  assert.deepEqual([built.concepts, built.conflicts, built.longest], [3, 1, 2]);
});

test('a file that cannot be used is reported, leaves a working index, and fixing it makes the index stale', () => fixture(async (root) => {
  vault(root, NOTES);
  const path = join(root, FILE);
  const broken = async (name, value, pattern) => {
    const index = cli(root, value, 'index');
    assert.match(JSON.parse(index.out).ontology.error, pattern, name);
    assert.equal(index.warnings.length, 1, name);
    await withOntology(value, async () => {
      assert.equal((await indexStatus(root)).stale, false, name);
      assert.ok((await ids(root, 'seal')).includes('listener'), name);
    });
  };
  const staleAfter = async (value, name) => withOntology(value, async () => assert.equal((await indexStatus(root)).stale, true, name));

  write(path, 'classes:\n  - name: [unclosed\n\t label: x\n');
  await broken('malformed', FILE, /line \d+:/);
  write(path, 'classes: &all\n  - name: A\n');
  await broken('unsupported', FILE, /line 1: anchors/);
  write(path, YML);
  await staleAfter(FILE, 'fixed');

  rmSync(path);
  mkdirSync(path);
  await broken('directory', FILE, /EISDIR/);
  rmSync(path, { recursive: true });
  write(path, YML);
  await staleAfter(FILE, 'directory replaced');

  // Root reads a file whatever its mode says.
  if (process.getuid?.() !== 0) {
    chmodSync(path, 0o000);
    await broken('unreadable', FILE, /EACCES/);
    chmodSync(path, 0o644);
    await staleAfter(FILE, 'readable again');
  }

  await broken('outside', '../outside.yml', /outside the store/);
  await staleAfter(FILE, 'inside the store');
  await fixture((elsewhere) => {
    write(join(elsewhere, 'linked.yml'), YML);
    rmSync(path);
    symlinkSync(join(elsewhere, 'linked.yml'), path);
    return broken('symlink out of the store', FILE, /outside the store/);
  });
  rmSync(path);
  write(path, YML);
  await staleAfter(FILE, 'link replaced');
  await broken('missing', '_ontology/none.yml', /not found/);
  write(join(root, '_ontology/none.yml'), YML);
  await staleAfter('_ontology/none.yml', 'created');

  for (const empty of ['', 'version: 1\n']) {
    write(path, empty);
    assert.deepEqual(JSON.parse(cli(root, FILE, 'index').out).ontology, { concepts: 0, terms: 0, conflicts: 0 });
  }
  config(root, {});
  write(join(root, '_knowledge', 'config.json'), '{ not json');
  await withOntology(undefined, () => assert.doesNotThrow(() => collectKnowledge(root)));
}));

test('adding, editing and deleting the file makes the index stale; a reindex re-embeds nothing', () => fixture(async (root) => {
  vault(root, NOTES);
  const stored = () => {
    const db = openSqlite(join(root, '.knowledge', 'knowledge.sqlite'), { readOnly: true });
    try {
      const table = db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'vocab'").get().n;
      return [Number(table), Boolean(readMetadata(db).ontology), readMetadata(db).schema_version];
    } finally {
      db.close();
    }
  };
  await withOntology(FILE, async () => {
    await buildIndex(root);
    for (const [name, change, expected] of [
      ['add', () => write(join(root, FILE), YML), [1, true, '5']],
      ['edit', () => write(join(root, FILE), YML.replace('zorbix', 'vexnar')), [1, true, '5']],
      ['delete', () => rmSync(join(root, FILE)), [0, false, '5']],
    ]) {
      change();
      assert.equal((await indexStatus(root)).stale, true, name);
      assert.equal((await buildIndex(root)).embeddings_computed, 0, name);
      assert.equal((await indexStatus(root)).stale, false, name);
      assert.deepEqual(stored(), expected, name);
    }
  });
  assert.equal(SCHEMA_VERSION, '5');
}));

test('switched off by the variable or the config, the output is that of a store without the file', () => fixture(async (root) => {
  vault(root, NOTES);
  const commands = [['index', '--no-reuse-embeddings'], ['status'], ['search', 'zorbix quapple seal']];
  const run = (value) => commands.map((args) => cli(root, value, ...args).out);
  const without = run(null);
  write(join(root, FILE), YML);
  assert.deepEqual(run('off'), without);
  config(root, { ontology: false });
  assert.deepEqual(run(null), without);
  // Built with the feature on, searched with it off.
  config(root, { ontology: true });
  cli(root, null, 'index');
  assert.equal(JSON.parse(cli(root, null, ...commands[2]).out).concept_matches.length, 1);
  assert.equal(cli(root, 'off', ...commands[2]).out, without[2]);
  config(root, { ontology: false });
  assert.equal(cli(root, null, ...commands[2]).out, without[2]);
  config(root, { ontology: FILE });
  assert.equal(JSON.parse(cli(root, null, ...commands[2]).out).concept_matches.length, 1);
}));

test('unset is off, and an index built without a vocabulary still searches', () => fixture(async (root) => {
  vault(root, NOTES);
  write(join(root, FILE), YML);
  await withOntology(undefined, async () => {
    assert.equal((await buildIndex(root)).ontology, undefined);
    assert.deepEqual(await matched(root, 'zorbix quapple'), []);
  });
  await withOntology(FILE, async () => assert.deepEqual(await matched(root, 'zorbix quapple'), []));
}));

test('the engine reads the example in ontology-builder as written', () => {
  const skill = readFileSync(new URL('../skills/ontology-builder/SKILL.md', import.meta.url), 'utf8');
  const example = /## ontology\.yml Shape[\s\S]*?```yaml\n([\s\S]*?)```/.exec(skill)[1];
  const built = vocabRows(parseYaml(example));
  assert.deepEqual([built.concepts, built.terms, built.conflicts], [2, 6, 0]);
  assert.ok(built.rows.some((row) => row.term === 'pay auth' && row.label === '결제 승인'));
});
