#!/usr/bin/env node
// test-fanout.mjs - tm_open({requests}) with more than one item and no size fans out into one
// size-S task per item (own worktree, branch, driver, report), grouped under a parent id.
//
// Every driver is a stub that stays alive until released; every task lives under a temp
// HARNESS_TASKS_DIR and every repo is a temp git repo. Nothing here starts a real driver.
//
//   node --test teams/scripts/test-fanout.mjs

process.env.TEAMS_RUNS_DIR ??= 'off';
process.env.HARNESS_TEST_NO_DAEMON = '1';
delete process.env.HARNESS_TEST_NO_DRIVER;
delete process.env.HARNESS_CHILD_DRIVER;
delete process.env.HARNESS_LIVECAP_POLL_MS;
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = mkdtempSync(join(tmpdir(), 'fanout-root-'));
const STUB_DIR = mkdtempSync(join(tmpdir(), 'fanout-stub-'));
process.env.HARNESS_TASKS_DIR = ROOT;
process.env.STUB_DIR = STUB_DIR;
writeFileSync(join(STUB_DIR, 'driver.mjs'), [
  "import { writeFileSync, existsSync } from 'node:fs';",
  "import { join } from 'node:path';",
  "const dir = process.env.STUB_DIR;",
  "writeFileSync(join(dir, `started-${process.pid}`), '');",
  "setInterval(() => { if (existsSync(join(dir, `release-${process.pid}`)) || existsSync(join(dir, 'release-all'))) process.exit(0); }, 40);",
  "setTimeout(() => process.exit(0), 120000);",
].join('\n'));
process.env.HARNESS_CHILD_DRIVER = `node ${join(STUB_DIR, 'driver.mjs')}`;

const tm = await import(join(HERE, '..', 'mcp', 'taskmanager.mjs'));
const { acquireLock, releaseLock } = await import(join(HERE, '..', 'mcp', 'store.mjs'));
const { mutateTask } = await import(join(HERE, '..', 'mcp', 'store.mjs'));
const { mergeHarnessRun } = await import(join(HERE, '..', 'mcp', 'taskmanager-worktree.mjs'));
const { serviceHarnessRun } = await import(join(HERE, '..', 'mcp', 'taskmanager-harness.mjs'));
const { docPaths } = await import(join(HERE, '..', 'mcp', 'tickets.mjs'));
const { pidAlive } = await import(join(HERE, '..', 'mcp', 'proc.mjs'));

const scratch = [];
after(() => {
  writeFileSync(join(STUB_DIR, 'release-all'), '');
  for (const d of [ROOT, STUB_DIR, ...scratch]) { try { rmSync(d, { recursive: true, force: true }); } catch { /* best-effort */ } }
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await sleep(40);
  }
}
const git = (cwd, ...a) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'core.hooksPath=/dev/null', ...a], { cwd, encoding: 'utf8' });
function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'fanout-repo-'));
  scratch.push(dir);
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'x\n');
  writeFileSync(join(dir, '.gitignore'), '.teams_output/\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'init');
  return dir;
}
const stubPids = () => readdirSync(STUB_DIR).filter((f) => f.startsWith('started-')).map((f) => Number(f.slice(8)));
const liveStubs = () => stubPids().filter((p) => pidAlive(p));
const release = (pid) => writeFileSync(join(STUB_DIR, `release-${pid}`), '');

