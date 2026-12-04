#!/usr/bin/env node
// taskmanager-claims.mjs owns claims, spawns out of the transaction and open intents (tm_next,
// tm_submit); taskmanager.mjs re-exports its public names unchanged.
//
//   node --test teams/scripts/test-taskmanager-claims.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as facade from '../mcp/taskmanager.mjs';
import * as mod from '../mcp/taskmanager-claims.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { node as graphNode } from '../mcp/graph.mjs';
import * as store from '../mcp/taskstate.mjs';

const OWNED = [
  'liveClaim', 'claimNode', 'applyClaim', 'readyToJudge', 'refreshTask', 'advanceDispatches',
  'serviceRunningDispatches', 'prepareReadyIntegrations', 'foldDispatch', 'promoteManagerHumanGates',
];

test('every public name taskmanager-claims.mjs owns is the facade\'s own binding', () => {
  for (const name of OWNED) {
    assert.equal(typeof mod[name], 'function', `${name} is not exported by taskmanager-claims.mjs`);
    assert.equal(facade[name], mod[name], `${name} on the facade is not the module's binding`);
  }
});

test('__storeHooks is one object: the facade and the module hand out the same one', () => {
  assert.equal(typeof mod.__storeHooks, 'object');
  assert.equal(facade.__storeHooks, mod.__storeHooks);
});

test('liveClaim: no claim, or a token this process does not hold, is not live', () => {
  assert.equal(mod.liveClaim(null), false);
  assert.equal(mod.liveClaim({}), false);
  assert.equal(mod.liveClaim({ token: 'never-claimed-here', pid: process.pid }), false);
});

// ---- card 169 P3: tm_next names why a child's vendor was passed over ----

const BWRAP = 'bwrap: loopback: Failed RTM_NEWADDR';
const C2 = `sandbox-start: ${BWRAP}: Operation not permitted (tried: read-only, danger-full-access)`;
const ROUTING = { outcome: 'vendor-failure', attempts: [{ vendor: 'codex', reason: BWRAP }], cause: BWRAP };
const FOLD = 'tm_submit({task_id, node_id: "dispatch:P1:1"})';

function withChild(childRun, fn) {
  const root = mkdtempSync(join(tmpdir(), 'p3-claims-'));
  const saved = { HARNESS_TASKS_DIR: process.env.HARNESS_TASKS_DIR, TEAMS_RUNS_DIR: process.env.TEAMS_RUNS_DIR, HARNESS_TEST_NO_DRIVER: process.env.HARNESS_TEST_NO_DRIVER };
  Object.assign(process.env, { HARNESS_TASKS_DIR: root, TEAMS_RUNS_DIR: 'off', HARNESS_TEST_NO_DRIVER: '1' });
  try {
    const id = '0000aaaa-eeee-ffff-0000-169000000001';
    const cwd = join(root, 'repo'); const wt = join(root, 'wt');
    mkdirSync(join(wt, '.teams_output', 'broker', 'runs'), { recursive: true });
    mkdirSync(join(store.taskDir(id), 'drivers'), { recursive: true });
    writeFileSync(join(wt, '.teams_output', 'broker', 'runs', 'c1.json'), JSON.stringify({ run_id: 'c1', flow: 'develop', max_retries: 2, cwd: wt, ...childRun }));
    const done = (nid, stage, deps) => graphNode(nid, stage, deps, { state: 'done', result: { stage_ok: true } });
    writeFileSync(store.taskPath(id), JSON.stringify({
      run_id: id, kind: 'task', store_path: store.taskPath(id), cwd, request: 'r', created_at: Date.now(), flow: 'develop', flow_chosen: 'develop', size: 'L', max_retries: 2, driver_restarts: 2,
      team: { opts: {} },
      spec: { acceptance: ['a'], packages: [{ id: 'P1', title: 'P1', flow: 'develop', brief: 'b', acceptance: ['a'], touches: ['a.txt'], deps: [] }] },
      nodes: [done('size', 'size', []), done('shape', 'shape', ['size']), done('critique', 'critique', ['shape']),
        graphNode('dispatch:P1:1', 'dispatch', ['critique'], { subgoal_id: 'P1', state: 'running', child: { cwd: wt, run_id: 'c1' } })],
    }));
    return fn(id);
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(root, { recursive: true, force: true });
  }
}
const failedNode = (extra = {}) => graphNode('implement:U1:1', 'implement', [], { state: 'failed', subgoal_id: 'U1', result: { stage_ok: false, reason: 'x' }, ...extra });

test('routingFacts: a run with no exclusion and no routing.cause adds no keys', () => {
  assert.deepEqual(mod.routingFacts(null), {});
  assert.deepEqual(mod.routingFacts({ unavailable_vendors: {}, nodes: [{ node_id: 'n', routing: { outcome: 'self', attempts: [] } }] }), {});
});

test('routingFacts reads the C2 run-wide entry and each node\'s routing.cause', () => {
  const f = mod.routingFacts({ unavailable_vendors: { codex: C2 }, nodes: [{ node_id: 'implement:U1:1', routing: ROUTING }] });
  assert.equal(f.unavailable_vendors.codex, C2);
  assert.deepEqual(f.blocked_nodes, [{ node_id: 'implement:U1:1', cause: BWRAP }]);
});

test('tm_next child entry shows unavailable_vendors with the bwrap line; a blocked child\'s next names the cause (F2-AC-10, F2-AC-14)', () => {
  withChild({ unavailable_vendors: { codex: C2 }, nodes: [failedNode({ routing: ROUTING })] }, (id) => {
    const c = mod.toolNext({ task_id: id }).children[0];
    assert.equal(c.child_state, 'blocked');
    assert.equal(c.unavailable_vendors.codex, C2);
    assert.match(JSON.stringify(c), /bwrap: loopback: Failed RTM_NEWADDR/);
    assert.match(c.next, /bwrap: loopback: Failed RTM_NEWADDR/);
    assert.notEqual(c.next, FOLD);
  });
});

test('tm_next child entry with only a per-node record shows that node id and its cause (F2-AC-11)', () => {
  withChild({ nodes: [failedNode({ routing: ROUTING })] }, (id) => {
    const c = mod.toolNext({ task_id: id }).children[0];
    assert.equal('unavailable_vendors' in c, false);
    assert.deepEqual(c.blocked_nodes, [{ node_id: 'implement:U1:1', cause: BWRAP }]);
    assert.match(c.next, /bwrap: loopback: Failed RTM_NEWADDR/);
  });
});

test('tm_next child entry of a run with no routing facts has no new keys and keeps the fold text (AC-2)', () => {
  withChild({ nodes: [failedNode()] }, (id) => {
    const c = mod.toolNext({ task_id: id }).children[0];
    assert.equal('unavailable_vendors' in c, false);
    assert.equal('blocked_nodes' in c, false);
    assert.equal(c.next, FOLD);
  });
});
