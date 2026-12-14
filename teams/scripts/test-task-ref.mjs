#!/usr/bin/env node
// test-task-ref.mjs - card 206: the one lookup every task_id goes through (prefix of 8 or more
// hex/hyphen characters, exact id wins, ambiguity refused, no-match names the next step), and the
// next action the tm_retry and tm_submit refusals name.
//
//   node --test teams/scripts/test-task-ref.mjs

process.env.TEAMS_RUNS_DIR ??= 'off';
process.env.HARNESS_TEST_NO_DAEMON = '1';
process.env.HARNESS_TEST_NO_DRIVER = '1';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = mkdtempSync(join(tmpdir(), 'task-ref-root-'));
const PROJ = mkdtempSync(join(tmpdir(), 'task-ref-proj-'));
process.env.HARNESS_TASKS_DIR = ROOT;
delete process.env.TEAMS_ASK_TASK_ID;
process.on('exit', () => { for (const d of [ROOT, PROJ]) { try { rmSync(d, { recursive: true, force: true }); } catch { /* best-effort */ } } });

const { callTool } = await import('../mcp/taskmanager-tools.mjs');
const { toolAnswer } = await import('../mcp/storyanswer.mjs');

const ONE = '649f0bd1-3c5e-4a7b-9c1d-000000000001';
const TWIN_A = 'aaaaaaaa-1111-4000-8000-000000000001';
const TWIN_B = 'aaaaaaaa-2222-4000-8000-000000000002';
const EXACT = 'bbbbbbbb-1111-4000-8000-000000000001';
const LONGER = `${EXACT}-ab`; // an id that has another id as its prefix

const node = (node_id, stage, state, extra = {}) => ({ node_id, stage, state, deps: [], ...extra });
function seed(run_id, extra = {}) {
  const path = join(ROOT, run_id, 'task.json');
  mkdirSync(join(ROOT, run_id), { recursive: true });
  writeFileSync(path, JSON.stringify({
    run_id, kind: 'task', store_path: path, cwd: PROJ, request: `r ${run_id}`, created_at: Date.now(), size: 'L', max_retries: 2,
    spec: { acceptance: ['a'], packages: [{ id: 'P1', title: 'one', touches: [], deps: [] }] },
    nodes: [node('shape', 'shape', 'done', { result: { stage_ok: true } })],
    cancelled: { at: Date.now(), by: 'tm_cancel', was: 'running' },
    ...extra,
  }));
}
for (const id of [ONE, TWIN_A, TWIN_B, EXACT, LONGER]) seed(id);

// Every file under the tasks root, by relative path.
function disk(dir = ROOT, out = {}) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { out[`${p}/`] = ''; disk(p, out); } else out[p] = readFileSync(p, 'utf8');
  }
  return out;
}

const HINT = /call tm_status without task_id to list every task/;
async function rejection(promise) {
  try { await promise; } catch (e) { return e; }
  assert.fail('expected a refusal');
}
function assertAmbiguous(message) {
  assert.match(message, /ambiguous/);
  assert.ok(message.includes(TWIN_A) && message.includes(TWIN_B), message);
  assert.match(message, /more characters/);
  assert.doesNotMatch(message, /tm_list/);
}

for (const ref of ['649f0bd1', '649f0bd1-3c', ONE, 'E-649f0bd1']) {
  test(`tm_status resolves ${ref}`, async () => {
    assert.equal((await callTool('tm_status', { task_id: ref })).task_id, ONE);
  });
}

test('tm_clean resolves a bare 8-character prefix and one crossing the hyphen', async () => {
  assert.equal((await callTool('tm_clean', { task_id: '649f0bd1', dry_run: true })).task_id, ONE);
  assert.equal((await callTool('tm_clean', { task_id: '649f0bd1-3c' })).task_id, ONE);
  assert.match(readFileSync(join(ROOT, ONE, 'ledger.jsonl'), 'utf8'), /"event":"clean"/);
});

test('an exact full id wins over a longer id it is a prefix of', async () => {
  assert.equal((await callTool('tm_status', { task_id: EXACT })).task_id, EXACT);
  assert.equal((await callTool('tm_status', { task_id: LONGER })).task_id, LONGER);
});

test('tm_inbox reads the cards of the task a prefix names', async () => {
  const id = 'cccccccc-1111-4000-8000-000000000001';
  seed(id, { cancelled: undefined, nodes: [node('ask:shape:1', 'ask', 'waiting_human', { questions: [{ question: 'q?' }], waiting_since: Date.now() })] });
  const full = await callTool('tm_inbox', { task_id: id });
  assert.equal(full.cards.length, 1);
  assert.deepEqual((await callTool('tm_inbox', { task_id: 'cccccccc' })).cards.map((c) => c.key), full.cards.map((c) => c.key));
});

const AMBIGUOUS_CALLS = [
  ['tm_status', { task_id: 'aaaaaaaa' }],
  ['tm_status', { task_id: 'aaaaaaaa-' }],
  ['tm_clean', { task_id: 'aaaaaaaa' }],
  ['tm_cancel', { task_id: 'aaaaaaaa' }],
  ['tm_retry', { task_id: 'aaaaaaaa' }],
  ['tm_board', { task_id: 'E-aaaaaaaa' }],
  ['tm_ticket', { key: 'E-aaaaaaaa' }],
  ['tm_ticket', { key: 'E-aaaaaaaa/P1' }],
  ['tm_log', { key: 'E-aaaaaaaa' }],
  ['tm_assign', { task_id: 'E-aaaaaaaa', key: 'E-aaaaaaaa/P1', to: 'human' }],
  ['tm_open', { request: 'next sprint', cwd: PROJ, context_from: 'aaaaaaaa' }],
  ['tm_open', { request: 'next sprint', cwd: PROJ, context_from: 'E-aaaaaaaa' }],
];
for (const [tool, args] of AMBIGUOUS_CALLS) {
  test(`${tool} ${JSON.stringify(args.context_from || args.key || args.task_id)} is refused as ambiguous and changes nothing`, async () => {
    const before = disk();
    const e = await rejection(callTool(tool, args));
    assert.equal(e.code, 'TASK_AMBIGUOUS', e.message);
    assertAmbiguous(e.message);
    assert.deepEqual(disk(), before);
  });
}