const load = (id) => JSON.parse(readFileSync(tm.taskPath(id), 'utf8'));
const ledger = (id) => {
  const f = join(tm.taskDir(id), 'ledger.jsonl');
  return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const events = (id, ev) => ledger(id).filter((e) => e.event === ev);
const call = (name, args) => tm.callTool(name, args);

const ARGS = { vendor: 'self', roles: { qa: false }, brainstorm: false };
// Opens with no driver spawned, for the tests that seed a finished run by hand.
async function callNoDriver(name, args) {
  process.env.HARNESS_TEST_NO_DRIVER = '1';
  try { return await call(name, args); } finally { delete process.env.HARNESS_TEST_NO_DRIVER; }
}

// A finished, passing fallback run in the child's tree, with `files` written there.
function seedPass(taskId, files) {
  const t = load(taskId);
  const tree = t.harness_run.cwd;
  for (const [name, text] of Object.entries(files)) writeFileSync(join(tree, name), text);
  const dir = join(tree, '.harness-run', 'small');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ teams_task: taskId }));
  writeFileSync(join(dir, '04-goal-gate.json'), JSON.stringify({ pass: true, match_pct: 95 }));
  writeFileSync(join(dir, '05-report.md'), '# r\n');
}

test('the tasks root is a temp dir, never the real ~/.harness/tasks', () => {
  assert.equal(tm.tasksRoot(), ROOT);
  assert.ok(ROOT.startsWith(tmpdir()) || ROOT.startsWith('/private'), ROOT);
});

test('T1 three independent items fan out into three S tasks with their own worktrees, never more live drivers than max_live_drivers', async () => {
  const cwd = repo();
  let max = 0;
  const sampler = setInterval(() => { max = Math.max(max, liveStubs().length); }, 40);
  try {
    const out = await call('tm_open', {
      ...ARGS, cwd, max_live_drivers: 2,
      requests: ['add b.txt', { request: 'add c.txt', acceptance: ['c.txt exists'] }, 'add d.txt'],
    });
    assert.equal(out.task_id, undefined, 'a fan-out reply names no single task');
    assert.ok(out.parent_id);
    assert.equal(out.task_ids.length, 3);
    const tasks = out.task_ids.map(load);
    for (const t of tasks) {
      assert.equal(t.parent_id, out.parent_id);
      assert.equal(t.size, 'S');
      assert.equal(t.size_pin_source, 'fan-out');
      assert.ok(existsSync(t.harness_run.cwd), 'its own tree exists');
    }
    assert.match(tasks[1].request, /add c\.txt/);
    assert.match(tasks[1].request, /Acceptance:\n- c\.txt exists/);
    assert.doesNotMatch(tasks[0].request, /add c\.txt/, 'each child carries only its own item');
    assert.equal(new Set(tasks.map((t) => t.harness_run.cwd)).size, 3);
    assert.equal(new Set(tasks.map((t) => t.harness_run.branch)).size, 3);
    const trees = git(cwd, 'worktree', 'list', '--porcelain').stdout.split('\n').filter((l) => l.startsWith('worktree '));
    assert.equal(trees.length, 4, 'main plus three');
    const f = JSON.parse(readFileSync(join(tm.taskDir(out.parent_id), 'fanout.json'), 'utf8'));
    assert.deepEqual(f.children, out.task_ids);
    assert.equal(existsSync(tm.taskPath(out.parent_id)), false, 'the parent has no task.json');

    await until(() => liveStubs().length === 2, 'two drivers live');
    const waiting = tasks.map((t) => t.run_id).filter((id) => load(id).harness_run.waiting_cap);
    assert.equal(waiting.length, 1, 'exactly one child waits at the cap');
    assert.equal(events(waiting[0], 'waiting_cap').length, 1);
    await sleep(300);
    assert.equal(liveStubs().length, 2);

    // A freed slot is taken by the waiting child, on a read of it.
    const running = out.task_ids.filter((id) => id !== waiting[0] && load(id).harness_run.driver);
    release(load(running[0]).harness_run.driver.pid);
    await until(() => liveStubs().length === 1, 'one driver released');
    await call('tm_status', { task_id: waiting[0] });
    await until(() => load(waiting[0]).harness_run.driver && liveStubs().length === 2, 'the waiting child spawned');
    assert.equal(load(waiting[0]).harness_run.waiting_cap, undefined);

    const board = await call('tm_board', { task_id: out.parent_key });
    assert.equal(board.children.length, 3);
    for (const c of board.children) {
      assert.ok(c.cost && typeof c.cost.usd === 'number');
      assert.equal(c.report_path, docPaths(load(c.task_id)).report);
    }
    assert.ok(max <= 2, `live drivers peaked at ${max}`);
  } finally { clearInterval(sampler); }
});

