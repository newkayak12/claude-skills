import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { fixture, jsonl, rerankerStub, write } from './fixtures/engine-kit.mjs';
import { calibrateEvidence, judgeEvidence } from './sqlite-evidence.mjs';
import { openSqlite, readMetadata } from './sqlite-db.mjs';
import { buildIndex, parseArgs, searchIndex } from './sqlite-knowledge.mjs';

process.env.KNOWLEDGE_SQLITE_VECTOR = 'off';
const ENV = ['KNOWLEDGE_EVIDENCE_MIN_COS', 'KNOWLEDGE_EVIDENCE_LEXICAL_SHARE', 'KNOWLEDGE_EVIDENCE_RARE_SHARE'];
for (const name of ENV) delete process.env[name];

const HANGUL = /\p{Script=Hangul}/u;
// A unit vector whose cosine with the document vector [1, 0] is `cos`.
const at = (cos) => [cos, Math.sqrt(1 - cos * cos)];
const isDocument = (text) => text.includes('\n');

// An ollama-shaped endpoint: documents are [1, 0], every other input is `query(text)`.
async function stub(run, { query = () => at(0.5), fail = () => false } = {}) {
  const seen = { asked: [] };
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const { input } = JSON.parse(body);
      if (!isDocument(input[0])) {
        seen.asked.push(input[0]);
        if (fail(input[0], seen.asked.length)) {
          response.writeHead(500).end('stub\nrefuses');
          return;
        }
      }
      response.end(JSON.stringify({ embeddings: input.map((text) => (isDocument(text) ? [1, 0] : query(text))) }));
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const close = () => new Promise((done) => {
    server.closeAllConnections();
    server.close(done);
  });
  try {
    return await run({ ollamaUrl: `http://127.0.0.1:${server.address().port}`, seen, close });
  } finally {
    if (server.listening) await close();
  }
}

// Ten notes; only the first two hold the identifier and the Korean stock words.
function notes(root) {
  const bodies = Array.from({ length: 10 }, (_, index) => `common words about harbour work number${index}`);
  bodies[0] += ' TB-409 shackle';
  bodies[1] += ' 재고를 확인하고 재고 수량을 적는다';
  bodies.forEach((body, index) => write(join(root, 'notes', `n${index}.md`), `# Note ${index}\n\n${body}\n`));
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(bodies.map((_, index) => ({
    id: `n${index}`, path: `notes/n${index}.md`, title: `Note ${index}`,
  }))));
  write(join(root, '_rag', 'chunks.jsonl'), jsonl([{ id: 'c0', note_id: 'n2', text: 'a passage about tides' }]));
}

const options = (ollamaUrl, extra = {}) => ({ provider: 'ollama', model: 'stub-model', ollamaUrl, ...extra });

async function captured(run) {
  const lines = [];
  const original = process.stderr.write;
  process.stderr.write = (text) => { lines.push(String(text)); return true; };
  try {
    return { result: await run(), lines };
  } finally {
    process.stderr.write = original;
  }
}

function metadataOf(path) {
  const db = openSqlite(path, { readOnly: true });
  try {
    return readMetadata(db);
  } finally {
    db.close();
  }
}

const database = (root) => join(root, '.knowledge', 'knowledge.sqlite');
const floorOf = (root) => JSON.parse(metadataOf(database(root)).evidence_floor);

// English probe i scores (i + 1) / 100, every Korean probe 0.5: two different floors.
function spread() {
  let english = 0;
  const scores = new Map();
  return (text) => {
    if (HANGUL.test(text)) return at(0.5);
    if (!scores.has(text)) scores.set(text, (english += 1) / 100);
    return at(scores.get(text));
  };
}

test('the floor is median plus one scaled MAD of 16 probes, separate for Hangul', () => fixture(async (root) => {
  notes(root);
  await stub(async ({ ollamaUrl, seen }) => {
    await buildIndex(root, options(ollamaUrl));
    assert.equal(seen.asked.length, 32);
    const floor = floorOf(root);
    // median 0.085 and MAD 0.04 of 0.01 .. 0.16, both averaging the two middle values
    assert.ok(Math.abs(floor.other - (0.085 + 1.4826 * 0.04)) < 1e-6, String(floor.other));
    assert.ok(Math.abs(floor.hangul - 0.5) < 1e-6, String(floor.hangul));
  }, { query: spread() });
}));

test('a query is held to the floor of its language; constant vectors are not weak', () => fixture(async (root) => {
  notes(root);
  const probes = spread();
  const query = (text) => (text.startsWith('zzqx') || text.startsWith('없는') ? at(0.3) : probes(text));
  await stub(async ({ ollamaUrl }) => {
    await buildIndex(root, options(ollamaUrl));
    const english = (await searchIndex(root, 'zzqx vvkw', options(ollamaUrl))).evidence;
    assert.equal(english.weak, false);
    assert.equal(english.thresholds.top_cos, floorOf(root).other);
    const korean = (await searchIndex(root, '없는말 낯선말', options(ollamaUrl))).evidence;
    assert.equal(korean.weak, true);
    assert.equal(korean.reason, null);
    assert.equal(korean.thresholds.top_cos, floorOf(root).hangul);
    assert.ok(Math.abs(korean.top_cos - 0.3) < 1e-6);
    // Equal to the floor is not below it.
    const same = (await searchIndex(root, '어떤 낯선말', options(ollamaUrl))).evidence;
    assert.equal(same.weak, false);
  }, { query });
}));