test('a longer prefix tells the two apart', async () => {
  assert.equal((await callTool('tm_status', { task_id: 'aaaaaaaa-2' })).task_id, TWIN_B);
});

test('tm_answer hands the ambiguity refusal to the caller, a driver included', () => {
  for (const env of [{}, { TEAMS_ASK_TASK_ID: 'x' }]) {
    const before = disk();
    const r = toolAnswer({ task_id: 'aaaaaaaa', key: 'E-aaaaaaaa/TASK/ask:shape:1', decisions: [] }, env);
    assert.equal(r.ok, false);
    assertAmbiguous(r.reason);
    assert.deepEqual(disk(), before);
  }
});

// 649f0bd (7 characters) and zzzzzzzzz are not prefixes: they are looked up as raw ids.
for (const ref of ['ffffffff', 'ffffffff-00', '649f0bd', 'zzzzzzzzz', '649f0bd1x', 'no-such-task']) {
  test(`no match for ${ref}: unknown task, with the next step`, async () => {
    for (const tool of ['tm_status', 'tm_retry']) {
      const e = await rejection(callTool(tool, { task_id: ref }));
      assert.ok(e.message.startsWith(`unknown task ${ref}`), e.message);
      assert.match(e.message, HINT);
      assert.doesNotMatch(e.message, /tm_list/);
    }
  });
}

test('no match for an E- key: no EPIC starting with, with the next step', async () => {
  for (const [tool, args] of [['tm_ticket', { key: 'E-ffffffff' }], ['tm_board', { task_id: 'E-ffffffff' }]]) {
    const e = await rejection(callTool(tool, args));
    assert.match(e.message, /^no EPIC starting with ffffffff/);
    assert.match(e.message, HINT);
  }
});

test('tm_open still opens on a context_from that matches nothing', async () => {
  const had = new Set(readdirSync(ROOT));
  const r = await callTool('tm_open', { request: 'next sprint', cwd: PROJ, context_from: 'ffffffff' });
  assert.match(r.context_from_unresolved, /no task ffffffff/);
  for (const id of readdirSync(ROOT)) if (!had.has(id) && existsSync(join(ROOT, id))) rmSync(join(ROOT, id), { recursive: true, force: true });
});

// ---- refusals name the next action ----

test('tm_retry on a cancelled task says to open a new one', async () => {
  const e = await rejection(callTool('tm_retry', { task_id: EXACT }));
  assert.match(e.message, /^task cancelled/);
  assert.match(e.message, /open a new task with tm_open/);
});

test('tm_retry that reopens a settled task with nothing to continue says what to do', async () => {
  const id = 'dddddddd-1111-4000-8000-000000000001';
  const done = (nid, stage, deps = []) => node(nid, stage, 'done', { deps, result: { stage_ok: true } });
  seed(id, { cancelled: undefined, nodes: [done('shape', 'shape'), node('dispatch:P1:1', 'dispatch', 'skipped', { subgoal_id: 'P1', deps: ['shape'] }), done('report:1', 'report')] });
  const before = readFileSync(join(ROOT, id, 'task.json'), 'utf8');
  const e = await rejection(callTool('tm_retry', { task_id: id }));
  assert.match(e.message, /^tm_retry refused: reopened but nothing could continue: /);
  assert.ok(e.message.includes(`the task is unchanged; call tm_status({task_id: "${id}"})`), e.message);
  assert.match(e.message, /open a new task with tm_open/);
  assert.equal(readFileSync(join(ROOT, id, 'task.json'), 'utf8'), before);
});

test('tm_submit on a cancelled task says to open a new one', async () => {
  const e = await rejection(callTool('tm_submit', { task_id: EXACT, node_id: 'shape' }));
  assert.match(e.message, /^task cancelled: tm_cancel stopped it, nothing more is submitted to it/);
  assert.match(e.message, /open a new task with tm_open/);
});

test('tm_submit refusals on a live task name the next call', async () => {
  const id = 'eeeeeeee-1111-4000-8000-000000000001';
  seed(id, { cancelled: undefined, nodes: [node('shape', 'shape', 'done', { result: { stage_ok: true } }), node('dispatch:P1:1', 'dispatch', 'running', { subgoal_id: 'P1', deps: ['shape'] })] });
  const refusal = async (args) => (await rejection(callTool('tm_submit', { task_id: id, ...args }))).message;

  const payload = await refusal({ node_id: 'dispatch:P1:1', payload: { stage_ok: true } });
  assert.match(payload, /^a dispatch node takes no payload/);
  assert.match(payload, /call tm_submit again without payload/);

  const settled = await refusal({ key: 'E-eeeeeeee/TASK/shape', payload: {} });
  assert.match(settled, /is done, not waiting_human - nothing to submit/);
  assert.match(settled, /call tm_inbox/);

  const missing = await refusal({ key: 'E-eeeeeeee/TASK/ask:nope:1', payload: {} });
  assert.match(missing, /has no card waiting on a human/);
  assert.match(missing, /call tm_inbox/);

  const key = await refusal({ key: 'garbage', payload: {} });
  assert.match(key, /^tm_submit\(\{key\}\) needs a TASK key/);
  assert.match(key, /call tm_inbox/);
});