test('T2 two items editing the same file: the second merge conflicts, reported in its 80-report.md and the parent roll-up', async () => {
  const cwd = repo();
  const out = await callNoDriver('tm_open', { ...ARGS, cwd, requests: ['write a.txt one way', 'write a.txt another way'] });
  const [c0, c1] = out.task_ids;
  seedPass(c0, { 'a.txt': 'one\n' });
  seedPass(c1, { 'a.txt': 'two\n' });

  const status = await call('tm_status', { task_id: out.parent_id });
  assert.equal(events(c0, 'harness_merge').length, 1);
  assert.equal(events(c0, 'harness_merge')[0].ok, true);
  const m1 = events(c1, 'harness_merge');
  assert.equal(m1.length, 1);
  assert.equal(m1[0].ok, false);
  assert.deepEqual(m1[0].conflicts, ['a.txt']);
  assert.equal(readFileSync(join(cwd, 'a.txt'), 'utf8'), 'one\n', 'main holds the first child\'s file');
  assert.equal(git(cwd, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD').status, 1, 'no merge left half done');

  // Read straight after the one call that merged: nothing else rendered the report since.
  const report = readFileSync(docPaths(load(c1)).report, 'utf8');
  assert.match(report, /## Merge/);
  assert.match(report, /NOT merged/);
  assert.match(report, /a\.txt/);
  assert.deepEqual(status.conflicts.map((c) => [c.task_id, c.files]), [[c1, ['a.txt']]]);
  assert.equal(status.state, 'partial');
});

test('T3 the parent budget splits evenly over the items that carry none; an item budget stays its own', async () => {
  const cwd = repo();
  const out = await callNoDriver('tm_open', { ...ARGS, cwd, budget_usd: 9, requests: ['one', { request: 'two' }, { request: 'three', budget_usd: 1 }] });
  assert.deepEqual(out.task_ids.map((id) => load(id).team.opts.budget_usd), [3, 3, 1]);
  assert.deepEqual(out.budget, { parent_usd: 9, split: [3, 3, 1] });
});

test('T4 size L keeps the one-task backlog; single request, one item, size S and tm_run stay one task', async () => {
  const cwd = repo();
  const single = await callNoDriver('tm_open', { ...ARGS, cwd, request: 'only one' });
  assert.equal(load(single.task_id).parent_id ?? null, null);
  assert.equal(single.parent_id, undefined);
  const one = await callNoDriver('tm_open', { ...ARGS, cwd, requests: ['solo'] });
  assert.ok(one.task_id && one.parent_id === undefined);
  const l = await callNoDriver('tm_open', { ...ARGS, cwd, size: 'L', requests: ['a', 'b'] });
  assert.ok(l.task_id && l.parent_id === undefined);
  const lt = load(l.task_id);
  assert.equal(lt.size_pinned, 'L');
  assert.equal(lt.size_pin_source, 'caller');
  assert.equal(lt.requests.length, 2);
  const s = await callNoDriver('tm_open', { ...ARGS, cwd, size: 'S', requests: ['a', 'b'] });
  assert.ok(s.task_id && s.parent_id === undefined);
  assert.equal(load(s.task_id).size_pinned, 'S');
  assert.equal(load(s.task_id).size_pin_source, 'caller');
  const run = await callNoDriver('tm_run', { ...ARGS, cwd, budget_usd: 5, requests: ['a', 'b'] });
  assert.ok(run.task_id && run.parent_id === undefined && run.task_ids === undefined);
  const rt = load(run.task_id);
  assert.equal(rt.size_pinned, 'L');
  assert.equal(rt.size_pin_source, 'boxed-backlog');
});

test('T5 a parent E-key resolves for tm_status and tm_board; tm_wait and tm_cancel refuse it naming the children; listings skip it', async () => {
  const cwd = repo();
  const out = await callNoDriver('tm_open', { ...ARGS, cwd, requests: ['five a', 'five b'] });
  const key = out.parent_key;
  assert.match(key, /^E-[0-9a-f]{8}$/);
  const st = await call('tm_status', { task_id: key });
  assert.equal(st.kind, 'fanout');
  assert.equal(st.parent_id, out.parent_id);
  assert.deepEqual(st.children.map((c) => c.task_id), out.task_ids);
  const bd = await call('tm_board', { task_id: key });
  assert.equal(bd.kind, 'fanout');
  assert.deepEqual(bd.children.map((c) => c.task_id), out.task_ids);
  for (const tool of ['tm_wait', 'tm_cancel']) {
    await assert.rejects(call(tool, { task_id: key, timeout_seconds: 1 }), (e) => /fan-out parent/.test(e.message) && out.task_ids.every((id) => e.message.includes(id)), tool);
  }
  const list = await call('tm_status', {});
  assert.ok(list.tasks.length >= 2);
  assert.ok(!list.tasks.some((t) => t.task_id === out.parent_id));
  const all = await call('tm_board', {});
  assert.ok(JSON.stringify(all).includes(out.task_ids[0]));
  assert.ok(!JSON.stringify(all).includes(`"task_id":"${out.parent_id}"`));
});

test('T6 a merge lock held elsewhere makes mergeHarnessRun decline without parking; released, both siblings merge, none parked', async () => {
  const cwd = repo();
  const out = await callNoDriver('tm_open', { ...ARGS, cwd, requests: ['six b', 'six c'] });
  const [c0, c1] = out.task_ids;
  seedPass(c0, { 'b.txt': 'b\n' });
  seedPass(c1, { 'c.txt': 'c\n' });
  const common = resolve(cwd, git(cwd, 'rev-parse', '--git-common-dir').stdout.trim());
  const prev = process.env.TEAMS_LOCK_TIMEOUT_MS;
  process.env.TEAMS_LOCK_TIMEOUT_MS = '150';
  const lock = acquireLock(join(common, 'teams-merge'));
  try {
    // The finish is read (gate, finished_at) but the merge is declined.
    mutateTask(tm.taskPath(c0), (t) => { serviceHarnessRun(t); });
    assert.ok(load(c0).harness_run.finished_at, 'the finish was read');
    assert.equal(mutateTask(tm.taskPath(c0), (t) => mergeHarnessRun(t)), false);
    const held = load(c0);
    assert.equal(held.harness_run.merge, undefined);
    assert.equal(events(c0, 'harness_merge').length, 0);
    assert.equal(held.hold ?? null, null, 'no merge_parked hold');
    assert.equal(existsSync(join(cwd, 'b.txt')), false);
  } finally {
    releaseLock(lock);
    if (prev === undefined) delete process.env.TEAMS_LOCK_TIMEOUT_MS; else process.env.TEAMS_LOCK_TIMEOUT_MS = prev;
  }
  assert.equal(mutateTask(tm.taskPath(c0), (t) => mergeHarnessRun(t)), true);
  assert.equal(load(c0).harness_run.merge.ok, true);
  mutateTask(tm.taskPath(c1), (t) => { serviceHarnessRun(t); });
  for (const id of [c0, c1]) {
    const t = load(id);
    assert.equal(t.harness_run.merge.ok, true, `${id}: ${JSON.stringify(t.harness_run.merge)}`);
    assert.equal(t.hold ?? null, null);
    assert.ok(!events(id, 'harness_merge').some((e) => /index\.lock/.test(String(e.reason || ''))));
  }
  assert.equal(readFileSync(join(cwd, 'b.txt'), 'utf8'), 'b\n');
  assert.equal(readFileSync(join(cwd, 'c.txt'), 'utf8'), 'c\n');
  assert.equal(git(cwd, 'status', '--porcelain').stdout, '');
});