test('evidence has its six keys, and an exact identifier keeps a low cosine from being weak', () => fixture(async (root) => {
  notes(root);
  await stub(async ({ ollamaUrl }) => {
    await buildIndex(root, options(ollamaUrl));
    const found = await searchIndex(root, 'TB-409', options(ollamaUrl, { evidenceMinCos: 0.9 }));
    assert.deepEqual(Object.keys(found.evidence).sort(), ['lexical_hit', 'rare_terms', 'reason', 'thresholds', 'top_cos', 'weak']);
    assert.equal(found.evidence.reason, null);
    assert.deepEqual(found.evidence.thresholds, { top_cos: 0.9, lexical_share: 0.5, rare_share: 0.1 });
    assert.ok(found.evidence.top_cos < 0.9);
    assert.equal(found.evidence.lexical_hit, true);
    assert.equal(found.evidence.weak, false);
    assert.deepEqual(found.evidence.rare_terms, ['tb', '409']);
  });
}));

test('option beats env beats default, and an invalid env value is ignored', () => fixture(async (root) => {
  notes(root);
  await stub(async ({ ollamaUrl }) => {
    await buildIndex(root, options(ollamaUrl));
    const thresholds = async (extra) => (await searchIndex(root, 'shackle', options(ollamaUrl, extra))).evidence.thresholds;
    const plain = await thresholds();
    assert.deepEqual(plain, { top_cos: floorOf(root).other, lexical_share: 0.5, rare_share: 0.1 });
    try {
      const [cos, lexical, rare] = ENV;
      Object.assign(process.env, { [cos]: '0.2', [lexical]: '0.6', [rare]: '0.3' });
      assert.deepEqual(await thresholds(), { top_cos: 0.2, lexical_share: 0.6, rare_share: 0.3 });
      assert.deepEqual(await thresholds({ evidenceMinCos: 0.4, evidenceLexicalShare: 0.7, evidenceRareShare: 0.2 }),
        { top_cos: 0.4, lexical_share: 0.7, rare_share: 0.2 });
      for (const value of ['abc', '', '7']) {
        Object.assign(process.env, { [cos]: value, [lexical]: value, [rare]: value });
        assert.deepEqual(await thresholds(), plain, JSON.stringify(value));
      }
    } finally {
      for (const name of ENV) delete process.env[name];
    }
  });
}));

test('the CLI flags set the option keys and reject an invalid value', () => {
  const parsed = parseArgs(['search', 'q', '--evidence-min-cos', '-0.1', '--evidence-lexical-share', '0.6',
    '--evidence-rare-share', '0']);
  assert.deepEqual([parsed.evidenceMinCos, parsed.evidenceLexicalShare, parsed.evidenceRareShare], [-0.1, 0.6, 0]);
  for (const flag of ['--evidence-min-cos', '--evidence-lexical-share', '--evidence-rare-share']) {
    for (const value of ['abc', '7', ' ']) assert.throws(() => parseArgs(['search', 'q', flag, value]), new RegExp(flag));
  }
});

test('particle forms of one word count a document once', () => fixture(async (root) => {
  notes(root);
  await buildIndex(root, { provider: 'hash' });
  const found = await searchIndex(root, '재고를');
  assert.deepEqual(found.evidence.rare_terms, ['재고를']);
}));

test('hash does not judge: weak is false with a reason, whatever override is set', () => fixture(async (root) => {
  notes(root);
  await captured(() => buildIndex(root, { provider: 'hash' }));
  assert.equal(metadataOf(database(root)).evidence_floor, undefined);
  for (const evidenceMinCos of [0, 1]) {
    const nothing = (await searchIndex(root, 'zzqx vvkw', { evidenceMinCos })).evidence;
    assert.deepEqual([nothing.weak, nothing.lexical_hit, nothing.rare_terms], [false, false, []]);
    assert.match(nothing.reason, /hash/);
    assert.equal(nothing.thresholds.top_cos, null);
    assert.equal(typeof nothing.top_cos, 'number');
  }
  const rare = (await searchIndex(root, 'shackle zzqx vvkw')).evidence;
  assert.deepEqual([rare.lexical_hit, rare.weak, rare.rare_terms], [false, false, ['shackle']]);
  const none = (await searchIndex(root, 'shackle', { domain: 'absent' })).evidence;
  assert.deepEqual([none.weak, none.reason], [true, null]);
}));

