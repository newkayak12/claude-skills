#!/usr/bin/env node
// taskmanager-budget.mjs owns the budget / timebox and the max_parallel_teams AIMD controller;
// taskmanager.mjs re-exports its public names unchanged.
//
//   node --test teams/scripts/test-taskmanager-budget.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as facade from '../mcp/taskmanager.mjs';
import * as mod from '../mcp/taskmanager-budget.mjs';
import { renderHarnessReport } from '../mcp/docs.mjs';
import { unfinishedWork } from '../mcp/taskstate.mjs';
import { epicTicketState } from '../mcp/tickets.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { PRICES, priceOf, collectTaskCosts, collectDriverCosts, costByStage, taskFigure, spendFigure, latestCostEvent } from '../mcp/drivercost.mjs';

const OWNED = [
  'taskSpend', 'taskElapsedMinutes', 'budgetStatus', 'closeFailedPlanning', 'enforceBudget',
  'ensureAutoParallel', 'updateAutoParallel',
];

test('every public name taskmanager-budget.mjs owns is the facade\'s own binding', () => {
  for (const name of OWNED) {
    assert.equal(typeof mod[name], 'function', `${name} is not exported by taskmanager-budget.mjs`);
    assert.equal(facade[name], mod[name], `${name} on the facade is not the module's binding`);
  }
});

test('taskElapsedMinutes does not count the time the machine slept', () => {
  const m = mod.taskElapsedMinutes({ created_at: Date.now() - 180000, suspended_ms: 120000 });
  assert.ok(m > 0.9 && m < 1.5, String(m));
});

test('budgetStatus: neither budget_usd nor timebox_minutes set is unlimited, never over', () => {
  const s = mod.budgetStatus({});
  assert.equal(s.pct, 0);
  assert.equal(s.over, false);
  assert.equal(s.warn, false);
});

// ---- card 125 F3-US-8: per-model pricing, one spend figure, durable cost events ----

// A result-less session (the E-066abb46 shape): one Sonnet and one Opus message of equal size.
// No finished session to calibrate from, so the default S uplift applies.
const OUT = 100000; // output tokens per message: $2.00 on Opus, $1.00 on Sonnet
const S_UPLIFT = 1.32;
const assistant = (id, model) => JSON.stringify({ type: 'assistant', message: { id, model, usage: { output_tokens: OUT } } });
const resultless = () => [JSON.stringify({ type: 'system', model: 'claude-opus-5-5' }), assistant('m1', 'claude-sonnet-5-5'), assistant('m2', 'claude-opus-5-5')].join('\n') + '\n';
const opusOnly = OUT * (PRICES.opus.out / 1e6) * 2 * S_UPLIFT;
const mixed = OUT * ((PRICES.opus.out + PRICES.sonnet.out) / 1e6) * S_UPLIFT;

