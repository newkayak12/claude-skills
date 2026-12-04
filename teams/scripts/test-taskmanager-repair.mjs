#!/usr/bin/env node
// taskmanager-repair.mjs owns repair, defect STORYs, upstream defects and the audit phase-Team;
// taskmanager.mjs re-exports its public names unchanged.
//
//   node --test teams/scripts/test-taskmanager-repair.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as facade from '../mcp/taskmanager.mjs';
import * as mod from '../mcp/taskmanager-repair.mjs';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { taskDir, taskPath } from '../mcp/taskstate.mjs';

const OWNED = [
  'reintegrateExhausted', 'autoReshape', 'autoRetryPackages', 'clearCapacity', 'capacityResetAt',
  'autoResumeCapacity', 'pendingRejudgeAt', 'autoRejudge', 'autoRepair', 'settleQaRound', 'reproGate',
];

test('every public name taskmanager-repair.mjs owns is the facade\'s own binding', () => {
  for (const name of OWNED) {
    assert.equal(typeof mod[name], 'function', `${name} is not exported by taskmanager-repair.mjs`);
    assert.equal(facade[name], mod[name], `${name} on the facade is not the module's binding`);
  }
});

// ---- card 169 P3: tm_retry reset_capacity clears a run-wide vendor exclusion ----

const BWRAP = 'bwrap: loopback: Failed RTM_NEWADDR';
const C2 = `sandbox-start: ${BWRAP}: Operation not permitted (tried: read-only, danger-full-access)`;
const ROUTING = { outcome: 'vendor-failure', attempts: [{ vendor: 'codex', reason: BWRAP }], cause: BWRAP };

// A running dispatch child (no park, no driver) over a hand-built child run; no driver is launched.
function withExcludedChild(run, fn) {
  const root = mkdtempSync(join(tmpdir(), 'p3-repair-'));
  const saved = { HARNESS_TASKS_DIR: process.env.HARNESS_TASKS_DIR, TEAMS_RUNS_DIR: process.env.TEAMS_RUNS_DIR, HARNESS_TEST_NO_DRIVER: process.env.HARNESS_TEST_NO_DRIVER };
  Object.assign(process.env, { HARNESS_TASKS_DIR: root, TEAMS_RUNS_DIR: 'off', HARNESS_TEST_NO_DRIVER: '1' });
  try {
    const id = '0000aaaa-eeee-ffff-0000-169000000003';
    const wt = join(root, 'wt');
    const runFile = join(wt, '.teams_output', 'broker', 'runs', 'c1.json');
    mkdirSync(join(wt, '.teams_output', 'broker', 'runs'), { recursive: true });
    mkdirSync(taskDir(id), { recursive: true });
    writeFileSync(join(taskDir(id), 'ledger.jsonl'), '');
    writeFileSync(runFile, JSON.stringify({ run_id: 'c1', flow: 'develop', max_retries: 2, cwd: wt, ...run }));
    const task = {
      run_id: id, kind: 'task', store_path: taskPath(id), cwd: root, created_at: Date.now(), team: { opts: {} },
      nodes: [{ node_id: 'dispatch:P1:1', stage: 'dispatch', subgoal_id: 'P1', state: 'running', deps: [], after: [], child: { cwd: wt, run_id: 'c1' } }],
    };
    writeFileSync(taskPath(id), JSON.stringify(task));
    const readRun = () => JSON.parse(readFileSync(runFile, 'utf8'));
    const events = () => readFileSync(join(taskDir(id), 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).event);
    return fn({ task, readRun, events });
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(root, { recursive: true, force: true });
  }
}
const pendingNode = (id, extra) => ({ node_id: id, stage: 'implement', state: 'pending', deps: [], after: [], subgoal_id: 'U1', assignment: { vendor: 'codex' }, routing: ROUTING, ...extra });
const excludedRun = () => ({ unavailable_vendors: { codex: C2 }, nodes: [pendingNode('implement:U1:1', {}), pendingNode('implement:U2:1', { ticket: 'T-1' })] });

test('clearCapacity with exclusions: an exclusion-only child is reopened and counted resumed, its run cleared, routing deleted on ticketless pending nodes only (F2-AC-20)', () => {
  withExcludedChild(excludedRun(), ({ task, readRun, events }) => {
    const resumed = mod.clearCapacity(task, null, { exclusions: true });
    assert.deepEqual(resumed, ['dispatch:P1:1']);
    assert.ok(events().includes('child_driver_exclusion_cleared'));
    const run = readRun();
    assert.deepEqual(run.unavailable_vendors, {});
    assert.equal(run.capacity_epoch, 1);
    const [free, ticketed] = run.nodes;
    assert.equal('routing' in free, false);
    assert.equal('assignment' in free, false);
    assert.deepEqual(ticketed.routing, ROUTING);
  });
});

test('clearCapacity with exclusions leaves a child with neither a park nor an exclusion untouched (F2-AC-21)', () => {
  withExcludedChild({ nodes: [pendingNode('implement:U1:1', {})] }, ({ task, readRun, events }) => {
    assert.deepEqual(mod.clearCapacity(task, null, { exclusions: true }), []);
    assert.deepEqual(events(), []);
    assert.deepEqual(readRun().nodes[0].routing, ROUTING);
  });
});

test('clearCapacity without the opt-in neither clears an exclusion nor respawns (AC-1)', () => {
  withExcludedChild(excludedRun(), ({ task, readRun, events }) => {
    assert.deepEqual(mod.clearCapacity(task, null), []);
    assert.deepEqual(events(), []);
    assert.equal(readRun().unavailable_vendors.codex, C2);
  });
});

test('autoResumeCapacity leaves an exclusion-only child in place however old the run (AC-1)', () => {
  withExcludedChild(excludedRun(), ({ task, readRun, events }) => {
    assert.equal(mod.autoResumeCapacity(task, Date.now() + 24 * 3600000), false);
    assert.deepEqual(events(), []);
    assert.equal(readRun().unavailable_vendors.codex, C2);
  });
});

test('clearCapacity with exclusions scoped to another package leaves this child alone', () => {
  withExcludedChild(excludedRun(), ({ task, readRun }) => {
    assert.deepEqual(mod.clearCapacity(task, 'P9', { exclusions: true }), []);
    assert.equal(readRun().unavailable_vendors.codex, C2);
  });
});

test('capacityResetAt: an unparseable reason falls back to since + 30 minutes', () => {
  assert.equal(mod.capacityResetAt('nothing here', 1000), 1000 + 30 * 60 * 1000);
});

test('capacityResetAt: "resets 5:40pm (UTC)" is the first 17:40 UTC after since', () => {
  const since = Date.UTC(2026, 0, 1, 12, 0);
  assert.equal(mod.capacityResetAt('You\'ve hit your limit · resets 5:40pm (UTC)', since), Date.UTC(2026, 0, 1, 17, 40));
});
