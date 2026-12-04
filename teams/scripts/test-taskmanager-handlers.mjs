#!/usr/bin/env node
// taskmanager-handlers.mjs owns the tool handlers (events, wait, board, open, run, retry, file,
// status); taskmanager.mjs re-exports its public names unchanged.
//
//   node --test teams/scripts/test-taskmanager-handlers.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as facade from '../mcp/taskmanager.mjs';
import * as mod from '../mcp/taskmanager-handlers.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { node as graphNode } from '../mcp/graph.mjs';
import { taskDir, taskPath } from '../mcp/taskstate.mjs';

const OWNED = [
  'prdStories', 'stripDocumentAcceptance', 'missingPrdSections', 'syncTickets', 'appendBoardTransitions',
  'requireRunnable', 'delegateIfSmall',
];

test('every public name taskmanager-handlers.mjs owns is the facade\'s own binding', () => {
  for (const name of OWNED) {
    assert.equal(typeof mod[name], 'function', `${name} is not exported by taskmanager-handlers.mjs`);
    assert.equal(facade[name], mod[name], `${name} on the facade is not the module's binding`);
  }
});

test('stripDocumentAcceptance drops the document\'s own acceptance from a story unless the request declared it', () => {
  const stories = [{ acceptance: ['AC-1: foo', 'bar'] }];
  assert.deepEqual(mod.stripDocumentAcceptance(stories, ['foo'], []), [{ acceptance: ['bar'] }]);
  assert.deepEqual(mod.stripDocumentAcceptance(stories, ['foo'], ['foo']), [{ acceptance: ['AC-1: foo', 'bar'] }]);
});

test('missingPrdSections: no document at all is every section missing, not none', () => {
  assert.ok(mod.missingPrdSections('/', []).length > 0);
});

// ---- card 169 P3: tm_status shows why a vendor was passed over ----

const BWRAP = 'bwrap: loopback: Failed RTM_NEWADDR';
const C2 = `sandbox-start: ${BWRAP}: Operation not permitted (tried: read-only, danger-full-access)`;
const ROUTING = { outcome: 'vendor-failure', attempts: [{ vendor: 'codex', reason: BWRAP }], cause: BWRAP };

// A task file plus one run file under a throwaway tasks dir; `task` is merged over the base task.
function withStatusTask(run, task, fn) {
  const root = mkdtempSync(join(tmpdir(), 'p3-handlers-'));
  const saved = { HARNESS_TASKS_DIR: process.env.HARNESS_TASKS_DIR, TEAMS_RUNS_DIR: process.env.TEAMS_RUNS_DIR, HARNESS_TEST_NO_DRIVER: process.env.HARNESS_TEST_NO_DRIVER };
  Object.assign(process.env, { HARNESS_TASKS_DIR: root, TEAMS_RUNS_DIR: 'off', HARNESS_TEST_NO_DRIVER: '1' });
  try {
    const id = '0000aaaa-eeee-ffff-0000-169000000002';
    const wt = join(root, 'wt');
    mkdirSync(join(wt, '.teams_output', 'broker', 'runs'), { recursive: true });
    mkdirSync(join(taskDir(id), 'drivers'), { recursive: true });
    writeFileSync(join(wt, '.teams_output', 'broker', 'runs', 'c1.json'), JSON.stringify({ run_id: 'c1', flow: 'develop', max_retries: 2, cwd: wt, ...run }));
    writeFileSync(taskPath(id), JSON.stringify({
      run_id: id, kind: 'task', store_path: taskPath(id), cwd: root, request: 'r', created_at: Date.now(), flow: 'develop', flow_chosen: 'develop', max_retries: 2, driver_restarts: 2,
      team: { opts: {} }, nodes: [], ...task(wt),
    }));
    return fn(id);
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(root, { recursive: true, force: true });
  }
}
const blockedImplement = (extra = {}) => graphNode('implement:U1:1', 'implement', [], { state: 'failed', subgoal_id: 'U1', result: { stage_ok: false, reason: 'x' }, ...extra });

test('tm_status of a size-S task shows s_run unavailable_vendors and the blocked node cause, like the child entry (F2-AC-13)', () => {
  const run = { unavailable_vendors: { codex: C2 }, nodes: [blockedImplement({ routing: ROUTING })] };
  withStatusTask(run, (wt) => ({ size: 'S', s_run: { cwd: wt, run_id: 'c1' } }), (id) => {
    const s = mod.toolStatus({ task_id: id }).s_run;
    assert.equal(s.unavailable_vendors.codex, C2);
    assert.deepEqual(s.blocked_nodes, [{ node_id: 'implement:U1:1', cause: BWRAP }]);
    assert.match(JSON.stringify(s), /bwrap: loopback: Failed RTM_NEWADDR/);
  });
});

test('tm_status of a size-S task whose run lost nothing has no new s_run keys (AC-2)', () => {
  withStatusTask({ nodes: [blockedImplement()] }, (wt) => ({ size: 'S', s_run: { cwd: wt, run_id: 'c1' } }), (id) => {
    const s = mod.toolStatus({ task_id: id }).s_run;
    assert.equal('unavailable_vendors' in s, false);
    assert.equal('blocked_nodes' in s, false);
  });
});

test('tm_status lists a dispatch child\'s unavailable_vendors and per-node cause (F2-AC-10, F2-AC-11)', () => {
  const child = (wt) => ({ size: 'L', nodes: [graphNode('dispatch:P1:1', 'dispatch', [], { subgoal_id: 'P1', state: 'running', child: { cwd: wt, run_id: 'c1' } })] });
  withStatusTask({ unavailable_vendors: { codex: C2 }, nodes: [blockedImplement({ routing: ROUTING })] }, child, (id) => {
    const n = mod.toolStatus({ task_id: id }).nodes[0];
    assert.equal(n.unavailable_vendors.codex, C2);
    assert.deepEqual(n.blocked_nodes, [{ node_id: 'implement:U1:1', cause: BWRAP }]);
    assert.match(JSON.stringify(n), /bwrap: loopback: Failed RTM_NEWADDR/);
  });
  withStatusTask({ nodes: [blockedImplement({ routing: ROUTING })] }, child, (id) => {
    const n = mod.toolStatus({ task_id: id }).nodes[0];
    assert.equal('unavailable_vendors' in n, false);
    assert.match(JSON.stringify(n), /bwrap: loopback: Failed RTM_NEWADDR/);
  });
  withStatusTask({ nodes: [blockedImplement()] }, child, (id) => {
    const n = mod.toolStatus({ task_id: id }).nodes[0];
    assert.equal('unavailable_vendors' in n || 'blocked_nodes' in n, false);
  });
});