function withTask(fn, { stream = resultless(), opts = {}, ledger = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'budget-f3-'));
  const was = process.env.HARNESS_TASKS_DIR;
  process.env.HARNESS_TASKS_DIR = root;
  try {
    const dir = join(root, 'T1');
    mkdirSync(join(dir, 'drivers'), { recursive: true });
    if (stream) writeFileSync(join(dir, 'drivers', 'S.stream.jsonl'), stream);
    writeFileSync(join(dir, 'ledger.jsonl'), ledger.map((e) => JSON.stringify(e) + '\n').join(''));
    const task = { run_id: 'T1', cwd: root, nodes: [], created_at: Date.now() - 600000, team: { opts } };
    return fn({ task, dir });
  } finally {
    if (was === undefined) delete process.env.HARNESS_TASKS_DIR; else process.env.HARNESS_TASKS_DIR = was;
    rmSync(root, { recursive: true, force: true });
  }
}
const ledgerOf = (dir) => readFileSync(join(dir, 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

function liveDriver() {
  const child = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
  child.unref();
  return { pid: child.pid };
}

test('enforceBudget kills a past-grace harness driver and leaves a report renderable', () => {
  withTask(({ dir, task }) => {
    const driver = liveDriver();
    const reportPath = join(dir, 'harness-report.md');
    writeFileSync(reportPath, '# harness report\n');
    task.harness_run = {
      driver, report_path: reportPath, cwd: dir,
      opened_at: Date.now() - 600000,
      run: null,
    };
    task.budget_stopped = { at: Date.now() - 600000, spend: 0 };
    try {
      mod.enforceBudget(task);
      const killed = ledgerOf(dir).find((e) => e.event === 'budget_killed' && e.node_id === 'S');
      assert.equal(killed.pid, driver.pid);
      assert.equal(killed.killed_driver, true);
      assert.ok(renderHarnessReport(task));
      mod.enforceBudget(task);
      assert.equal(ledgerOf(dir).filter((e) => e.event === 'budget_killed' && e.node_id === 'S').length, 1);
    } finally {
      try { process.kill(-driver.pid, 'SIGTERM'); } catch {}
    }
  }, { stream: resultless(), opts: { budget_usd: 1 } });
});

test('enforceBudget leaves a harness driver alive within both grace windows', () => {
  withTask(({ dir, task }) => {
    const driver = liveDriver();
    task.harness_run = { driver, cwd: dir, opened_at: Date.now(), run: null };
    task.budget_stopped = { at: Date.now(), spend: 0 };
    try {
      mod.enforceBudget(task);
      assert.doesNotThrow(() => process.kill(driver.pid, 0));
      assert.equal(ledgerOf(dir).some((e) => e.event === 'budget_killed'), false);
    } finally {
      try { process.kill(-driver.pid, 'SIGTERM'); } catch {}
    }
  }, { stream: resultless(), opts: { budget_usd: 1, budget_grace_usd: 100, budget_grace_minutes: 5 } });
});

// One enforceBudget call on a size-S task whose budget_stopped was set `agoMin` minutes ago with
// `stoppedSpend` already spent; reports whether the driver died and how many budget_killed it logged.
function harnessStopCase({ agoMin, stoppedSpend, opts }) {
  let out;
  withTask(({ dir, task }) => {
    const driver = liveDriver();
    task.harness_run = { driver, cwd: dir, opened_at: Date.now() - 3600000, run: null };
    task.budget_stopped = { at: Date.now() - agoMin * 60000, spend: stoppedSpend };
    try {
      mod.enforceBudget(task);
      let alive = true;
      try { process.kill(driver.pid, 0); } catch { alive = false; }
      out = { alive, kills: ledgerOf(dir).filter((e) => e.event === 'budget_killed' && e.pid === driver.pid).length };
    } finally {
      try { process.kill(-driver.pid, 'SIGTERM'); } catch {}
    }
  }, { stream: resultless(), opts: { budget_usd: 1, ...opts } });
  return out;
}

test('harness driver kill: dollar grace alone triggers (time grace not spent)', () => {
  const r = harnessStopCase({ agoMin: 0, stoppedSpend: 0, opts: { budget_grace_minutes: 5000 } });
  assert.equal(r.kills, 1);
});

test('harness driver kill: time grace alone triggers (no spend since the stop)', () => {
  const r = harnessStopCase({ agoMin: 10, stoppedSpend: 1e9, opts: { budget_grace_usd: 1e9 } });
  assert.equal(r.kills, 1);
});

test('harness driver kill: budget_grace_usd overrides the 10% default', () => {
  const dflt = harnessStopCase({ agoMin: 0, stoppedSpend: 0, opts: { budget_grace_minutes: 5000 } });
  const wide = harnessStopCase({ agoMin: 0, stoppedSpend: 0, opts: { budget_grace_minutes: 5000, budget_grace_usd: 1e9 } });
  assert.equal(dflt.kills, 1);
  assert.equal(wide.kills, 0);
  assert.equal(wide.alive, true);
});

test('a result-less Opus+Sonnet stream is priced per message: below the Opus-only price, marked estimated', () => {
  withTask(({ dir, task }) => {
    const c = collectTaskCosts(dir, task);
    assert.equal(c.estimated_sessions, 1);
    assert.ok(Math.abs(c.cost_usd - mixed) < 1e-3, `${c.cost_usd} vs ${mixed}`);
    assert.ok(c.cost_usd < opusOnly, `${c.cost_usd} not below ${opusOnly}`);
  });
});

test('enforceBudget: budget_warning and budget_stopped carry estimated:true and the status spend', () => {
  withTask(({ dir, task }) => {
    const status = mod.budgetStatus(task);
    assert.equal(status.estimated, true);
    assert.equal(status.spend, taskFigure(dir, task).spend);
    mod.enforceBudget(task);
    const evs = ledgerOf(dir);
    const w = evs.find((e) => e.event === 'budget_warning');
    const s = evs.find((e) => e.event === 'budget_stopped');
    for (const e of [w, s]) { assert.equal(e.estimated, true); assert.equal(e.spend, status.spend); }
  }, { opts: { budget_usd: 1 } });
});

test('budgetStatus with only timebox_minutes set returns the real spend', () => {
  withTask(({ dir, task }) => {
    const s = mod.budgetStatus(task);
    assert.ok(s.spend > 0);
    assert.equal(s.spend, mod.taskSpend(task));
    assert.equal(s.spend, taskFigure(dir, task).spend);
  }, { opts: { timebox_minutes: 600 } });
});

test('a finished session carries no estimated mark on the events', () => {
  const done = resultless() + JSON.stringify({ type: 'result', total_cost_usd: 2, num_turns: 1, duration_ms: 1 }) + '\n';
  withTask(({ dir, task }) => {
    assert.equal(mod.budgetStatus(task).estimated, false);
    mod.enforceBudget(task);
    const evs = ledgerOf(dir).filter((x) => x.event === 'budget_stopped' || x.event === 'budget_warning');
    assert.ok(evs.length >= 1);
    for (const e of evs) assert.equal('estimated' in e, false);
  }, { stream: done, opts: { budget_usd: 1 } });
});

test('spendFigure: an exact larger durable event wins; an estimated one never raises the figure', () => {
  const live = { cost_usd: 32.7186 };
  assert.deepEqual(spendFigure(live, { spend: 47.2906, estimated: false }), { spend: 47.2906, estimated: false, from: 'durable' });
  assert.equal(spendFigure(live, { spend: 47.2906, estimated: true }).spend, 32.7186);
  assert.equal(spendFigure(live, { spend: 10, estimated: false }).spend, 32.7186);
  assert.equal(spendFigure({ cost_usd: 5, estimated_sessions: 1 }, null).estimated, true);
});

test('priceOf prices a dated or suffixed model id by its family; an unknown claude model takes the Opus prices', () => {
  const opus = PRICES.opus;
  const sonnet = PRICES.sonnet;
  assert.equal(priceOf('claude-sonnet-5-5'), sonnet);
  assert.equal(priceOf('claude-sonnet-5-5-20261001'), sonnet);
  assert.equal(priceOf('claude-opus-5-5[1m]'), opus);
  assert.equal(priceOf('claude-haiku-5-5'), opus);
  assert.equal(priceOf('gpt-5'), null);
  assert.equal(priceOf(undefined), null);
  // end to end: a suffixed-id stream is priced like its plain-id twin, not 0
  const dated = [JSON.stringify({ type: 'system', model: 'claude-opus-5-5' }), assistant('m1', 'claude-sonnet-5-5-20261001'), assistant('m2', 'claude-opus-5-5[1m]')].join('\n') + '\n';
  withTask(({ dir, task }) => {
    const c = collectTaskCosts(dir, task);
    assert.ok(Math.abs(c.cost_usd - mixed) < 1e-3, `${c.cost_usd} vs ${mixed}`);
  }, { stream: dated });
});

test('taskFigure / taskSpend / budgetStatus.spend read the latest durable event from the ledger', () => {
  const ledger = [
    { event: 'cost_recorded', spend: 99, estimated: true },
    { event: 'cost_recorded', spend: 47.2906, estimated: false },
  ];
  withTask(({ dir, task }) => {
    assert.equal(latestCostEvent(ledgerOf(dir)).spend, 47.2906);
    assert.equal(taskFigure(dir, task).spend, 47.2906);
    assert.equal(mod.taskSpend(task), 47.2906);
    assert.equal(mod.budgetStatus(task).spend, 47.2906);
    assert.equal(mod.budgetStatus(task).estimated, false);
  }, { stream: null, opts: { budget_usd: 100 }, ledger });
});

// F3-US-1 wiring: the daemon tick must reach enforceBudget for a size-S task, or the grace kill
// above never fires on a live run (QA-F3 repair: stepOnceInner returned before it).
async function daemonTickCase({ agoMin, graceUsd }) {
  const root = mkdtempSync(join(tmpdir(), 'budget-f3-tick-'));
  const was = process.env.HARNESS_TASKS_DIR;
  process.env.HARNESS_TASKS_DIR = root;
  process.env.TEAMS_RUNS_DIR ??= 'off';
  process.env.HARNESS_TEST_NO_DAEMON = '1';
  const driver = liveDriver();
  try {
    const daemon = await import('../mcp/daemon.mjs');
    const store = await import('../mcp/taskstate.mjs');
    const id = '0000aaaa-eeee-ffff-0000-222222222222';
    const dir = store.taskDir(id);
    mkdirSync(join(dir, 'drivers'), { recursive: true });
    const reportPath = join(dir, 'harness-report.md');
    writeFileSync(reportPath, '# harness report\n');
    writeFileSync(join(dir, 'drivers', 'S.stream.jsonl'), JSON.stringify({ type: 'result', total_cost_usd: 50, num_turns: 1, duration_ms: 1 }) + '\n');
    writeFileSync(store.taskPath(id), JSON.stringify({
      run_id: id, kind: 'task', store_path: store.taskPath(id), cwd: root, request: 'r', created_at: Date.now() - 3600000,
      flow: 'develop', size: 'S', max_retries: 2, driver_restarts: 2, base_ref: null, nodes: [],
      team: { opts: { budget_usd: 40, budget_grace_minutes: 5, budget_grace_usd: graceUsd } },
      harness_run: { cwd: root, opened_at: Date.now() - 3600000, report_path: reportPath, driver, run: null },
      budget_stopped: { at: Date.now() - agoMin * 60000, spend: 41, budget_usd: 40, skipped_packages: [] },
    }));
    for (let i = 0; i < 3; i++) await daemon.stepOnce(id);
    await new Promise((r) => setTimeout(r, 300));
    let alive = true;
    try { process.kill(driver.pid, 0); } catch { alive = false; }
    const killed = ledgerOf(dir).filter((e) => e.event === 'budget_killed' && e.pid === driver.pid).length;
    return { alive, killed, report: readFileSync(reportPath, 'utf8') };
  } finally {
    try { process.kill(-driver.pid, 'SIGKILL'); } catch {}
    if (was === undefined) delete process.env.HARNESS_TASKS_DIR; else process.env.HARNESS_TASKS_DIR = was;
    rmSync(root, { recursive: true, force: true });
  }
}

test('daemon tick: a size-S run past budget plus time grace has its driver killed and the report stays', async () => {
  const r = await daemonTickCase({ agoMin: 10, graceUsd: 1e9 });
  assert.equal(r.alive, false);
  assert.equal(r.killed, 1);
  assert.ok(r.report.length > 0);
});

test('daemon tick: a size-S run inside grace is not killed', async () => {
  const r = await daemonTickCase({ agoMin: 0, graceUsd: 1e9 });
  assert.equal(r.alive, true);
  assert.equal(r.killed, 0);
});

// ---------- a budget-stopped size-S run ends partial, not blocked, running or complete ----------

// withTask for a body that awaits (the driver's death is a signal, not a return value).
async function withTaskAsync(fn, { stream, opts = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'budget-s-end-'));
  const was = process.env.HARNESS_TASKS_DIR;
  process.env.HARNESS_TASKS_DIR = root;
  try {
    const dir = join(root, 'T1');
    mkdirSync(join(dir, 'drivers'), { recursive: true });
    if (stream) writeFileSync(join(dir, 'drivers', 'S.stream.jsonl'), stream);
    writeFileSync(join(dir, 'ledger.jsonl'), '');
    const task = { run_id: 'T1', cwd: root, nodes: [], created_at: Date.now() - 600000, team: { opts } };
    return await fn({ task, dir });
  } finally {
    if (was === undefined) delete process.env.HARNESS_TASKS_DIR; else process.env.HARNESS_TASKS_DIR = was;
    rmSync(root, { recursive: true, force: true });
  }
}
const until = async (cond, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (cond()) return true;
  return cond();
};
const gone = (pid) => { try { process.kill(pid, 0); return false; } catch { return true; } };
const over = JSON.stringify({ type: 'result', total_cost_usd: 2, num_turns: 1, duration_ms: 1 }) + '\n';
const killedEvents = (dir) => ledgerOf(dir).filter((e) => e.event === 'budget_killed' && e.node_id === 'S');

test('size-S spend crossing budget_usd: driver killed, task partial with a budget reason, report and ticket say so', async () => {
  await withTaskAsync(async ({ dir, task }) => {
    const driver = liveDriver();
    task.harness_run = { driver, cwd: dir, opened_at: Date.now() - 600000, run: null, report_path: join(dir, 'none.md') };
    try {
      mod.enforceBudget(task);
      const evs = ledgerOf(dir);
      assert.ok(evs.some((e) => e.event === 'budget_stopped' && e.spend === 2));
      const k = killedEvents(dir);
      assert.equal(k.length, 1);
      assert.equal(k[0].pid, driver.pid);
      assert.equal(k[0].killed_driver, true);
      assert.ok(k[0].reason && k[0].spend_at_kill === 2);
      assert.ok(await until(() => gone(driver.pid)), 'driver still alive');
      const st = facade.taskState(task);
      assert.equal(st.state, 'partial');
      assert.match(st.partial_reasons.join('\n'), /budget/);
      const report = renderHarnessReport(task);
      assert.match(report, /budget stopped/);
      assert.match(report, /PARTIAL/);
      assert.doesNotMatch(report, /restart budget|tm_retry/);
      assert.equal(epicTicketState(task), 'SETTLED');
    } finally {
      try { process.kill(-driver.pid, 'SIGKILL'); } catch {}
    }
  }, { stream: over, opts: { budget_usd: 1, budget_grace_minutes: 0 } });
});

test('size-S past grace with an exited pid, no driver, or a parked run: settled partial, one budget_killed killed_driver:false', async () => {
  const exited = spawn('true', [], { stdio: 'ignore' });
  await new Promise((r) => exited.on('exit', r));
  const cases = [
    { driver: { pid: exited.pid } },
    { driver: null },
    { driver: null, waiting_capacity: { reason: 'usage limit' } },
  ];
  for (const c of cases) {
    await withTaskAsync(async ({ dir, task }) => {
      task.harness_run = { ...c, cwd: dir, opened_at: Date.now() - 600000, run: null };
      mod.enforceBudget(task);
      mod.enforceBudget(task);
      assert.equal(task.budget_stopped.harness_killed, true);
      const k = killedEvents(dir);
      assert.equal(k.length, 1);
      assert.equal(k[0].killed_driver, false);
      assert.equal(k[0].pid, c.driver ? exited.pid : null);
      assert.equal(facade.taskState(task).state, 'partial');
    }, { stream: over, opts: { budget_usd: 1, budget_grace_minutes: 0 } });
  }
});

test('size-S run finished and accepted while harness_killed is set: still complete / DONE, report notes the stop', async () => {
  await withTaskAsync(async ({ dir, task }) => {
    const reportPath = join(dir, 'harness-report.md');
    writeFileSync(reportPath, '# harness report\n');
    const runDir = join(dir, 'run');
    mkdirSync(runDir);
    writeFileSync(join(runDir, 'manifest.json'), JSON.stringify({ teams_task: 'T1' }));
    writeFileSync(join(runDir, '04-goal-gate.json'), JSON.stringify({ pass: true, match_pct: 95 }));
    writeFileSync(join(runDir, '05-report.md'), '# done\n');
    task.harness_run = { driver: null, cwd: dir, opened_at: Date.now() - 600000, run: { route: 'fallback', run_dir: runDir }, report_path: reportPath };
    task.budget_stopped = { at: Date.now() - 600000, spend: 2, budget_usd: 1, harness_killed: true };
    assert.equal(facade.taskState(task).state, 'complete');
    assert.equal(epicTicketState(task), 'DONE');
    assert.match(renderHarnessReport(task), /budget_stopped fired at \$2\.00/);
  }, { opts: { budget_usd: 1 } });
});

// The daemon tick path past grace, polled instead of slept on (see daemonTickCase for the setup).
test('daemon tick: a size-S run past grace ends partial, with budget_killed in the ledger', async () => {
  const root = mkdtempSync(join(tmpdir(), 'budget-s-tick-'));
  const was = process.env.HARNESS_TASKS_DIR;
  process.env.HARNESS_TASKS_DIR = root;
  process.env.TEAMS_RUNS_DIR ??= 'off';
  process.env.HARNESS_TEST_NO_DAEMON = '1';
  const driver = liveDriver();
  try {
    const daemon = await import('../mcp/daemon.mjs');
    const store = await import('../mcp/taskstate.mjs');
    const id = '0000aaaa-eeee-ffff-0000-333333333333';
    const dir = store.taskDir(id);
    mkdirSync(join(dir, 'drivers'), { recursive: true });
    writeFileSync(join(dir, 'drivers', 'S.stream.jsonl'), over);
    writeFileSync(store.taskPath(id), JSON.stringify({
      run_id: id, kind: 'task', store_path: store.taskPath(id), cwd: root, request: 'r', created_at: Date.now() - 3600000,
      flow: 'develop', size: 'S', max_retries: 2, driver_restarts: 2, base_ref: null, nodes: [],
      team: { opts: { budget_usd: 1, budget_grace_minutes: 5, budget_grace_usd: 1e9 } },
      harness_run: { cwd: root, opened_at: Date.now() - 3600000, report_path: join(dir, 'none.md'), driver, run: null },
      budget_stopped: { at: Date.now() - 10 * 60000, spend: 1.5, budget_usd: 1, skipped_packages: [] },
    }));
    for (let i = 0; i < 3; i++) await daemon.stepOnce(id);
    assert.ok(await until(() => gone(driver.pid)), 'driver still alive');
    assert.equal(killedEvents(dir).length, 1);
    assert.equal(facade.taskState(JSON.parse(readFileSync(store.taskPath(id), 'utf8'))).state, 'partial');
  } finally {
    try { process.kill(-driver.pid, 'SIGKILL'); } catch {}
    if (was === undefined) delete process.env.HARNESS_TASKS_DIR; else process.env.HARNESS_TASKS_DIR = was;
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------- the stop's own hold (F7-AC-7, F7-AC-11) ----------
const holdEvents = (dir) => ledgerOf(dir).filter((e) => ['budget_stopped', 'task_held', 'task_resumed'].includes(e.event));

test('enforceBudget at the stop: one budget_stopped, one task_held {budget_stopped, since, engine}; a second tick writes neither', async () => {
  const store = await import('../mcp/taskstate.mjs');
  withTask(({ dir, task }) => {
    mod.enforceBudget(task);
    mod.enforceBudget(task);
    assert.deepEqual(holdEvents(dir).map((e) => e.event), ['budget_stopped', 'task_held']);
    assert.deepEqual(Object.keys(task.hold).sort(), ['by', 'reason', 'since']);
    assert.equal(task.hold.reason, 'budget_stopped');
    assert.equal(task.hold.by, 'engine');
    assert.ok(Number.isFinite(Date.parse(task.hold.since)));
    // a later capacity park does not overwrite it
    assert.equal(store.holdIfIdle(task, 'waiting_capacity: usage limit'), false);
    assert.equal(task.hold.reason, 'budget_stopped');
    assert.equal(holdEvents(dir).length, 2);
  }, { stream: over, opts: { budget_usd: 1 } });
});

test('enforceBudget at the stop replaces an engine waiting_capacity hold: budget_stopped, task_resumed, task_held', () => {
  withTask(({ dir, task }) => {
    task.hold = { reason: 'waiting_capacity: usage limit', since: new Date().toISOString(), by: 'engine' };
    mod.enforceBudget(task);
    mod.enforceBudget(task);
    assert.deepEqual(holdEvents(dir).map((e) => [e.event, e.reason]), [
      ['budget_stopped', undefined], ['task_resumed', 'waiting_capacity: usage limit'], ['task_held', 'budget_stopped'],
    ]);
    assert.equal(task.hold.reason, 'budget_stopped');
  }, { stream: over, opts: { budget_usd: 1 } });
});

test('enforceBudget at the stop keeps a person\'s hold: no task_held, no task_resumed', () => {
  for (const reason of ['look first', 'waiting_capacity: typed by a person']) {
    withTask(({ dir, task }) => {
      const mine = { reason, since: new Date().toISOString(), by: 'person' };
      task.hold = { ...mine };
      mod.enforceBudget(task);
      mod.enforceBudget(task);
      assert.deepEqual(task.hold, mine);
      assert.deepEqual(holdEvents(dir).map((e) => e.event), ['budget_stopped']);
    }, { stream: over, opts: { budget_usd: 1 } });
  }
});

// ---------- nothing new spawns after the stop (F7-AC-9) ----------
// P1 runs on a live driver, P2 is parked on a usage limit, P3 is a ready dispatch; two finished
// driver streams of $3 each. Tick 1 runs now (the park is not due), the rest 61 minutes later
// (park due, time grace spent). The same fixture under a large budget is the control.
async function stopTicks(budgetUsd) {
  const { execFileSync } = await import('node:child_process');
  const root = mkdtempSync(join(tmpdir(), 'budget-ac9-'));
  const keys = ['HARNESS_TASKS_DIR', 'HARNESS_TEST_NO_DAEMON', 'HARNESS_CHILD_DRIVER', 'HARNESS_TEST_NO_DRIVER', 'TEAMS_RUNS_DIR'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  Object.assign(process.env, { HARNESS_TASKS_DIR: root, HARNESS_TEST_NO_DAEMON: '1', TEAMS_RUNS_DIR: 'off', HARNESS_CHILD_DRIVER: 'node -e 0 --' });
  delete process.env.HARNESS_TEST_NO_DRIVER;
  const driver = liveDriver();
  const realNow = Date.now;
  try {
    const daemon = await import('../mcp/daemon.mjs');
    const store = await import('../mcp/taskstate.mjs');
    const graph = await import('../mcp/graph.mjs');
    const cwd = join(root, 'repo');
    mkdirSync(cwd);
    const git = (...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, stdio: 'ignore' });
    git('init', '-q', '-b', 'main');
    writeFileSync(join(cwd, '.gitignore'), '.teams_output/\n');
    git('add', '-A');
    git('commit', '-qm', 'init');
    const childRun = (id) => {
      const wt = join(root, `wt-${id}`);
      mkdirSync(join(wt, '.teams_output', 'broker', 'runs'), { recursive: true });
      writeFileSync(join(wt, '.teams_output', 'broker', 'runs', `${id}.json`), JSON.stringify({ run_id: id, flow: 'develop', max_retries: 2, cwd: wt, spec: { subgoals: [{ id: 'U1', title: 'unit' }] }, nodes: [graph.node('implement:U1:1', 'implement', [], { state: 'pending', subgoal_id: 'U1' })] }));
      return { run_id: id, cwd: wt };
    };
    const id = '0000aaaa-eeee-ffff-0000-444444444444';
    const dir = store.taskDir(id);
    mkdirSync(join(dir, 'drivers'), { recursive: true });
    for (const n of ['judge_shape', 'judge_critique']) writeFileSync(join(dir, 'drivers', `${n}.stream.jsonl`), JSON.stringify({ type: 'result', total_cost_usd: 3, num_turns: 1, duration_ms: 1 }) + '\n');
    const done = (nid, stage, deps) => graph.node(nid, stage, deps, { state: 'done', result: { stage_ok: true } });
    const dispatch = (p, extra) => [graph.node(`dispatch:${p}:1`, 'dispatch', ['critique'], { subgoal_id: p, ...extra }), graph.node(`accept:${p}:1`, 'accept', [`dispatch:${p}:1`], { subgoal_id: p })];
    writeFileSync(store.taskPath(id), JSON.stringify({
      run_id: id, kind: 'task', store_path: store.taskPath(id), cwd, request: 'r', created_at: realNow(), flow: 'develop', flow_chosen: 'develop', size: 'L', max_retries: 2, driver_restarts: 2, base_ref: null,
      team: { opts: { budget_usd: budgetUsd, budget_grace_minutes: 5, max_parallel_teams: 4, max_live_drivers: 8 } },
      spec: { acceptance: ['a'], packages: ['P1', 'P2', 'P3'].map((p) => ({ id: p, title: p, flow: 'develop', brief: 'b', acceptance: ['a'], touches: [`${p}.txt`], deps: [] })) },
      nodes: [done('size', 'size', []), done('shape', 'shape', ['size']), done('critique', 'critique', ['shape']),
        ...dispatch('P1', { state: 'running', child: { ...childRun('c1'), driver: { ...driver, restarts: [], started_at: realNow() } } }),
        ...dispatch('P2', { state: 'running', child: { ...childRun('c2'), driver: { pid: 2 ** 22 + 778, restarts: [], started_at: realNow() }, waiting_capacity: { reason: "You've hit your session limit", since: realNow(), first_since: realNow(), parks: 1 } } }),
        ...dispatch('P3', {})],
    }));
    for (let i = 0; i < 5; i++) {
      if (i === 1) Date.now = () => realNow() + 61 * 60000;
      await daemon.stepOnce(id);
    }
    const task = JSON.parse(readFileSync(store.taskPath(id), 'utf8'));
    return { events: ledgerOf(dir), state: Object.fromEntries(task.nodes.map((n) => [n.node_id, n.state])), spawnedPids: task.nodes.map((n) => n.child && n.child.driver && n.child.driver.pid) };
  } finally {
    Date.now = realNow;
    try { process.kill(-driver.pid, 'SIGKILL'); } catch {}
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await new Promise((r) => setTimeout(r, 500));
    rmSync(root, { recursive: true, force: true });
  }
}

test('after budget_stopped: no new driver or dispatch, budget_killed after the grace, no parked dispatch resumed (control: same fixture under budget does all three)', async () => {
  const count = (r, ev, nodeId) => r.events.filter((e) => e.event === ev && (!nodeId || e.node_id === nodeId)).length;
  const control = await stopTicks(1000);
  assert.equal(count(control, 'budget_stopped'), 0);
  assert.equal(count(control, 'child_driver_spawned', 'dispatch:P3:1'), 1, 'control: the ready dispatch is opened');
  assert.equal(count(control, 'daemon_capacity_resumed'), 1, 'control: the parked dispatch is resumed once due');
  assert.equal(count(control, 'budget_killed'), 0);
  const capacityRestarts = control.events.filter((e) => e.event === 'child_driver_restarted' && e.node_id === 'dispatch:P2:1' && e.reason === 'reset_capacity');
  assert.equal(capacityRestarts.length, 1, "control: the parked dispatch's dead driver is restarted");

  // Judge starts are not verified here: this fixture has no judge process.
  const r = await stopTicks(5.9);
  assert.equal(count(r, 'budget_stopped'), 1);
  assert.equal(count(r, 'task_held'), 1);
  assert.equal(count(r, 'child_driver_spawned'), 0);
  assert.equal(count(r, 'child_driver_restarted'), 0);
  assert.equal(count(r, 'daemon_capacity_resumed'), 0);
  assert.equal(r.state['dispatch:P3:1'] === 'running', false, 'no new claim');
  assert.equal(count(r, 'budget_killed', 'dispatch:P2:1'), 1, 'the parked dispatch is settled at once');
  assert.equal(count(r, 'budget_killed', 'dispatch:P1:1'), 1, 'the running dispatch is killed after the grace');
  const at = (nodeId) => r.events.find((e) => e.event === 'budget_killed' && e.node_id === nodeId).ts;
  assert.ok(at('dispatch:P1:1') - at('dispatch:P2:1') >= 5 * 60000, 'P1 only after the grace');
});

// The tick above settles a parked dispatch at the stop, before its park is due, so it never reaches
// autoResumeCapacity's own refusal. Here the stop is set and the park is due but not yet settled.
// The clock is passed explicitly: the park is two hours old at `now`.
test('autoResumeCapacity under budget_stopped resumes no due, unsettled park (control: same fixture without the stop resumes)', async () => {
  const { mutateTask } = await import('../mcp/store.mjs');
  const was = process.env.HARNESS_TEST_NO_DRIVER;
  process.env.HARNESS_TEST_NO_DRIVER = '1';
  const resume = (stopped) => {
    let out;
    withTask(({ dir, task }) => {
      const now = Date.now();
      const since = now - 2 * 3600000;
      const parked = { reason: "You've hit your session limit", since, first_since: since, parks: 1 };
      const path = join(dir, 'task.json');
      Object.assign(task, { kind: 'task', store_path: path, nodes: [{ node_id: 'dispatch:P1:1', stage: 'dispatch', subgoal_id: 'P1', state: 'running', deps: [], after: [], child: { cwd: dir, run_id: 'c1', waiting_capacity: parked } }] });
      if (stopped) task.budget_stopped = { at: now, spend: 2 };
      writeFileSync(path, JSON.stringify(task));
      writeFileSync(join(dir, 'ledger.jsonl'), '');
      const resumed = mutateTask('T1', (t) => facade.autoResumeCapacity(t, now));
      const after = JSON.parse(readFileSync(path, 'utf8'));
      out = { resumed, parked: !!after.nodes[0].child.waiting_capacity, events: ledgerOf(dir).map((e) => e.event) };
    }, { stream: null });
    return out;
  };
  try {
    assert.deepEqual(resume(false), { resumed: true, parked: false, events: ['child_driver_capacity_cleared', 'daemon_capacity_resumed'] });
    assert.deepEqual(resume(true), { resumed: false, parked: true, events: [] });
  } finally {
    if (was === undefined) delete process.env.HARNESS_TEST_NO_DRIVER; else process.env.HARNESS_TEST_NO_DRIVER = was;
  }
});

// ---------- closeFailedPlanning: the deciding attempt (card 129, E-89982ed5) ----------
const pNode = (node_id, stage, subgoal_id, attempt, state, extra = {}) => ({
  node_id, stage, subgoal_id, attempt, deps: [], after: [], state, final: state === 'failed' || state === 'done', result: null, ...extra,
});
function closePlanning(task) {
  const root = mkdtempSync(join(tmpdir(), 'cfp-'));
  const was = process.env.HARNESS_TASKS_DIR;
  process.env.HARNESS_TASKS_DIR = root;
  try {
    const closed = mod.closeFailedPlanning(task);
    return { closed, skipped: task.nodes.filter((n) => n.state === 'skipped') };
  } finally {
    if (was === undefined) delete process.env.HARNESS_TASKS_DIR; else process.env.HARNESS_TASKS_DIR = was;
    rmSync(root, { recursive: true, force: true });
  }
}
const planTask = (nodes) => ({ run_id: 'cfp-test', nodes, planning_pkgs: [{ id: 'PLAN-F2' }] });

test('closeFailedPlanning names the deciding attempt: E-89982ed5 replay picks plan-integrate:3, not dispatch:PLAN-F2:2', () => {
  const task = planTask([
    pNode('dispatch:PLAN-F2:1', 'dispatch', 'PLAN-F2', 1, 'done'),
    pNode('accept:PLAN-F2:1', 'accept', 'PLAN-F2', 1, 'failed', { result: { reason: 'gaps' } }),
    pNode('dispatch:PLAN-F2:2', 'dispatch', 'PLAN-F2', 2, 'failed', { result: { reason: 'no retry left' } }),
    pNode('dispatch:PLAN-F2:3', 'dispatch', 'PLAN-F2', 3, 'done'),
    pNode('accept:PLAN-F2:3', 'accept', 'PLAN-F2', 3, 'done', { result: { match_pct: 92 } }),
    pNode('plan-integrate:3', 'plan-integrate', null, 3, 'failed', { result: { reason: 'integrate refused' } }),
    pNode('shape', 'shape', null, 1, 'unreachable', { final: false }),
  ]);
  const { closed, skipped } = closePlanning(task);
  assert.equal(closed, true);
  assert.equal(task.planning_failed.node_id, 'plan-integrate:3');
  assert.deepEqual(skipped.map((n) => n.node_id), ['shape']);
  assert.match(skipped[0].result.reason, /planning stopped at plan-integrate:3 with no retry left/);
  const w = unfinishedWork(task);
  assert.equal(w.partial, true);
  assert.ok(w.partial_reasons[0].startsWith('planning stopped at plan-integrate:3'));
  assert.ok(!w.partial_reasons.join('\n').includes('PLAN-F2:2'));
});

test('closeFailedPlanning control: a planning card whose last attempt failed final is still chosen', () => {
  const task = planTask([
    pNode('dispatch:PLAN-F2:1', 'dispatch', 'PLAN-F2', 1, 'failed', { result: { reason: 'first' } }),
    pNode('dispatch:PLAN-F2:2', 'dispatch', 'PLAN-F2', 2, 'failed', { result: { reason: 'second' } }),
    pNode('shape', 'shape', null, 1, 'unreachable', { final: false }),
  ]);
  assert.equal(closePlanning(task).closed, true);
  assert.equal(task.planning_failed.node_id, 'dispatch:PLAN-F2:2');
  assert.equal(task.planning_failed.reason, 'second');
});

test('closeFailedPlanning and unfinishedWork say rejected twice for the same gaps when the deciding node failed on a repeat', () => {
  const task = planTask([
    pNode('plan-integrate:1', 'plan-integrate', null, 1, 'failed', { result: { reason: 'r1' } }),
    pNode('plan-integrate:2', 'plan-integrate', null, 2, 'failed', {
      result: { reason: 'rejected twice for the same gaps: PLAN-F2: F2-US-1', failure_kind: 'repeated-identical-rejection' },
    }),
    pNode('shape', 'shape', null, 1, 'unreachable', { final: false }),
  ]);
  const { skipped } = closePlanning(task);
  assert.equal(task.planning_failed.node_id, 'plan-integrate:2');
  assert.equal(task.planning_failed.failure_kind, 'repeated-identical-rejection');
  assert.equal(skipped[0].result.reason, 'skipped: planning stopped at plan-integrate:2: rejected twice for the same gaps');
  assert.ok(unfinishedWork(task).partial_reasons[0].startsWith('planning stopped at plan-integrate:2: rejected twice for the same gaps: '));
  assert.ok(!skipped[0].result.reason.includes('no retry left'));
});

// ---- E-13a73b34 replay: a task's account is its own <taskDir>/drivers/ only ----
// fixtures/budget-13a73b34 holds the ledger of E-13a73b34 (size S, budget $50, stopped at $1970.94),
// the S stream as it stood before its result line and the five demo streams its driver wrote under
// worktrees/S/tmp/card182/tasks/<id>/drivers/. S.stream.jsonl cannot carry a comment: it is the real
// 3.5 MB stream reduced to its two per-model usage sums (Sonnet 3.9920 + Opus 4.4909 = $8.4829 priced),
// with no result line, so it is a running session as at the stop. No directory in the fixture is named
// drivers (an older teams walking a worktree of this repo would count it as spend); the layout is built
// in a mkdtemp root.
const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'budget-13a73b34');
const RUN = '13a73b34-b351-4600-9b1e-4b9e44650d5c';
const FOREIGN = {
  'c0ffee00-0179-4a00-8000-000000000179/dispatch_P1_1.stream.jsonl': '2ea513113fdc9d627b927402c36960d76436dbe959d09c818f4b8d671de6fe3f',
  'c0ffee00-0179-4a00-8000-000000000179/dispatch_P1_2.stream.jsonl': 'a790dc3c0ea8d6a04eba8b77adb5ddbdf14d29fe04f222f452d5f6bf3e1294fd',
  'c0ffee00-0179-4a00-8000-000000000179/dispatch_P2_1.stream.jsonl': 'df8aec25a84f7751ec3c0e281e803b466c4cc6e48f6f962a56b6d32cd728dcb1',
  'c0ffee00-0179-4a00-8000-000000000179/judge_P1_1.stream.jsonl': 'e310529ce59b3853a93928b2020173df9a20525bb0117ad5485cda2ded91056d',
  '4e1d0000-0179-4a00-8000-000000000180/dispatch_P1_1.stream.jsonl': 'd54700104cf5bc33de5139146ad6d62e22ddc7a41f330b9b2a7e5ffc0e9e4e65',
};
const fixText = (...p) => readFileSync(join(FIX, ...p), 'utf8');
const LEDGER_FIX = fixText('ledger.jsonl');
const LEDGER_LINES = LEDGER_FIX.split('\n').filter(Boolean);
const KILLED = JSON.parse(LEDGER_LINES.find((l) => l.includes('"budget_killed"'))).spend_at_kill;
// the ledger as the daemon had it before its stop
const BEFORE_STOP = LEDGER_LINES.slice(0, LEDGER_LINES.findIndex((l) => l.includes('"daemon_spawned"')) + 1).join('\n') + '\n';

function replay(fn, ledger, { run = RUN, fix = FIX, budget = 50, own = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'budget-13a73b34-'));
  const was = process.env.HARNESS_TASKS_DIR;
  process.env.HARNESS_TASKS_DIR = root;
  try {
    const dir = join(root, run);
    mkdirSync(join(dir, 'drivers'), { recursive: true });
    writeFileSync(join(dir, 'drivers', 'S.stream.jsonl'), readFileSync(join(fix, 'S.stream.jsonl'), 'utf8'));
    for (const [file, text] of Object.entries(own)) writeFileSync(join(dir, 'drivers', file), text);
    for (const rel of Object.keys(FOREIGN)) {
      const [id, file] = rel.split('/');
      mkdirSync(join(dir, 'worktrees', 'S', 'tmp', 'card182', 'tasks', id, 'drivers'), { recursive: true });
      writeFileSync(join(dir, 'worktrees', 'S', 'tmp', 'card182', 'tasks', id, 'drivers', file), fixText('foreign', rel));
    }
    writeFileSync(join(dir, 'ledger.jsonl'), ledger);
    const task = { run_id: run, cwd: root, size: 'S', nodes: [], created_at: Date.now() - 600000, team: { opts: { budget_usd: budget } } };
    return fn({ dir, task });
  } finally {
    if (was === undefined) delete process.env.HARNESS_TASKS_DIR; else process.env.HARNESS_TASKS_DIR = was;
    rmSync(root, { recursive: true, force: true });
  }
}

test('E-13a73b34 fixture is pinned: ledger, five foreign streams, a result-less S stream of three lines', () => {
  assert.equal(createHash('sha256').update(LEDGER_FIX).digest('hex'), 'a705576d122481bc384a345d8857a8388bd15eca14ffa1a0e932b40394440653');
  for (const [rel, sha] of Object.entries(FOREIGN)) assert.equal(createHash('sha256').update(fixText('foreign', rel)).digest('hex'), sha, rel);
  const s = fixText('S.stream.jsonl');
  assert.equal(s.split('\n').length, 4);
  assert.ok(s.endsWith('\n'));
  assert.ok(!s.includes('"result"'));
});

test('E-13a73b34: the task figure counts its own S stream only, not the demo streams under its worktree', () => {
  replay(({ dir, task }) => {
    const f = taskFigure(dir, task);
    // 8.4829 priced x DEFAULT_UPLIFT.S (1.32, uncalibrated: no finished S session) = 11.197; the 10% band
    // around the exact 11.8707 depends on that constant; spend < 50 is the hard bar.
    assert.ok(f.spend < 50, String(f.spend));
    assert.ok(Math.abs(f.spend - 11.8707) / 11.8707 < 0.1, String(f.spend));
    assert.deepEqual(Object.keys(costByStage(f.live)), ['S']);
  }, BEFORE_STOP);
});

test('E-13a73b34: budgetStatus is under budget and enforceBudget writes no budget_warning or budget_stopped', () => {
  replay(({ dir, task }) => {
    const s = mod.budgetStatus(task);
    assert.equal(s.over, false);
    assert.ok(s.pct < 1, String(s.pct));
    mod.enforceBudget(task);
    const evs = ledgerOf(dir).map((e) => e.event);
    assert.ok(!evs.includes('budget_stopped'));
    assert.ok(!evs.includes('budget_warning'));
  }, BEFORE_STOP);
});

// The walk reached spend_at_kill ($1977.38) only while the foreign demo streams' 231x ratios calibrated S;
// UPLIFT_BAND drops them, so the S session reads the default uplift (1.32 x 8.4829 = 11.1974) and the
// walk is 11.1974 + foreign exact 3.75 + foreign uncalibrated estimates 0.0483 = 14.9957.
test('E-13a73b34 control: the recursive walk (bench workspaces) no longer reaches spend_at_kill once the band drops the foreign samples', () => {
  replay(({ dir }) => {
    const c = collectDriverCosts(dir);
    assert.ok(Math.abs(c.cost_usd - 14.9957) < 0.01, `${c.cost_usd} vs 14.9957 (was ${KILLED})`);
    assert.equal(c.sessions, 6);
  }, BEFORE_STOP);
});

test('E-13a73b34: the full ledger with its estimated cost_recorded does not raise the figure', () => {
  replay(({ dir, task }) => {
    assert.ok(taskFigure(dir, task).spend < 50);
  }, LEDGER_FIX);
});

// ---- E-88b3fed2 replay: the same stop, budget $40, one S session of $11.72 stopped at $2063 ----
// fixtures/budget-88b3fed2 holds its ledger (13 lines, verbatim) and its S stream reduced to two summed
// assistant messages (Sonnet 3.6112 + Opus 5.2662 = $8.8775 priced, no result line). The five foreign demo
// streams are the budget-13a73b34 ones (same bytes). No directory in the fixture is named drivers.
const FIX88 = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'budget-88b3fed2');
const RUN88 = '88b3fed2-9632-4c3f-b068-94a4707312e1';
const LEDGER88 = readFileSync(join(FIX88, 'ledger.jsonl'), 'utf8');
const L88 = LEDGER88.split('\n').filter(Boolean);
const KILLED88 = JSON.parse(L88.find((l) => l.includes('"budget_killed"'))).spend_at_kill;
const BEFORE_STOP88 = L88.slice(0, L88.findIndex((l) => l.includes('"daemon_spawned"')) + 1).join('\n') + '\n';
const replay88 = (fn, ledger, own) => replay(fn, ledger, { run: RUN88, fix: FIX88, budget: 40, own });

test('E-88b3fed2 fixture is pinned: a 13-line ledger and a result-less S stream of three lines', () => {
  assert.equal(L88.length, 13);
  assert.equal(createHash('sha256').update(LEDGER88).digest('hex'), '6c415cc3916259c1869e47d21d8718f15ebc244d844dfd253d2c4e973b4e3a43');
  const s = readFileSync(join(FIX88, 'S.stream.jsonl'), 'utf8');
  assert.equal(createHash('sha256').update(s).digest('hex'), '52ea8d11f6f3e4f9495735b3f29808ef113c1de9b989731664f5f249b0c010d1');
  assert.equal(s.split('\n').length, 4);
  assert.ok(s.endsWith('\n'));
  assert.ok(!s.includes('"result"'));
});

test('E-88b3fed2: the task figure counts its own S stream only, not the demo streams under its worktree', () => {
  replay88(({ dir, task }) => {
    const f = taskFigure(dir, task);
    // 8.8775 priced x DEFAULT_UPLIFT.S (1.32, uncalibrated: no finished S session) = 11.7182
    assert.ok(f.spend < 40, String(f.spend));
    assert.ok(Math.abs(f.spend - 11.7182) < 0.01, String(f.spend));
    assert.deepEqual(Object.keys(costByStage(f.live)), ['S']);
  }, BEFORE_STOP88);
});

test('E-88b3fed2 control: the recursive walk (bench workspaces) no longer reaches spend_at_kill once the band drops the foreign samples', () => {
  replay88(({ dir }) => {
    const c = collectDriverCosts(dir);
    // S 11.7182 uncalibrated + foreign exact 3.75 + foreign uncalibrated estimates 0.0483
    assert.ok(Math.abs(c.cost_usd - 15.5165) < 0.02, `${c.cost_usd} vs 15.5165 (was ${KILLED88})`);
    assert.equal(c.sessions, 6);
  }, BEFORE_STOP88);
});

test('E-88b3fed2: budgetStatus is under budget and enforceBudget writes no budget_warning or budget_stopped', () => {
  replay88(({ dir, task }) => {
    assert.equal(mod.budgetStatus(task).over, false);
    mod.enforceBudget(task);
    const evs = ledgerOf(dir).map((e) => e.event);
    assert.ok(!evs.includes('budget_stopped'));
    assert.ok(!evs.includes('budget_warning'));
  }, BEFORE_STOP88);
});

test('E-88b3fed2: the full ledger with its estimated cost_recorded does not raise the figure', () => {
  replay88(({ dir, task }) => {
    assert.ok(taskFigure(dir, task).spend < 40);
  }, LEDGER88);
});

test('[uplift-band] an out-of-band finished sample in the task\'s own drivers/ does not calibrate its running S session', () => {
  const finished = readFileSync(join(FIX, 'foreign', 'c0ffee00-0179-4a00-8000-000000000179', 'dispatch_P1_1.stream.jsonl'), 'utf8');
  replay88(({ dir, task }) => {
    const f = taskFigure(dir, task);
    // S 11.7182 (default uplift: the 231x sample is outside UPLIFT_BAND) + the finished session's exact 2.5
    assert.ok(Math.abs(f.spend - 14.2182) < 0.01, `${f.spend} vs 14.2182`);
    assert.equal(mod.budgetStatus(task).over, false);
    mod.enforceBudget(task);
    assert.ok(!ledgerOf(dir).some((e) => e.event === 'budget_stopped'));
  }, BEFORE_STOP88, { 'dispatch_P1_1.stream.jsonl': finished });
});
