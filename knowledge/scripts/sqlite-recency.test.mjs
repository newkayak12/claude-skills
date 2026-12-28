import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { utimesSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fixture, jsonl, write } from './fixtures/engine-kit.mjs';
import { recencyEnabled } from './knowledge-config.mjs';
import { buildIndex, handleMcpMessage, searchIndex } from './sqlite-knowledge.mjs';

delete process.env.KNOWLEDGE_RECENCY;

const CLI = fileURLToPath(new URL('./sqlite-knowledge.mjs', import.meta.url));

// Every body has the same length, so `hits` (occurrences of the query word)
// alone decides the order with the signal off.
function body(hits) {
  return [...Array(hits).fill('zebra'), ...Array(30 - hits).fill('filler')].join(' ');
}

const note = (id, hits, meta = {}) => ({ id, hits, ...meta });

async function build(root, specs, chunks = []) {
  for (const { id, hits } of specs) write(join(root, 'notes', `${id}.md`), `# ${id}\n\n${body(hits)}\n`);
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(specs.map(({ id, hits: _hits, ...meta }) => (
    { id, path: `notes/${id}.md`, title: `note ${id}`, ...meta }))));
  if (chunks.length) write(join(root, '_rag', 'chunks.jsonl'), jsonl(chunks));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });
}

async function search(root, options = {}) {
  const found = await searchIndex(root, 'zebra', { limit: 50, ...options });
  return { ...found, ids: found.results.map((item) => item.id) };
}

// Asserts the off order first, so a signal that does nothing fails the test.
async function reorders(specs, off, on, options = {}) {
  await fixture(async (root) => {
    await build(root, specs);
    assert.deepEqual((await search(root, options)).ids, off, 'off');
    assert.deepEqual((await search(root, { ...options, recency: true })).ids, on, 'on');
  });
}

const same = { aliases: ['topic'] };
const at = (date, extra = {}) => ({ ...same, updated: date, ...extra });

test('a newer note goes above an older one of the same topic', async () => {
  await reorders([note('a', 9, at('2025-01-01')), note('b', 5, at('2026-01-01'))], ['a', 'b'], ['b', 'a']);
});

test('three notes of a topic come out strictly newest first', async () => {
  await reorders(
    [note('mid', 9, at('2025-06-01')), note('old', 6, at('2024-01-01')), note('new', 3, at('2026-01-01'))],
    ['mid', 'old', 'new'],
    ['new', 'mid', 'old'],
  );
  await reorders(
    [note('old', 9, at('2024-01-01')), note('new', 6, at('2026-01-01')), note('mid', 3, at('2025-06-01'))],
    ['old', 'new', 'mid'],
    ['new', 'mid', 'old'],
  );
});

test('updated beats date, and date is used without updated', async () => {
  await reorders(
    [note('a', 9, at('2025-01-01', { date: '2030-01-01' })), note('b', 5, { ...same, date: '2026-01-01' })],
    ['a', 'b'],
    ['b', 'a'],
  );
});

test('file times, captured_at and indexed_at are not dates', async () => fixture(async (root) => {
  await build(root, [
    note('a', 9, at('2025-01-01', { captured_at: '2030-01-01', indexed_at: '2030-01-01' })),
    note('b', 5, at('2026-01-01', { captured_at: '2001-01-01' })),
  ]);
  utimesSync(join(root, 'notes', 'a.md'), new Date('2030-01-01'), new Date('2030-01-01'));
  utimesSync(join(root, 'notes', 'b.md'), new Date('2001-01-01'), new Date('2001-01-01'));
  assert.deepEqual((await search(root)).ids, ['a', 'b']);
  assert.deepEqual((await search(root, { recency: true })).ids, ['b', 'a']);
}));

test('equal, missing and invalid dates keep the order', async () => {
  for (const [left, right] of [
    ['2026-01-01', '2026-01-01'],
    ['2026-03', '2026-03-01'],
    [undefined, '2026-01-01'],
    ['soon', '2026-01-01'],
    [20200101, '2026-01-01'],
    ['2026-01-01', '2026-02-31'],
    ['2025-01-01', '2026-01-01junk'],
  ]) {
    await reorders([note('a', 9, at(left)), note('b', 5, at(right))], ['a', 'b'], ['a', 'b']);
  }
});