test('filters scope top_cos and the term counts, and no results is weak', () => fixture(async (root) => {
  notes(root);
  await stub(async ({ ollamaUrl }) => {
    await buildIndex(root, options(ollamaUrl));
    const chunk = (await searchIndex(root, 'shackle', options(ollamaUrl, { kind: 'chunk' }))).evidence;
    assert.deepEqual([chunk.rare_terms, chunk.lexical_hit], [[], false]);
    assert.equal(typeof chunk.top_cos, 'number');
    const none = (await searchIndex(root, 'shackle', options(ollamaUrl, { domain: 'absent' }))).evidence;
    assert.deepEqual([none.weak, none.top_cos], [true, null]);
  });
}));

test('evidence survives a rerank', () => fixture(async (root) => {
  notes(root);
  await stub(async ({ ollamaUrl }) => {
    await buildIndex(root, options(ollamaUrl));
    const reranker = await rerankerStub(({ documents }) => ({
      status: 200, body: { results: documents.map((_, index) => ({ index, relevance_score: index })) },
    }));
    try {
      const found = await searchIndex(root, 'shackle', options(ollamaUrl, { rerankerUrl: reranker.url }));
      assert.equal(found.reranked, true);
      assert.equal(found.evidence.lexical_hit, true);
    } finally {
      await reranker.close();
    }
  });
}));

test('the cosine threshold changes the judgement and never the results', () => fixture(async (root) => {
  notes(root);
  await stub(async ({ ollamaUrl }) => {
    await buildIndex(root, options(ollamaUrl));
    const [low, high] = [];
    const runs = [low, high];
    try {
      for (const [index, value] of ['0', '1'].entries()) {
        process.env.KNOWLEDGE_EVIDENCE_MIN_COS = value;
        runs[index] = await searchIndex(root, 'zzqx vvkw', options(ollamaUrl));
      }
    } finally {
      delete process.env.KNOWLEDGE_EVIDENCE_MIN_COS;
    }
    assert.deepEqual(runs.map((run) => run.evidence.weak), [false, true]);
    assert.deepEqual(runs[0].results, runs[1].results);
  });
}));

test('an index without the floor is judged weak only when it returns nothing', () => fixture(async (root) => {
  notes(root);
  await stub(async ({ ollamaUrl }) => {
    await buildIndex(root, options(ollamaUrl));
    const db = openSqlite(database(root));
    db.prepare("DELETE FROM metadata WHERE key = 'evidence_floor'").run();
    db.close();
    const found = (await searchIndex(root, 'zzqx vvkw', options(ollamaUrl))).evidence;
    assert.deepEqual([found.weak, found.thresholds.top_cos, typeof found.top_cos], [false, null, 'number']);
    const none = (await searchIndex(root, 'zzqx', options(ollamaUrl, { domain: 'absent' }))).evidence;
    assert.equal(none.weak, true);
  });
}));

test('a failed probe stops calibration with one stderr line and the build succeeds', () => fixture(async (root) => {
  notes(root);
  await stub(async ({ ollamaUrl, seen }) => {
    const { result, lines } = await captured(() => buildIndex(root, options(ollamaUrl)));
    assert.equal(result.documents, 11);
    assert.equal(seen.asked.length, 3);
    assert.equal(lines.length, 1, lines.join(''));
    assert.match(lines[0], /^knowledge: evidence floor not calibrated.*\n$/);
    assert.equal(lines[0].indexOf('\n'), lines[0].length - 1);
    assert.equal(metadataOf(database(root)).evidence_floor, undefined);
  }, { fail: (_, count) => count >= 3 });
}));

test('with every document cached and the server down, a rebuild keeps the floor and search is lexical', () => fixture(async (root) => {
  notes(root);
  await stub(async ({ ollamaUrl, close }) => {
    await buildIndex(root, options(ollamaUrl));
    const floor = floorOf(root);
    await close();
    const { result, lines } = await captured(() => buildIndex(root, options(ollamaUrl)));
    assert.equal(result.embeddings_computed, 0);
    assert.deepEqual(lines, []);
    assert.deepEqual(floorOf(root), floor);
    const found = await searchIndex(root, 'zzqx vvkw', options(ollamaUrl));
    assert.equal(found.query_embedding.applied, false);
    assert.deepEqual([found.evidence.weak, found.evidence.top_cos, found.evidence.thresholds.top_cos], [true, null, null]);
    const rare = await searchIndex(root, 'shackle', options(ollamaUrl));
    assert.equal(rare.evidence.weak, false);
  });
}));

test('calibration is skipped for hash and when no document has text', async () => {
  const config = { provider: 'hash' };
  assert.equal(await calibrateEvidence('unused', [new Float32Array([1])], { embedding_provider: 'hash' }, config), null);
  assert.equal(await calibrateEvidence('unused', [], { embedding_provider: 'ollama' }, config), null);
  assert.equal(typeof judgeEvidence, 'function');
});