test('a time without an offset is UTC on any machine', async () => {
  const before = process.env.TZ;
  try {
    for (const zone of ['Asia/Seoul', 'America/Los_Angeles']) {
      process.env.TZ = zone;
      await reorders(
        [note('a', 9, at('2026-03-01T09:00:00Z')), note('b', 5, at('2026-03-01T10:00'))],
        ['a', 'b'],
        ['b', 'a'],
      );
      await reorders(
        [note('a', 9, at('2026-03-01T10:00+09:00')), note('b', 5, at('2026-03-01T02:00'))],
        ['a', 'b'],
        ['b', 'a'],
      );
    }
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test('names match after normalizing; an empty name is no topic', async () => {
  for (const [left, right] of [['Café Plan', 'cafe\u0301   plan'], ['Release-Notes', 'release notes!']]) {
    await reorders(
      [note('a', 9, { title: left, updated: '2025-01-01' }), note('b', 5, { aliases: [right], updated: '2026-01-01' })],
      ['a', 'b'],
      ['b', 'a'],
    );
  }
  await reorders(
    [note('a', 9, { aliases: ['!!'], updated: '2025-01-01' }), note('b', 5, { aliases: ['??'], updated: '2026-01-01' })],
    ['a', 'b'],
    ['a', 'b'],
  );
});

test('different domains are not one topic; a missing domain matches any', async () => {
  await reorders(
    [note('a', 9, at('2025-01-01', { domain: 'sales' })), note('b', 5, at('2026-01-01', { domain: 'ops' }))],
    ['a', 'b'],
    ['a', 'b'],
  );
  await reorders(
    [note('a', 9, at('2025-01-01', { domain: 'sales' })), note('b', 5, at('2026-01-01'))],
    ['a', 'b'],
    ['b', 'a'],
  );
});

test('an unrelated note between two members keeps its slot', async () => {
  await reorders(
    [note('a', 9, at('2025-01-01')), note('x', 7, { updated: '2030-01-01' }), note('b', 5, at('2026-01-01'))],
    ['a', 'x', 'b'],
    ['b', 'x', 'a'],
  );
});

test('each linked group is redistributed over its own slots', async () => {
  const other = { aliases: ['other'] };
  await reorders(
    [
      note('a', 9, at('2024-01-01')),
      note('c', 7, { ...other, updated: '2026-01-01' }),
      note('d', 5, { ...other, updated: '2025-01-01' }),
      note('b', 3, at('2026-01-01')),
    ],
    ['a', 'c', 'd', 'b'],
    ['b', 'c', 'd', 'a'],
  );
});

test('sharing a name is not transitive', async () => {
  const notes = (middle) => [
    note('a', 9, { aliases: ['one'], updated: '2024-01-01' }),
    note('c', 7, { aliases: ['two'], updated: '2026-01-01' }),
    note('b', 5, { aliases: ['one', 'two'], updated: middle }),
  ];
  await reorders(notes(undefined), ['a', 'c', 'b'], ['a', 'c', 'b']);
  await reorders(notes('2027-01-01'), ['a', 'c', 'b'], ['b', 'a', 'c']);
});

test('a superseding note goes above the old one without dates, names or a shared domain', async () => {
  for (const supersedes of [' a ', ['a', 'nowhere']]) {
    await reorders(
      [note('a', 9, { domain: 'sales' }), note('b', 5, { domain: 'ops', supersedes })],
      ['a', 'b'],
      ['b', 'a'],
    );
  }
});

test('supersedes wins over contradicting dates, and date order gives way', async () => {
  await reorders([note('old', 9, at('2030-01-01')), note('new', 5, at('2020-01-01', { supersedes: 'old' }))],
    ['old', 'new'], ['new', 'old']);
  // b > c > a by date, but a replaces b: no order satisfies both.
  await reorders(
    [note('b', 9, at('2026-01-01')), note('c', 6, at('2025-01-01')), note('a', 3, at('2024-01-01', { supersedes: 'b' }))],
    ['b', 'c', 'a'],
    ['c', 'a', 'b'],
  );
});

test('a supersedes chain ends newest first; a cycle and a self-reference terminate', async () => {
  await reorders(
    [note('a', 9), note('b', 6, { supersedes: 'a' }), note('c', 3, { supersedes: ['b'] })],
    ['a', 'b', 'c'],
    ['c', 'b', 'a'],
  );
  await reorders([note('a', 9, { supersedes: 'a' })], ['a'], ['a']);
  // x and y replace each other; z, replaced by x and so by y too, stays below both.
  await reorders(
    [note('z', 9), note('x', 6, { supersedes: ['y', 'z'] }), note('y', 3, { supersedes: 'x' })],
    ['z', 'x', 'y'],
    ['x', 'y', 'z'],
  );
});

test('a date gives way only inside a cycle', async () => {
  await reorders(
    [
      note('old', 9, at('2020-01-01')),
      note('mid', 7, at('2023-01-01', { supersedes: 'other' })),
      note('newest', 5, at('2025-01-01')),
      note('other', 3, { ...same, supersedes: 'newest' }),
    ],
    ['old', 'mid', 'newest', 'other'],
    ['mid', 'other', 'newest', 'old'],
  );
  // a, b and c form a cycle; old is outside it and stays below all three.
  await reorders(
    [
      note('old', 9, at('2020-01-01')),
      note('b', 7, at('2026-01-01')),
      note('c', 5, at('2025-01-01')),
      note('a', 3, at('2024-01-01', { supersedes: 'b' })),
    ],
    ['old', 'b', 'c', 'a'],
    ['c', 'a', 'b', 'old'],
  );
});

test('a chain takes the slots of its old note, best first', async () => {
  for (const [older, newer] of [[{}, {}], [at('2026-01-01'), at('2020-01-01')]]) {
    await fixture(async (root) => {
      await build(root, [
        note('hub', 20, { type: 'relation', relation_type: 'contrast', participants: ['a', 'c'] }),
        note('a', 9, older),
        note('f1', 8),
        note('f2', 7),
        note('f3', 6),
        note('b', 2, { supersedes: 'a' }),
        note('c', 0, { ...newer, supersedes: 'b' }),
      ]);
      const off = await search(root, { limit: 4 });
      assert.ok(off.ids.indexOf('a') < off.ids.indexOf('f1'), off.ids.join());
      const on = await search(root, { limit: 4, recency: true });
      assert.deepEqual(on.ids, ['hub', 'f1', 'c', 'b']);
    });
  }
});

test('a chunk uses its parent note; group none keeps every newer row first', async () => fixture(async (root) => {
  await build(root, [note('a', 9, at('2025-01-01')), note('b', 5, at('2026-01-01'))], [
    { id: 'a-part', note_id: 'a', title: 'part', text: body(8) },
    { id: 'b-part', note_id: 'b', title: 'part', text: body(4) },
  ]);
  const notes = (found) => found.results.map((item) => item.note_id);
  const off = await search(root, { group: 'none' });
  assert.deepEqual(notes(off), ['a', 'a', 'b', 'b']);
  const on = await search(root, { group: 'none', recency: true });
  assert.deepEqual(notes(on), ['b', 'b', 'a', 'a']);
  const chunks = await search(root, { kind: 'chunk', recency: true });
  assert.deepEqual(chunks.ids, ['b-part', 'a-part']);
}));

test('a newer or superseding note just past the limit enters the window', async () => {
  for (const [older, newer] of [[at('2025-01-01'), at('2026-01-01')], [{}, { supersedes: 'old' }]]) {
    const specs = [note('old', 9, older), note('f1', 8), note('f2', 7), note('new', 6, newer)];
    await reorders(specs, ['old', 'f1', 'f2'], ['new', 'f1', 'f2'], { limit: 3 });
    await reorders(specs, ['old'], ['new'], { limit: 1 });
  }
});

test('a replacement beyond the pool of 50 is not pulled in', async () => fixture(async (root) => {
  const fillers = Array.from({ length: 49 }, (_, index) => note(`f${index}`, 9));
  await build(root, [note('old', 12), ...fillers, note('new', 1, { supersedes: 'old' })]);
  assert.equal((await search(root, { limit: 1, recency: true })).ids[0], 'old');
}));

test('a promoted replacement goes above its old note', async () => fixture(async (root) => {
  await build(root, [
    note('hub', 20, { type: 'relation', relation_type: 'contrast', participants: ['old', 'new'] }),
    note('old', 9),
    note('f1', 8),
    note('f2', 7),
    note('f3', 6),
    note('new', 0, { supersedes: 'old' }),
  ]);
  const off = await search(root, { limit: 4 });
  assert.ok(off.ids.indexOf('old') < off.ids.indexOf('f1'));
  const on = await search(root, { limit: 4, recency: true });
  assert.ok(on.relation_participant_promoted_ids.includes('new'), on.ids.join());
  assert.ok(on.ids.includes('old') && on.ids.indexOf('new') < on.ids.indexOf('old'), on.ids.join());
}));

const relation = (...participants) => note('hub', 20, { type: 'relation', relation_type: 'contrast', participants });
// old and new as a supersedes pair, then as a dated topic.
const pairs = [[{}, { supersedes: 'old' }], [at('2025-01-01'), at('2026-01-01')]];

test('both sides nominated: the cap never keeps the old note without its replacement', async () => {
  for (const [older, newer] of pairs) {
    const specs = [relation('old', 'new'), note('old', 9, older), note('new', 8, newer), note('f0', 7), note('f1', 6)];
    await reorders(specs, ['old'], ['new'], { limit: 1 });
    await reorders(specs, ['hub', 'old'], ['hub', 'new'], { limit: 2 });
    await reorders(
      [relation('old', 'new'), note('old', 9, older), note('f0', 8), note('f1', 7), note('new', 0, newer)],
      ['hub', 'old', 'new'],
      ['hub', 'f0', 'new'],
      { limit: 3 },
    );
  }
});

test('only the replacement nominated: the cap does not lose it', async () => {
  for (const [older, newer] of pairs) {
    await reorders(
      [
        relation('f3', 'f0', 'f1', 'new', 'f2'), note('old', 9, older), note('f3', 2), note('f0', 0),
        note('f1', 3), note('new', 1, newer), note('f4', 0), note('f2', 13),
      ],
      ['hub', 'old', 'f4', 'f3', 'f0'],
      ['hub', 'new', 'f4', 'f3', 'f0'],
      { limit: 5 },
    );
  }
});

test('only the old note nominated: its slot goes to the replacement', async () => {
  for (const [older, newer] of pairs) {
    await reorders(
      [
        relation('old', 'f1'), note('f0', 11), note('f4', 0), note('old', 3, older),
        note('new', 1, newer), note('f3', 0), note('f2', 3), note('f1', 1),
      ],
      ['hub', 'f0', 'old', 'f1'],
      ['hub', 'f0', 'new', 'f1'],
      { limit: 4 },
    );
  }
});

test('a note that recency brings back is not reported as evicted', async () => fixture(async (root) => {
  await build(root, [relation('old', 'new'), note('old', 9), note('new', 8, { supersedes: 'old' }), note('f0', 7)]);
  const on = await search(root, { limit: 2, recency: true });
  assert.deepEqual(on.ids, ['hub', 'new']);
  assert.deepEqual(on.relation_participant_evicted_ids.filter((id) => on.ids.includes(id)), []);
}));

// As at 54a046ce: a side nominated but cut by the cap is not reported as evicted.
test('signal off: evicted ids do not name a nominated side the cap cut', async () => fixture(async (root) => {
  const hub = (id, ...participants) => note(id, 29, { type: 'relation', relation_type: 'contrast', participants });
  await build(root, [
    note('n0', 19), note('n1', 12), note('n2', 16), note('n3', 13), note('n4', 1),
    hub('hub0', 'n4', 'n0', 'n2'), hub('hub1', 'n3', 'n4', 'n1', 'n0'),
  ]);
  const off = await search(root, { limit: 4 });
  assert.deepEqual(off.ids, ['hub0', 'hub1', 'n0', 'n4']);
  assert.deepEqual(off.relation_participant_evicted_ids, []);
}));

test('the recency key is present only when on',async () => fixture(async (root) => {
  await build(root, [note('a', 9, at('2025-01-01')), note('b', 5, at('2026-01-01'))]);
  const unset = await searchIndex(root, 'zebra');
  assert.ok(!('recency' in unset));
  assert.equal(JSON.stringify(await searchIndex(root, 'zebra', { recency: false })), JSON.stringify(unset));
  const on = await searchIndex(root, 'zebra', { recency: true });
  assert.deepEqual(on.recency, { applied: true, moved_ids: ['b', 'a'] });
}));

test('option beats env beats store config beats off', async () => fixture(async (root) => {
  assert.equal(recencyEnabled(root, {}, {}), false);
  write(join(root, '_knowledge', 'config.json'), JSON.stringify({ search: { recency: 'true' } }));
  assert.equal(recencyEnabled(root, {}, {}), false);
  write(join(root, '_knowledge', 'config.json'), JSON.stringify({ search: { recency: true } }));
  assert.equal(recencyEnabled(root, {}, {}), true);
  assert.equal(recencyEnabled(root, {}, { KNOWLEDGE_RECENCY: 'maybe' }), true);
  assert.equal(recencyEnabled(root, {}, { KNOWLEDGE_RECENCY: 'off' }), false);
  assert.equal(recencyEnabled(root, { recency: false }, { KNOWLEDGE_RECENCY: 'on' }), false);
  assert.equal(recencyEnabled(root, { recency: true }, { KNOWLEDGE_RECENCY: 'off' }), true);
  assert.equal(recencyEnabled(root, { recency: null }, { KNOWLEDGE_RECENCY: 'on' }), true);
}));

test('CLI --recency and the MCP argument reach the search', async () => fixture(async (root) => {
  await build(root, [note('a', 9, at('2025-01-01')), note('b', 5, at('2026-01-01'))]);
  const cli = (...args) => spawnSync(process.execPath, [CLI, 'search', 'zebra', '--root', root, ...args], { encoding: 'utf8' });
  const first = (run) => JSON.parse(run.stdout).results[0].id;
  assert.equal(first(cli('--recency', 'off')), 'a');
  assert.equal(first(cli('--recency', 'on')), 'b');
  const invalid = cli('--recency', 'maybe');
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /--recency must be on or off/);

  const call = async (recency) => (await handleMcpMessage({
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'knowledge_search', arguments: { query: 'zebra', recency } },
  }, { root, db: null })).result.structuredContent.results[0].id;
  assert.equal(await call(false), 'a');
  assert.equal(await call(true), 'b');
}));
