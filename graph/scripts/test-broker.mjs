#!/usr/bin/env node
// Regression suite for the graph-engineering MCP server.
//
// Every case here is a bug that actually shipped and was caught by running a real
// graph, not by reading the code. They run against the live MCP surface over stdio
// with vendor:"self", so no vendor CLI is needed and the whole file finishes in
// seconds.
//
//   node --test graph/scripts/test-broker.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync, rmSync, utimesSync, chmodSync, readdirSync, statSync, cpSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STALL_AFTER_MS, OPEN_UNDER_MS, runRow } from '../mcp/runs-readout.mjs';

const BROKER = join(dirname(fileURLToPath(import.meta.url)), '..', 'mcp', 'broker.mjs');
// A double: graph's own standalone adapter, spawned directly by the --detect test below. It is not
// the path the broker's codex vendor uses; the broker resolves that with codexAdapterPath
// (harness/engine when present), and the "resolves to harness/engine" tests assert the resolver.
const CODEX_ADAPTER = join(dirname(fileURLToPath(import.meta.url)), '..', 'adapters', 'codex-exec-adapter.mjs');
const CLAUDE_ADAPTER = join(dirname(fileURLToPath(import.meta.url)), '..', 'adapters', 'claude-exec-adapter.mjs');

// ---------- a minimal MCP client ----------

class Client {
  constructor(env = {}, broker = BROKER) {
    this.proc = spawn('node', [broker], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...env } });
    this.buf = '';
    this.id = 0;
    this.queue = [];
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => {
      this.buf += chunk;
      let nl;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl);
        this.buf = this.buf.slice(nl + 1);
        if (line.trim()) this.queue.shift()(JSON.parse(line));
      }
    });
  }
  send(method, params) {
    return new Promise((resolve) => {
      this.queue.push(resolve);
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++this.id, method, params }) + '\n');
    });
  }
  async init() {
    await this.send('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });
    return this;
  }
  async call(name, args) {
    const r = await this.send('tools/call', { name, arguments: args });
    const res = r.result || {};
    if (res.isError) return { error: res.content[0].text };
    return res.structuredContent;
  }
  close() {
    this.proc.stdin.end();
    this.proc.kill();
  }
}

// ---------- fixtures ----------

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'broker-test-'));
  const git = (...a) => spawnSync('git', a, { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  writeFileSync(join(dir, 'a.txt'), 'x\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
  return dir;
}

// A truthful claim needs a change git can actually see.
function dirty(dir, file = 'a.txt') {
  appendFileSync(join(dir, file), 'changed\n');
  return file;
}

const SPEC = {
  goal: 'G',
  acceptance: ['A'],
  subgoals: [
    { id: 'U1', title: 'first', acceptance: ['a'], test: ['t'], deps: [] },
    { id: 'U2', title: 'second', acceptance: ['b'], test: ['t'], deps: ['U1'] },
  ],
};

async function openRun(c, cwd, extra = {}) {
  const r = await c.call('graph_open', { request: 'r', cwd, vendor: 'self', ...extra });
  return r.run_id;
}

const ok = (payload) => ({ stage_ok: true, evidence: 'e', ...payload });

async function throughCritique(c, cwd, runId) {
  await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
  await c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal', payload: ok({ spec: SPEC, handoff: 's' }) });
  await c.call('graph_submit', { run_id: runId, cwd, node_id: 'critique', payload: ok({ sound: true }) });
}

async function withRun(fn, extra) {
  const cwd = repo();
  const c = await new Client().init();
  try {
    const runId = await openRun(c, cwd, extra);
    await fn({ c, cwd, runId });
  } finally {
    c.close();
    rmSync(cwd, { recursive: true, force: true });
  }
}

// ---------- protocol ----------

test('serves the MCP handshake and the graph tool surface', async () => {
  const c = await new Client().init();
  try {
    const r = await c.send('tools/list', {});
    const names = r.result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      'graph_next', 'graph_open', 'graph_retry', 'graph_run', 'graph_status', 'graph_submit',
    ]);
  } finally {
    c.close();
  }
});

test('graph_open seeds plan -> setgoal -> critique and offers plan first', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    const st = await c.call('graph_status', { run_id: runId, cwd });
    assert.deepEqual(st.nodes.map((n) => n.node_id), ['plan', 'setgoal', 'critique']);
    const nx = await c.call('graph_next', { run_id: runId, cwd });
    assert.deepEqual(nx.ready.map((n) => n.node_id), ['plan']);
  });
});

// ---------- the orchestrator must not receive payloads ----------

test('a verdict carries no spec, handoff, or evidence', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
    const v = await c.call('graph_submit', {
      run_id: runId, cwd, node_id: 'setgoal',
      payload: ok({ spec: SPEC, handoff: 'long handoff text', evidence: 'long evidence text' }),
    });
    for (const leaked of ['spec', 'handoff', 'evidence', 'result', 'changed_files', 'gaps']) {
      assert.equal(leaked in v, false, `verdict leaked ${leaked}`);
    }
  });
});

test('setgoal expands the graph server-side from a spec the caller never gets back', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal', payload: ok({ spec: SPEC }) });
    const st = await c.call('graph_status', { run_id: runId, cwd });
    const ids = st.nodes.map((n) => n.node_id);
    for (const id of ['implement:U1:1', 'test:U1:1', 'gate:U1:1', 'gate:goal:1', 'report']) {
      assert.ok(ids.includes(id), `missing ${id}`);
    }
    // U2 declared deps:["U1"], which must become a dependency on U1's gate.
    const u2 = st.nodes.find((n) => n.node_id === 'implement:U2:1');
    assert.ok(u2.deps.includes('gate:U1:1'));
  });
});

// ---------- ordering is enforced, not advisory ----------

test('graph_submit refuses a node whose deps are unmet', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    const r = await c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal', payload: ok({}) });
    assert.match(r.error, /blocked on plan/);
  });
});

test('graph_submit refuses an unknown node and a finished one', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    const unknown = await c.call('graph_submit', { run_id: runId, cwd, node_id: 'implement:U1:1', payload: ok({}) });
    assert.match(unknown.error, /unknown node/);
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
    const again = await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({}) });
    assert.match(again.error, /is done, not pending/);
  });
});

// ---------- adjudication ----------

test('a claimed file the worktree does not show fails the node', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritique(c, cwd, runId);
    const v = await c.call('graph_submit', {
      run_id: runId, cwd, node_id: 'implement:U1:1',
      payload: ok({ changed_files: ['ghost.js'], handoff: 'h' }),
    });
    assert.equal(v.submitted_stage_ok, true, 'the node claimed success');
    assert.equal(v.stage_ok, false, 'the broker must lower it');
    assert.deepEqual(v.contradicted_files, ['ghost.js']);
    assert.equal(v.state, 'failed');
  });
});

test('a truthful claim under isolated verifies positively', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritique(c, cwd, runId);
    const f = dirty(cwd);
    const v = await c.call('graph_submit', {
      run_id: runId, cwd, node_id: 'implement:U1:1',
      payload: ok({ changed_files: [f], handoff: 'h' }),
    });
    assert.equal(v.stage_ok, true);
    assert.equal(v.changed_files_verified, true);
    assert.equal(v.change_attribution, 'isolated');
  }, { isolated: true });
});

test('a shared worktree reports null attribution rather than a pass', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritique(c, cwd, runId);
    const f = dirty(cwd);
    const v = await c.call('graph_submit', {
      run_id: runId, cwd, node_id: 'implement:U1:1',
      payload: ok({ changed_files: [f], handoff: 'h' }),
    });
    assert.equal(v.stage_ok, true);
    assert.equal(v.changed_files_verified, null, 'could not attribute is not verified');
    assert.equal(v.change_attribution, 'shared-worktree');
  });
});

// ---------- verdicts must gate progression ----------
// stage_ok on a judging node means "the judging worked". Reading only stage_ok once let
// a rejected subgoal flow downstream as if it had passed.

test('test verified=false fails the node and blocks the graph', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritique(c, cwd, runId);
    const f = dirty(cwd);
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'implement:U1:1', payload: ok({ changed_files: [f] }) });
    const v = await c.call('graph_submit', {
      run_id: runId, cwd, node_id: 'test:U1:1', payload: ok({ verified: false }),
    });
    assert.equal(v.stage_ok, true, 'the checks did run');
    assert.equal(v.state, 'failed', 'but the subgoal did not pass');
    const nx = await c.call('graph_next', { run_id: runId, cwd });
    assert.equal(nx.state, 'blocked');
    assert.deepEqual(nx.ready, []);
  }, { isolated: true });
});

test('gate accept=false fails the node and holds back dependents', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritique(c, cwd, runId);
    const f = dirty(cwd);
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'implement:U1:1', payload: ok({ changed_files: [f] }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'test:U1:1', payload: ok({ verified: true }) });
    const v = await c.call('graph_submit', {
      run_id: runId, cwd, node_id: 'gate:U1:1', payload: ok({ accept: false, match_pct: 85, gaps: ['no runtime check'] }),
    });
    assert.equal(v.state, 'failed');
    const nx = await c.call('graph_next', { run_id: runId, cwd });
    const ready = nx.ready.map((n) => n.node_id);
    assert.equal(ready.includes('implement:U2:1'), false, 'U2 must not start on a rejected U1');
  }, { isolated: true });
});

test('critique sound=false fails the node', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal', payload: ok({ spec: SPEC }) });
    const v = await c.call('graph_submit', {
      run_id: runId, cwd, node_id: 'critique', payload: ok({ sound: false, problems: ['vague acceptance'] }),
    });
    assert.equal(v.state, 'failed');
  });
});

// ---------- retry ----------

test('a retry retires the dead attempt, rewires dependents, and yields a ready node', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritique(c, cwd, runId);
    await c.call('graph_submit', {
      run_id: runId, cwd, node_id: 'implement:U1:1', payload: ok({ changed_files: ['ghost.js'] }),
    });
    let nx = await c.call('graph_next', { run_id: runId, cwd });
    assert.equal(nx.state, 'blocked', 'a failed implement blocks the graph');

    const r = await c.call('graph_retry', { run_id: runId, cwd, subgoal_id: 'U1' });
    assert.equal(r.retried, true);
    assert.equal(r.attempt, 2);
    assert.deepEqual(r.ready.map((n) => n.node_id), ['implement:U1:2'],
      'the new attempt must be runnable, not waiting on a gate that will never come');

    const st = await c.call('graph_status', { run_id: runId, cwd });
    const stale = st.nodes.filter((n) => ['test:U1:1', 'gate:U1:1'].includes(n.node_id));
    assert.ok(stale.every((n) => n.state === 'skipped'), 'the dead attempt must be retired');
    const goal = st.nodes.find((n) => n.node_id === 'gate:goal:1');
    assert.ok(goal.deps.includes('gate:U1:2'), 'the goal gate must follow the live attempt');
    assert.equal(goal.deps.includes('gate:U1:1'), false);
  }, { isolated: true });
});

test('the retry budget is finite', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritique(c, cwd, runId);
    for (let attempt = 1; attempt <= 2; attempt++) {
      await c.call('graph_submit', {
        run_id: runId, cwd, node_id: `implement:U1:${attempt}`, payload: ok({ changed_files: ['ghost.js'] }),
      });
      const r = await c.call('graph_retry', { run_id: runId, cwd, subgoal_id: 'U1' });
      assert.equal(r.retried, attempt === 1, `attempt ${attempt}`);
      if (!r.retried) assert.match(r.reason, /budget/);
    }
  }, { max_retries: 1 });
});

// ---------- settled failure: order-only edges and the unreachable set ----------
// A subgoal that ran out of retries left the run `blocked` forever: gate:goal could never
// be satisfied, the report hung behind it, and the subgoals that HAD passed were never
// reported. Failure is settled at the moment the budget is gone, everything that needed the
// dead node becomes `unreachable`, and the report - order-only on the goal gate - runs.

const INDEPENDENT = {
  goal: 'G',
  acceptance: ['A'],
  subgoals: [
    { id: 'U1', title: 'first', acceptance: ['a'], test: ['t'], deps: [] },
    { id: 'U2', title: 'second', acceptance: ['b'], test: ['t'], deps: [] },
  ],
};

async function throughCritiqueWith(c, cwd, runId, spec) {
  await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
  await c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal', payload: ok({ spec, handoff: 's' }) });
  await c.call('graph_submit', { run_id: runId, cwd, node_id: 'critique', payload: ok({ sound: true }) });
}

async function passSubgoal(c, cwd, runId, sg, attempt = 1) {
  const f = dirty(cwd);
  await c.call('graph_submit', { run_id: runId, cwd, node_id: `implement:${sg}:${attempt}`, payload: ok({ changed_files: [f], handoff: `built ${sg}` }) });
  await c.call('graph_submit', { run_id: runId, cwd, node_id: `test:${sg}:${attempt}`, payload: ok({ verified: true }) });
  await c.call('graph_submit', { run_id: runId, cwd, node_id: `gate:${sg}:${attempt}`, payload: ok({ accept: true, match_pct: 95 }) });
}

test('exhausting a subgoal settles it: its downstream is unreachable and the report is released', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritiqueWith(c, cwd, runId, INDEPENDENT);
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'implement:U1:1', payload: ok({ changed_files: ['ghost.js'], handoff: 'claimed' }) });
    await passSubgoal(c, cwd, runId, 'U2');
    let nx = await c.call('graph_next', { run_id: runId, cwd });
    assert.equal(nx.state, 'blocked', 'with U1 failed and U2 done, nothing is runnable yet');

    const r = await c.call('graph_retry', { run_id: runId, cwd, subgoal_id: 'U1' });
    assert.equal(r.retried, false);
    assert.match(r.reason, /budget/);
    assert.deepEqual(r.unreachable.sort(), ['gate:U1:1', 'gate:goal:1', 'test:U1:1'],
      'everything that needed the dead implement through a data edge is written off - transitively');
    assert.equal(r.state, 'running', 'the run is not blocked: the report can run');
    assert.deepEqual(r.ready.map((n) => n.node_id), ['report']);

    const st = await c.call('graph_status', { run_id: runId, cwd });
    assert.equal(st.counts.unreachable, 3);
    const goal = st.nodes.find((n) => n.node_id === 'gate:goal:1');
    assert.equal(goal.state, 'unreachable');
    assert.match(goal.reason, /gate:U1:1 is unreachable/);

    nx = await c.call('graph_next', { run_id: runId, cwd });
    const brief = readFileSync(nx.ready.find((n) => n.stage === 'report').briefing_path, 'utf8');
    assert.match(brief, /built U2/, 'the partial success must reach the report');
    assert.match(brief, /ghost\.js/, 'and so must the failure that stopped U1');
    assert.match(brief, /gate:goal:1 \(gate\) — unreachable/);

    const v = await c.call('graph_submit', { run_id: runId, cwd, node_id: 'report', payload: ok({ handoff: 'U2 shipped; U1 did not' }) });
    assert.equal(v.state, 'done');
    assert.equal((await c.call('graph_status', { run_id: runId, cwd })).state, 'complete');
  }, { max_retries: 0 });
});

test('a failure with retries left does not release the report', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritiqueWith(c, cwd, runId, INDEPENDENT);
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'implement:U1:1', payload: ok({ changed_files: ['ghost.js'] }) });
    await passSubgoal(c, cwd, runId, 'U2');
    const nx = await c.call('graph_next', { run_id: runId, cwd });
    assert.equal(nx.ready.some((n) => n.stage === 'report'), false, 'a plain failed gate is a retry waiting to happen, not a settled outcome');
    const r = await c.call('graph_submit', { run_id: runId, cwd, node_id: 'report', payload: ok({ handoff: 'too early' }) });
    assert.match(r.error, /blocked on gate:goal:1/);
  });
});

test('a spec-level `after` edge orders a subgoal without requiring the other to pass', async () => {
  const spec = {
    ...INDEPENDENT,
    subgoals: [
      { id: 'U1', title: 'first', acceptance: ['a'], test: ['t'], deps: [] },
      { id: 'U2', title: 'second', acceptance: ['b'], test: ['t'], deps: [], after: ['U1'] },
    ],
  };
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritiqueWith(c, cwd, runId, spec);
    let nx = await c.call('graph_next', { run_id: runId, cwd });
    assert.deepEqual(nx.ready.map((n) => n.node_id), ['implement:U1:1'], 'U2 waits for U1 to finish');
    const st = await c.call('graph_status', { run_id: runId, cwd });
    const u2 = st.nodes.find((n) => n.node_id === 'implement:U2:1');
    assert.deepEqual(u2.after, ['gate:U1:1']);
    assert.equal(u2.deps.includes('gate:U1:1'), false, 'order-only, not a data dependency');

    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'implement:U1:1', payload: ok({ changed_files: ['ghost.js'] }) });
    nx = await c.call('graph_next', { run_id: runId, cwd });
    assert.equal(nx.state, 'blocked', 'U1 merely failed: its gate is not settled, so U2 still waits');

    const r = await c.call('graph_retry', { run_id: runId, cwd, subgoal_id: 'U1' });
    assert.equal(r.retried, false);
    assert.ok(r.ready.map((n) => n.node_id).includes('implement:U2:1'), 'once U1 is settled as failed, U2 may run');
  }, { max_retries: 0 });
});

test('an `after` naming a missing subgoal, or closing a cycle, is caught like a dep', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    const v = await setgoalWith(c, cwd, runId, {
      spec: { goal: 'G', acceptance: ['A'], subgoals: [{ id: 'U1', title: 't', acceptance: ['a'], after: ['nope'] }] },
    });
    assert.equal(v.state, 'failed');
    assert.match(v.reason, /ordered after nope/);
  });
  await withRun(async ({ c, cwd, runId }) => {
    const v = await setgoalWith(c, cwd, runId, {
      spec: { goal: 'G', acceptance: ['A'], subgoals: [
        { id: 'U1', title: 't', acceptance: ['a'], after: ['U2'] },
        { id: 'U2', title: 't', acceptance: ['a'], deps: ['U1'] },
      ] },
    });
    assert.equal(v.state, 'failed');
    assert.match(v.reason, /cycle/);
  });
});

test('exhausting the spec retry settles the rebuilt graph and releases its report', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal', payload: ok({ spec: SPEC }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'critique', payload: ok({ sound: false, problems: ['vague'] }) });
    assert.equal((await c.call('graph_retry', { run_id: runId, cwd })).retried, true);
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal:2', payload: ok({ spec: SPEC }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'critique:2', payload: ok({ sound: false, blocking: ['still vague'], problems: ['nit'] }) });

    const r = await c.call('graph_retry', { run_id: runId, cwd });
    assert.equal(r.retried, false);
    assert.ok(r.unreachable.includes('implement:U1:2') && r.unreachable.includes('gate:goal:2'),
      'the graph the rejected spec produced can never run');
    assert.deepEqual(r.ready.map((n) => n.node_id), ['report:2']);
    const brief = readFileSync(r.ready[0].briefing_path, 'utf8');
    assert.match(brief, /critique:2 \(critique\) — failed .*sound=false/);
    assert.match(brief, /still vague/, 'the report must see why the spec died');
    // the round cap is raised so the retry budget is what binds here
  }, { max_retries: 1, max_critique_rounds: 5 });
});

// ---------- routing ----------

test('a named vendor fails instead of silently degrading to self', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    const nx = await c.call('graph_next', { run_id: runId, cwd });
    assert.equal(nx.ready[0].vendor, 'vendor-failure');
    assert.match(JSON.stringify(nx.ready[0].attempts), /unknown vendor/);
  }, { vendor: 'nosuchvendor' });
});

test('auto degrades to self when no vendor is ready', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    const nx = await c.call('graph_next', { run_id: runId, cwd });
    assert.equal(nx.ready[0].vendor, 'self');
    assert.ok(nx.ready[0].briefing_path, 'a self node needs a briefing on disk, not in the reply');
  }, { vendor: 'auto', candidates: ['nosuchvendor'] });
});

// createRun owns the vendor/allocation defaults. If the tool boundary re-declared them,
// a caller who passes neither would still get the right answer, but only because both
// sites happened to agree - changing createRun's default alone would not show up here.
test('a graph_open with no vendor or allocation pins createRun\'s own defaults', async () => {
  const cwd = repo();
  const c = await new Client().init();
  try {
    const open = await c.call('graph_open', { request: 'r', cwd });
    const full = await c.call('graph_status', { run_id: open.run_id, cwd, full: true });
    assert.equal(full.vendor, 'auto');
    assert.equal(full.allocation, 'ordered');
  } finally {
    c.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('graph_run refuses a self-routed node', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    const r = await c.call('graph_run', { run_id: runId, cwd, node_id: 'plan' });
    assert.match(r.error, /routed to self/);
  });
});

// ---------- a full pass ----------

test('a clean run reaches report', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritique(c, cwd, runId);
    for (const sg of ['U1', 'U2']) {
      const f = dirty(cwd);
      await c.call('graph_submit', { run_id: runId, cwd, node_id: `implement:${sg}:1`, payload: ok({ changed_files: [f], handoff: 'h' }) });
      await c.call('graph_submit', { run_id: runId, cwd, node_id: `test:${sg}:1`, payload: ok({ verified: true }) });
      await c.call('graph_submit', { run_id: runId, cwd, node_id: `gate:${sg}:1`, payload: ok({ accept: true, match_pct: 95 }) });
    }
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'gate:goal:1', payload: ok({ accept: true, match_pct: 95 }) });
    const v = await c.call('graph_submit', { run_id: runId, cwd, node_id: 'report', payload: ok({ handoff: 'done' }) });
    assert.equal(v.state, 'done');
    const st = await c.call('graph_status', { run_id: runId, cwd });
    assert.equal(st.state, 'complete');
    assert.equal(st.counts.failed, 0);
  }, { isolated: true });
});

// ---------- a rejected spec ----------
// critique rejecting the spec used to dead-end the run: graph_retry only knew subgoals,
// so a graph everyone agreed was wrong had nowhere to go.

test('a spec-level node is briefed with the subgoals, not just the goal', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal', payload: ok({ spec: SPEC }) });
    const nx = await c.call('graph_next', { run_id: runId, cwd });
    const briefing = readFileSync(nx.ready.find((n) => n.node_id === 'critique').briefing_path, 'utf8');
    assert.match(briefing, /Subgoals in the spec/);
    assert.match(briefing, /U1 — first/);
    assert.match(briefing, /U2 — second/);
    assert.match(briefing, /Depends on: U1/);
  });
});

test('a rejected spec can be retried, discarding the graph it produced', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal', payload: ok({ spec: SPEC }) });
    await c.call('graph_submit', {
      run_id: runId, cwd, node_id: 'critique', payload: ok({ sound: false, problems: ['acceptance is unfalsifiable'] }),
    });
    let nx = await c.call('graph_next', { run_id: runId, cwd });
    assert.equal(nx.state, 'blocked');

    const r = await c.call('graph_retry', { run_id: runId, cwd });
    assert.equal(r.retried, true);
    assert.equal(r.target, 'spec');
    assert.deepEqual(r.ready.map((n) => n.node_id), ['setgoal:2']);

    const st = await c.call('graph_status', { run_id: runId, cwd });
    assert.equal(st.has_spec, false, 'the rejected spec must be dropped');
    const stale = st.nodes.filter((n) => n.node_id.startsWith('implement:') || n.node_id === 'gate:goal:1');
    assert.ok(stale.every((n) => n.state === 'skipped'), 'the old subgoal graph must be retired');
  });
});

test('the retried spec rebuilds the graph off the live critique', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal', payload: ok({ spec: SPEC }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'critique', payload: ok({ sound: false, problems: ['x'] }) });
    await c.call('graph_retry', { run_id: runId, cwd });

    const NEW = { goal: 'G2', acceptance: ['A2'], subgoals: [{ id: 'V1', title: 'only', acceptance: ['a'], test: ['t'], deps: [] }] };
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal:2', payload: ok({ spec: NEW }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'critique:2', payload: ok({ sound: true }) });

    const st = await c.call('graph_status', { run_id: runId, cwd });
    assert.deepEqual(st.subgoals, ['V1']);
    const impl = st.nodes.find((n) => n.node_id === 'implement:V1:1');
    assert.ok(impl.deps.includes('critique:2'), 'must hang off the live critique, not the retired one');
    const nx = await c.call('graph_next', { run_id: runId, cwd });
    assert.deepEqual(nx.ready.map((n) => n.node_id), ['implement:V1:1']);
  });
});

test('the spec retry budget is finite', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal', payload: ok({ spec: SPEC }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'critique', payload: ok({ sound: false }) });
    const first = await c.call('graph_retry', { run_id: runId, cwd });
    assert.equal(first.retried, true);
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal:2', payload: ok({ spec: SPEC }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'critique:2', payload: ok({ sound: false }) });
    const second = await c.call('graph_retry', { run_id: runId, cwd });
    assert.equal(second.retried, false);
    assert.match(second.reason, /budget/);
    // the round cap is raised so the retry budget is what binds here
  }, { max_retries: 1, max_critique_rounds: 5 });
});

// ---------- a spec retry that reuses subgoal ids ----------
// This shipped: retrySpec retired the subgoal nodes, then expandSubgoals saw the ids
// already existed and created nothing. Nothing was pending, so the run declared itself
// COMPLETE having never run an implement node. The earlier retry test missed it only
// because its replacement spec happened to use different ids.

test('a retried spec with the SAME subgoal ids rebuilds real nodes', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal', payload: ok({ spec: SPEC }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'critique', payload: ok({ sound: false, blocking: ['x'] }) });
    await c.call('graph_retry', { run_id: runId, cwd });

    // the same ids, deliberately
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal:2', payload: ok({ spec: SPEC }) });
    const v = await c.call('graph_submit', { run_id: runId, cwd, node_id: 'critique:2', payload: ok({ sound: true }) });
    assert.equal(v.state, 'done');

    const nx = await c.call('graph_next', { run_id: runId, cwd });
    assert.equal(nx.state, 'running', 'a rebuilt graph is not a finished one');
    assert.deepEqual(nx.ready.map((n) => n.node_id), ['implement:U1:2'],
      'the second expansion must create fresh nodes, not collide with the retired ones');

    const st = await c.call('graph_status', { run_id: runId, cwd });
    const live = st.nodes.filter((n) => n.node_id.startsWith('implement:U1:'));
    assert.equal(live.length, 2, 'the retired node stays as evidence alongside the new one');
  });
});

test('a run is complete only when a report node is done', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal', payload: ok({ spec: SPEC }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'critique', payload: ok({ sound: false }) });
    await c.call('graph_retry', { run_id: runId, cwd });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal:2', payload: ok({ spec: SPEC }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'critique:2', payload: ok({ sound: true }) });
    const st = await c.call('graph_status', { run_id: runId, cwd });
    assert.notEqual(st.state, 'complete', 'no implement node has run; this is not complete');
  });
});

// ---------- the report must be able to see the run ----------

test('report and the goal gate are briefed with every finished node', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritique(c, cwd, runId);
    for (const sg of ['U1', 'U2']) {
      const f = dirty(cwd);
      await c.call('graph_submit', {
        run_id: runId, cwd, node_id: `implement:${sg}:1`,
        payload: ok({ changed_files: [f], handoff: `built ${sg}`, checks: [`ran ${sg}`] }),
      });
      await c.call('graph_submit', { run_id: runId, cwd, node_id: `test:${sg}:1`, payload: ok({ verified: true, checks: [`checked ${sg}`] }) });
      await c.call('graph_submit', { run_id: runId, cwd, node_id: `gate:${sg}:1`, payload: ok({ accept: true, match_pct: 95 }) });
    }
    let nx = await c.call('graph_next', { run_id: runId, cwd });
    const goalGate = nx.ready.find((n) => n.node_id.startsWith('gate:goal'));
    const gateBrief = readFileSync(goalGate.briefing_path, 'utf8');
    assert.match(gateBrief, /Every node in this run/);
    assert.match(gateBrief, /built U1/, 'the goal gate must see the actual work, not just subgoal gates');

    await c.call('graph_submit', { run_id: runId, cwd, node_id: goalGate.node_id, payload: ok({ accept: true, match_pct: 93 }) });
    nx = await c.call('graph_next', { run_id: runId, cwd });
    const brief = readFileSync(nx.ready.find((n) => n.stage === 'report').briefing_path, 'utf8');
    for (const fact of ['built U1', 'built U2', 'checked U1', 'implement:U1:1']) {
      assert.ok(brief.includes(fact), `report briefing is missing ${fact}`);
    }
  }, { isolated: true });
});

test('the report briefing carries failures, not just successes', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritique(c, cwd, runId);
    await c.call('graph_submit', {
      run_id: runId, cwd, node_id: 'implement:U1:1', payload: ok({ changed_files: ['ghost.js'], handoff: 'claimed' }),
    });
    await c.call('graph_retry', { run_id: runId, cwd, subgoal_id: 'U1' });
    for (const sg of [['U1', 2], ['U2', 1]]) {
      const f = dirty(cwd);
      await c.call('graph_submit', { run_id: runId, cwd, node_id: `implement:${sg[0]}:${sg[1]}`, payload: ok({ changed_files: [f], handoff: `built ${sg[0]}` }) });
      await c.call('graph_submit', { run_id: runId, cwd, node_id: `test:${sg[0]}:${sg[1]}`, payload: ok({ verified: true }) });
      await c.call('graph_submit', { run_id: runId, cwd, node_id: `gate:${sg[0]}:${sg[1]}`, payload: ok({ accept: true, match_pct: 90 }) });
    }
    const nx = await c.call('graph_next', { run_id: runId, cwd });
    const goalGate = nx.ready.find((n) => n.node_id.startsWith('gate:goal'));
    const brief = readFileSync(goalGate.briefing_path, 'utf8');
    assert.match(brief, /implement:U1:1 \(implement\) — failed/);
    assert.match(brief, /ghost\.js/, '"what was not done and why" needs the failed claim');
  }, { isolated: true });
});

// ---------- an unusable spec ----------
// A malformed spec never failed at setgoal; it failed much later as a deadlock, or - worse
// - as a run that finished having built nothing. Each case below was reachable.

async function setgoalWith(c, cwd, runId, payload) {
  await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
  return c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal', payload: ok(payload) });
}

test('setgoal that returns no spec fails instead of quietly leaving a three-node graph', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    const v = await setgoalWith(c, cwd, runId, { handoff: 'forgot the spec' });
    assert.equal(v.state, 'failed');
    assert.match(v.reason, /unusable spec/);
    const st = await c.call('graph_status', { run_id: runId, cwd });
    assert.equal(st.has_spec, false);
    assert.notEqual(st.state, 'complete');
  });
});

test('a spec with no subgoals fails rather than making the goal gate immediately ready', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    const v = await setgoalWith(c, cwd, runId, { spec: { goal: 'G', acceptance: ['A'], subgoals: [] } });
    assert.equal(v.state, 'failed');
    assert.match(v.reason, /no subgoals/);
    const nx = await c.call('graph_next', { run_id: runId, cwd });
    assert.equal(nx.ready.some((n) => n.node_id.startsWith('gate:goal')), false);
  });
});

test('a dep on a subgoal that does not exist is caught, not left to deadlock', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    const v = await setgoalWith(c, cwd, runId, {
      spec: { goal: 'G', acceptance: ['A'], subgoals: [{ id: 'U1', title: 't', acceptance: ['a'], deps: ['GHOST'] }] },
    });
    assert.equal(v.state, 'failed');
    assert.match(v.reason, /GHOST, which is not in the spec/);
  });
});

test('a dependency cycle is caught', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    const v = await setgoalWith(c, cwd, runId, {
      spec: {
        goal: 'G', acceptance: ['A'],
        subgoals: [
          { id: 'U1', title: 't', acceptance: ['a'], deps: ['U2'] },
          { id: 'U2', title: 't', acceptance: ['a'], deps: ['U1'] },
        ],
      },
    });
    assert.equal(v.state, 'failed');
    assert.match(v.reason, /cycle/);
  });
});

test('duplicate subgoal ids and missing acceptance are caught', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    const v = await setgoalWith(c, cwd, runId, {
      spec: {
        goal: 'G', acceptance: ['A'],
        subgoals: [
          { id: 'U1', title: 't', acceptance: ['a'] },
          { id: 'U1', title: 't2' },
        ],
      },
    });
    assert.equal(v.state, 'failed');
    assert.match(v.reason, /duplicate subgoal id U1/);
    assert.match(v.reason, /no acceptance criteria/);
  });
});

test('an unusable spec is retryable and its defects reach the next attempt', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await setgoalWith(c, cwd, runId, { spec: { goal: 'G', acceptance: ['A'], subgoals: [] } });
    const r = await c.call('graph_retry', { run_id: runId, cwd });
    assert.equal(r.retried, true);
    assert.equal(r.target, 'spec');
    const nx = await c.call('graph_next', { run_id: runId, cwd });
    const brief = readFileSync(nx.ready.find((n) => n.node_id === 'setgoal:2').briefing_path, 'utf8');
    assert.match(brief, /Previous attempt was rejected/);
    assert.match(brief, /no subgoals/, 'the next attempt must be told what was wrong');
  });
});

// ---------- vendor output the broker has to survive ----------
// A stand-in vendor, so the graph_run path can be exercised without a real CLI.

const FAKE_ADAPTER = `#!/usr/bin/env node
import { writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { dirname } from 'node:path';
const args = process.argv.slice(2);
const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const out = get('--output');
mkdirSync(dirname(out), { recursive: true });
if (process.env.FAKE_ARGS_LOG) appendFileSync(process.env.FAKE_ARGS_LOG, JSON.stringify(args) + '\\n');
if (args.includes('--detect')) {
  writeFileSync(out, JSON.stringify({ ok: true, codex: { ready: true, reachable: true, write_probe: { ok: true } } }));
  process.exit(0);
}
writeFileSync(out, JSON.stringify({ ok: true, last_message: process.env.FAKE_REPLY ?? '' }));
process.exit(0);
`;

function repoWithFakeVendor() {
  const dir = repo();
  const adapter = join(dir, 'fake-adapter.mjs');
  writeFileSync(adapter, FAKE_ADAPTER);
  mkdirSync(join(dir, '.claude'), { recursive: true });
  writeFileSync(join(dir, '.claude', 'broker-vendors.json'), JSON.stringify({
    fake: { command: 'node', args: [adapter], sandboxes: ['read-only', 'workspace-write'], default_sandbox: 'workspace-write' },
  }));
  return dir;
}

async function runPlanWith(reply) {
  const cwd = repoWithFakeVendor();
  process.env.FAKE_REPLY = reply;
  const c = await new Client().init();
  try {
    const { run_id } = await c.call('graph_open', { request: 'r', cwd, vendor: 'fake' });
    return { v: await c.call('graph_run', { run_id, cwd, node_id: 'plan' }), cwd, c };
  } finally {
    c.close();
    delete process.env.FAKE_REPLY;
    rmSync(cwd, { recursive: true, force: true });
  }
}

test('a vendor that returns nothing fails the node', async () => {
  const { v } = await runPlanWith('');
  assert.equal(v.state, 'failed');
  assert.match(v.reason, /no usable JSON/);
});

test('a vendor that returns prose instead of JSON fails the node', async () => {
  const { v } = await runPlanWith('I could not do it.');
  assert.equal(v.state, 'failed');
  assert.match(v.reason, /no usable JSON/);
  assert.match(v.reason, /could not do it/, 'the reason must quote what the vendor actually said');
});

test('a vendor that wraps its JSON in prose and fences still parses', async () => {
  const { v } = await runPlanWith('Sure thing:\n```json\n{"stage_ok":true,"plan":"x","handoff":"h","evidence":"e"}\n```\nAll done.');
  assert.equal(v.state, 'done');
  assert.equal(v.stage_ok, true);
});

test('a vendor that returns stage_ok:false fails the node', async () => {
  const { v } = await runPlanWith('{"stage_ok":false,"handoff":"blocked by sandbox","evidence":"e"}');
  assert.equal(v.state, 'failed');
});

// ---------- an abandoned node ----------
// graph_run is synchronous, so a node still marked `running` after the broker that
// started it exited is not in flight - it is stranded. Before this, such a run wedged
// permanently: graph_next offered nothing and graph_run refused the node as running.

function forceRunning(cwd, runId, nodeId, ageMs) {
  const p = join(cwd, '.harness-run', 'broker', 'runs', `${runId}.json`);
  const run = JSON.parse(readFileSync(p, 'utf8'));
  const n = run.nodes.find((x) => x.node_id === nodeId);
  n.state = 'running';
  n.started_at = Date.now() - ageMs;
  writeFileSync(p, JSON.stringify(run, null, 2));
}

test('a node stranded in running is reclaimed once it is stale', async () => {
  const cwd = repo();
  const c = await new Client().init();
  try {
    const { run_id } = await c.call('graph_open', { request: 'r', cwd, vendor: 'self' });
    forceRunning(cwd, run_id, 'plan', 60 * 60 * 1000);

    const nx = await c.call('graph_next', { run_id, cwd });
    assert.deepEqual(nx.ready.map((n) => n.node_id), [], 'a failed plan blocks the graph');
    const st = await c.call('graph_status', { run_id, cwd });
    const plan = st.nodes.find((n) => n.node_id === 'plan');
    assert.equal(plan.state, 'failed');
    assert.match(plan.reason, /abandoned/);
  } finally {
    c.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('a node that only just started is left alone', async () => {
  const cwd = repo();
  const c = await new Client().init();
  try {
    const { run_id } = await c.call('graph_open', { request: 'r', cwd, vendor: 'self' });
    forceRunning(cwd, run_id, 'plan', 1000);
    const st = await c.call('graph_status', { run_id, cwd });
    assert.equal(st.nodes.find((n) => n.node_id === 'plan').state, 'running',
      'a live node must not be reclaimed out from under the broker running it');
  } finally {
    c.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

// ---------- a verdict that never arrived ----------
// `!== false` treated a missing field as a pass, so a vendor returning an
// implement-shaped result for a test node, or a gate returning no verdict, went through.

test('a test node with no verified field fails rather than passing by default', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritique(c, cwd, runId);
    const f = dirty(cwd);
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'implement:U1:1', payload: ok({ changed_files: [f] }) });
    const v = await c.call('graph_submit', {
      run_id: runId, cwd, node_id: 'test:U1:1', payload: ok({ checks: ['ran something'] }),
    });
    assert.equal(v.state, 'failed');
    assert.equal(v.missing_verdict, 'verified');
  }, { isolated: true });
});

test('a gate with no accept field fails rather than passing by default', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritique(c, cwd, runId);
    const f = dirty(cwd);
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'implement:U1:1', payload: ok({ changed_files: [f] }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'test:U1:1', payload: ok({ verified: true }) });
    const v = await c.call('graph_submit', {
      run_id: runId, cwd, node_id: 'gate:U1:1', payload: ok({ match_pct: 90, reason: 'looks fine' }),
    });
    assert.equal(v.state, 'failed');
    assert.equal(v.missing_verdict, 'accept');
  }, { isolated: true });
});

test('a critique with no sound field fails rather than passing by default', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal', payload: ok({ spec: SPEC }) });
    const v = await c.call('graph_submit', { run_id: runId, cwd, node_id: 'critique', payload: ok({ problems: [] }) });
    assert.equal(v.state, 'failed');
    assert.equal(v.missing_verdict, 'sound');
  });
});

// ---------- isolation must stay true ----------
// `isolated` is the broker's own claim that one node had the worktree to itself; it is
// what makes changed_files_verified:true mean anything. Offering two independent
// implement nodes at once invited the orchestrator to falsify it.

const THREE = {
  goal: 'G', acceptance: ['A'],
  subgoals: [
    { id: 'U1', title: 'a', acceptance: ['a'], deps: [] },
    { id: 'U2', title: 'b', acceptance: ['b'], deps: [] },
    { id: 'U3', title: 'c', acceptance: ['c'], deps: ['U1'] },
  ],
};

async function upToSubgoals(c, cwd, runId, spec) {
  await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
  await c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal', payload: ok({ spec }) });
  await c.call('graph_submit', { run_id: runId, cwd, node_id: 'critique', payload: ok({ sound: true }) });
}

test('an isolated run offers one mutating node at a time', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await upToSubgoals(c, cwd, runId, THREE);
    const nx = await c.call('graph_next', { run_id: runId, cwd });
    assert.equal(nx.ready.length, 1, 'two implement nodes at once would falsify the isolation claim');
    assert.equal(nx.ready[0].node_id, 'implement:U1:1');
  }, { isolated: true });
});

test('a shared run may offer independent nodes together', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await upToSubgoals(c, cwd, runId, THREE);
    const nx = await c.call('graph_next', { run_id: runId, cwd });
    assert.deepEqual(nx.ready.map((n) => n.node_id), ['implement:U1:1', 'implement:U2:1'],
      'without an isolation claim there is nothing to protect');
  });
});

// ---------- the server must stay alive while a node runs ----------
// spawnSync froze the whole server for the length of a node - measured at 12 minutes on
// a real implement node. ping went unanswered, status could not be read, and nothing
// could be cancelled: a client watching for liveness would have concluded it had died.

const SLOW_ADAPTER = `#!/usr/bin/env node
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
const args = process.argv.slice(2);
const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const out = get('--output');
mkdirSync(dirname(out), { recursive: true });
if (args.includes('--detect')) {
  writeFileSync(out, JSON.stringify({ ok: true, codex: { ready: true, reachable: true } }));
  process.exit(0);
}
setTimeout(() => {
  writeFileSync(out, JSON.stringify({ ok: true, last_message: '{"stage_ok":true,"handoff":"h","evidence":"e"}' }));
  process.exit(0);
}, Number(process.env.SLOW_MS || 4000));
`;

function repoWithSlowVendor() {
  const dir = repo();
  const adapter = join(dir, 'slow-adapter.mjs');
  writeFileSync(adapter, SLOW_ADAPTER);
  mkdirSync(join(dir, '.claude'), { recursive: true });
  writeFileSync(join(dir, '.claude', 'broker-vendors.json'), JSON.stringify({
    slow: { command: 'node', args: [adapter], sandboxes: ['read-only', 'workspace-write'], default_sandbox: 'workspace-write' },
  }));
  return dir;
}

// The Client above resolves replies in order, which cannot express "answer B while A is
// still open". This one keys by id and collects notifications.
class AsyncClient {
  constructor(env) {
    this.proc = spawn('node', [BROKER], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...env } });
    this.buf = '';
    this.id = 0;
    this.pending = new Map();
    this.notifications = [];
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => {
      this.buf += chunk;
      let nl;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl);
        this.buf = this.buf.slice(nl + 1);
        if (!line.trim()) continue;
        const d = JSON.parse(line);
        if (d.method === 'notifications/progress') this.notifications.push(d.params);
        else if (this.pending.has(d.id)) { this.pending.get(d.id)(d); this.pending.delete(d.id); }
      }
    });
  }
  request(method, params) {
    const id = ++this.id;
    const p = new Promise((resolve) => this.pending.set(id, resolve));
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return { id, done: p };
  }
  notify(method, params) {
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }
  async init() { await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }).done; return this; }
  async call(name, args, meta) { const r = await this.request('tools/call', { name, arguments: args, ...(meta ? { _meta: meta } : {}) }).done; return (r.result || {}).structuredContent; }
  close() { this.proc.stdin.end(); this.proc.kill(); }
}

async function slowRun(fn, env) {
  const cwd = repoWithSlowVendor();
  const c = await new AsyncClient(env).init();
  try {
    const { run_id } = await c.call('graph_open', { request: 'r', cwd, vendor: 'slow' });
    await fn({ c, cwd, runId: run_id });
  } finally {
    c.close();
    rmSync(cwd, { recursive: true, force: true });
  }
}

test('ping is answered while a node is still running', async () => {
  await slowRun(async ({ c, cwd, runId }) => {
    const run = c.request('tools/call', { name: 'graph_run', arguments: { run_id: runId, cwd, node_id: 'plan' } });
    const t0 = Date.now();
    await c.request('ping', {}).done;
    const pingMs = Date.now() - t0;
    assert.ok(pingMs < 2000, `ping took ${pingMs}ms - the server was blocked by the node`);
    const st = await c.call('graph_status', { run_id: runId, cwd });
    assert.equal(st.nodes.find((n) => n.node_id === 'plan').state, 'running');
    await run.done;
  }, { SLOW_MS: '5000' });
});

// "which node is running, on what, for how long" was unanswerable: a blocking graph_run
// showed up as a bare state:"running" row, and an operator without the run_id in hand
// could not reach the run at all.
test('an in-flight node names its vendor and elapsed time, with or without a run_id', async () => {
  await slowRun(async ({ c, cwd, runId }) => {
    const run = c.request('tools/call', { name: 'graph_run', arguments: { run_id: runId, cwd, node_id: 'plan' } });
    await c.request('ping', {}).done;
    const node = (await c.call('graph_status', { run_id: runId, cwd })).nodes.find((n) => n.node_id === 'plan');
    assert.equal(node.state, 'running');
    assert.equal(node.executor, 'slow');
    assert.ok(Number.isInteger(node.elapsed_s), `no elapsed_s on the running node: ${JSON.stringify(node)}`);
    const overview = await c.call('graph_status', { cwd });
    const row = overview.runs.find((r) => r.run_id === runId);
    assert.equal(row.state, 'running');
    assert.deepEqual(row.running.map((n) => [n.node_id, n.executor]), [['plan', 'slow']]);
    await run.done;
  }, { SLOW_MS: '5000' });
});

test('a running node can be cancelled', async () => {
  await slowRun(async ({ c, cwd, runId }) => {
    const run = c.request('tools/call', {
      name: 'graph_run', arguments: { run_id: runId, cwd, node_id: 'plan' },
    });
    setTimeout(() => c.notify('notifications/cancelled', { requestId: run.id, reason: 'test' }), 800);
    const r = await run.done;
    const v = r.result.structuredContent;
    assert.equal(v.state, 'failed');
    assert.equal(v.killed_for, 'cancelled');
    assert.match(v.reason, /cancelled by the client/);
  }, { SLOW_MS: '30000' });
});

test('a node that overruns its timeout is killed', async () => {
  await slowRun(async ({ c, cwd, runId }) => {
    const v = await c.call('graph_run', { run_id: runId, cwd, node_id: 'plan' });
    assert.equal(v.state, 'failed');
    assert.equal(v.killed_for, 'timeout');
    assert.match(v.reason, /timeout/);
  }, { SLOW_MS: '30000', BROKER_NODE_TIMEOUT_MS: '1500' });
});

test('a progressToken produces progress notifications, starting immediately', async () => {
  await slowRun(async ({ c, cwd, runId }) => {
    await c.call('graph_run', { run_id: runId, cwd, node_id: 'plan' }, { progressToken: 'tok' });
    assert.ok(c.notifications.length >= 1, 'no progress was reported at all');
    assert.equal(c.notifications[0].progressToken, 'tok');
    assert.match(c.notifications[0].message, /graph_run plan/);
  }, { SLOW_MS: '2000' });
});

// ---------- two brokers on one run ----------
// A run file is read-modify-written by every mutation, and a node can be held open for
// minutes. The slow broker's stale snapshot used to overwrite a node the fast one had
// already finished and reported `done` to its client: the work happened, the record
// vanished.

test('a slow node finishing does not erase a node another broker completed', async () => {
  const cwd = repoWithSlowVendor();
  const slow = await new AsyncClient({ SLOW_MS: '4000' }).init();
  const fast = await new AsyncClient({ SLOW_MS: '100' }).init();
  try {
    const { run_id } = await slow.call('graph_open', { request: 'r', cwd, vendor: 'slow' });
    const sub = (c, node_id, payload) => c.call('graph_submit', { run_id, cwd, node_id, payload: ok(payload) });
    await sub(slow, 'plan', { handoff: 'p' });
    await sub(slow, 'setgoal', {
      spec: {
        goal: 'G', acceptance: ['A'],
        subgoals: [
          { id: 'U1', title: 'a', acceptance: ['a'], deps: [] },
          { id: 'U2', title: 'b', acceptance: ['b'], deps: [] },
        ],
      },
    });
    await sub(slow, 'critique', { sound: true });

    const f = dirty(cwd);
    // the slow broker holds U1 open for seconds; the fast one finishes U2 meanwhile
    const held = slow.call('graph_run', { run_id, cwd, node_id: 'implement:U1:1' });
    await new Promise((r) => setTimeout(r, 1200));
    const other = await sub(fast, 'implement:U2:1', { changed_files: [f], handoff: 'from the fast broker' });
    assert.equal(other.state, 'done', 'the fast broker was told its node completed');
    await held;

    const st = await fast.call('graph_status', { run_id, cwd });
    const u2 = st.nodes.find((n) => n.node_id === 'implement:U2:1');
    assert.equal(u2.state, 'done', 'a node reported done must not revert to pending');
  } finally {
    slow.close();
    fast.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('a stale lock left by a killed broker does not wedge the run', async () => {
  const cwd = repo();
  const c = await new Client().init();
  try {
    const { run_id } = await c.call('graph_open', { request: 'r', cwd, vendor: 'self' });
    // a lock older than the stale window, as a crashed process would leave
    const lock = join(cwd, '.harness-run', 'broker', 'runs', `${run_id}.json.lock`);
    mkdirSync(lock, { recursive: true });
    const past = new Date(Date.now() - 5 * 60 * 1000);
    utimesSync(lock, past, past);

    const v = await c.call('graph_submit', { run_id, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
    assert.equal(v.state, 'done', 'a stale lock must be broken, not waited on forever');
  } finally {
    c.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

// ---------- the goal gate is the only node that sees the request again ----------
// plan -> setgoal narrows the request into a spec; critique checks the spec's internal
// soundness; subgoal gates check work against the spec. Nothing re-read the request, so
// a run could score 100% against a spec that had quietly asked for less.

test('the goal gate is briefed to judge against the request, not only the spec', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritique(c, cwd, runId);
    for (const sg of ['U1', 'U2']) {
      const f = dirty(cwd);
      await c.call('graph_submit', { run_id: runId, cwd, node_id: `implement:${sg}:1`, payload: ok({ changed_files: [f], handoff: `built ${sg}` }) });
      await c.call('graph_submit', { run_id: runId, cwd, node_id: `test:${sg}:1`, payload: ok({ verified: true }) });
      await c.call('graph_submit', { run_id: runId, cwd, node_id: `gate:${sg}:1`, payload: ok({ accept: true, match_pct: 95 }) });
    }
    const nx = await c.call('graph_next', { run_id: runId, cwd });
    const goalGate = nx.ready.find((n) => n.node_id.startsWith('gate:goal'));
    const brief = readFileSync(goalGate.briefing_path, 'utf8');
    assert.match(brief, /spec_drift/, 'the goal gate must be asked where the spec narrowed the request');
    assert.match(brief, /the REQUEST as written/);
    assert.match(brief, /observations/, 'non-blocking weaknesses need somewhere to go');
  }, { isolated: true });
});

test('a subgoal gate is not given the goal-gate contract', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritique(c, cwd, runId);
    const f = dirty(cwd);
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'implement:U1:1', payload: ok({ changed_files: [f] }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'test:U1:1', payload: ok({ verified: true }) });
    const nx = await c.call('graph_next', { run_id: runId, cwd });
    const brief = readFileSync(nx.ready.find((n) => n.node_id === 'gate:U1:1').briefing_path, 'utf8');
    assert.equal(/spec_drift/.test(brief), false, 'only the goal gate re-reads the request');
    assert.match(brief, /observations/);
  }, { isolated: true });
});

test('observations and spec drift are surfaced but never block acceptance', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritique(c, cwd, runId);
    for (const sg of ['U1', 'U2']) {
      const f = dirty(cwd);
      await c.call('graph_submit', { run_id: runId, cwd, node_id: `implement:${sg}:1`, payload: ok({ changed_files: [f] }) });
      await c.call('graph_submit', { run_id: runId, cwd, node_id: `test:${sg}:1`, payload: ok({ verified: true }) });
      await c.call('graph_submit', { run_id: runId, cwd, node_id: `gate:${sg}:1`, payload: ok({ accept: true, match_pct: 90 }) });
    }
    const nx = await c.call('graph_next', { run_id: runId, cwd });
    const goalGate = nx.ready.find((n) => n.node_id.startsWith('gate:goal'));
    const v = await c.call('graph_submit', {
      run_id: runId, cwd, node_id: goalGate.node_id,
      payload: ok({ accept: true, match_pct: 88, gaps: [], observations: ['no null guard'], spec_drift: ['request said url-safe generally'] }),
    });
    assert.equal(v.state, 'done', 'observations must not block a run that met its bar');
    assert.equal(v.observation_count, 1);
    assert.equal(v.spec_drift_count, 1);
  }, { isolated: true });
});

// ---------- a judging node must be given the evidence it is asked to weigh ----------
// A gate briefed with prose alone correctly refused: "no raw output or exit status was
// provided". It was being asked to prove something from material it never received.

test('a gate is briefed with the checks and commands its upstream reported', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritique(c, cwd, runId);
    const f = dirty(cwd);
    await c.call('graph_submit', {
      run_id: runId, cwd, node_id: 'implement:U1:1',
      payload: ok({ changed_files: [f], handoff: 'built it', checks: ['node -e probe -> printed OK'] }),
    });
    await c.call('graph_submit', {
      run_id: runId, cwd, node_id: 'test:U1:1',
      payload: ok({ verified: true, checks: ['npm test -> 6 passed, 0 failed'] }),
    });
    const nx = await c.call('graph_next', { run_id: runId, cwd });
    const brief = readFileSync(nx.ready.find((n) => n.node_id === 'gate:U1:1').briefing_path, 'utf8');
    assert.match(brief, /npm test -> 6 passed, 0 failed/, 'the gate needs the check output, not a summary of it');
    assert.match(brief, /verified=true/);
    assert.match(brief, /Changed: /);
  }, { isolated: true });
});

// ---------- declared capabilities must be real ----------

test('the server declares only capabilities it implements', async () => {
  const c = await new Client().init();
  try {
    const init = await c.send('initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' },
    });
    assert.equal(init.result.serverInfo.name, 'graph-engineering');
    assert.equal(init.result.serverInfo.version, '1.0.0');
    const caps = init.result.capabilities;
    assert.ok(caps.tools, 'tools are implemented and must be declared');
    for (const unimplemented of ['logging', 'resources', 'prompts', 'completions']) {
      assert.equal(unimplemented in caps, false, `${unimplemented} is declared but not implemented`);
    }
  } finally {
    c.close();
  }
});

// ---------- declared output shapes ----------

test('every tool declares an outputSchema, and a real verdict validates against it', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    const list = await c.send('tools/list', {});
    for (const t of list.result.tools) {
      assert.ok(t.outputSchema, `${t.name} returns structuredContent with no declared shape`);
      assert.equal(t.outputSchema.type, 'object');
    }
    const byName = Object.fromEntries(list.result.tools.map((t) => [t.name, t.outputSchema]));

    const v = await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
    for (const req of byName.graph_submit.required) {
      assert.ok(req in v, `a real graph_submit verdict is missing declared field ${req}`);
    }
    // the schema must describe the verdict surface, not the payload
    for (const leaked of ['spec', 'handoff', 'evidence', 'checks']) {
      assert.equal(leaked in byName.graph_submit.properties, false,
        `outputSchema advertises ${leaked} - the payload must not cross this boundary`);
    }

    const nx = await c.call('graph_next', { run_id: runId, cwd });
    for (const req of byName.graph_next.required) {
      assert.ok(req in nx, `a real graph_next result is missing declared field ${req}`);
    }
  });
});

// ---------- a node must not re-enter the harness ----------
// Observed in a real run: codex, executing an implement node, ran codex-exec-adapter
// --detect and then --stage implement and --stage test inside that node. Four wasted
// invocations and muddled evidence, with nothing to stop it nesting further.

test('every node prompt forbids re-entering the harness', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    const seen = [];
    const brief = async () => {
      const nx = await c.call('graph_next', { run_id: runId, cwd });
      for (const n of nx.ready) {
        if (!n.briefing_path) continue;
        const text = readFileSync(n.briefing_path, 'utf8');
        seen.push(n.stage);
        assert.match(text, /You ARE this node of the harness graph/, `${n.node_id} may re-enter the harness`);
        assert.match(text, /no codex-exec-adapter\.mjs/, `${n.node_id} does not name the adapter`);
      }
    };
    await brief();
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'setgoal', payload: ok({ spec: SPEC }) });
    await brief();
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'critique', payload: ok({ sound: true }) });
    await brief();
    assert.ok(seen.includes('implement'), 'the implement stage is where this was actually observed');
  });
});

// Balanced mode uses deterministic stand-ins; no real AI CLI or account is used.
function balancedRepo() {
  const cwd = repo();
  const adapter = join(cwd, 'balanced-adapter.mjs');
  writeFileSync(adapter, `
import { readFileSync, writeFileSync, existsSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
const a = process.argv.slice(2), get = k => a[a.indexOf(k) + 1];
const cwd = get('--cwd'), vendor = get('--vendor-id'), output = get('--output');
appendFileSync(join(cwd, 'invocations.jsonl'), JSON.stringify({vendor, args:a}) + '\\n');
if (a.includes('--detect')) {
  const ready = !existsSync(join(cwd, 'unavailable-' + vendor));
  writeFileSync(output, JSON.stringify({vendor:{ready, reachable:ready, reason:ready ? '' : 'unavailable'}}));
  process.exit(ready ? 0 : 1);
}
const prompt = readFileSync(get('--prompt-file'), 'utf8');
if (existsSync(join(cwd, 'quota-' + vendor))) {
  writeFileSync(join(cwd, 'partial.txt'), 'retained partial work');
  writeFileSync(output, JSON.stringify({stage_ok:false, failure_kind:'quota', stderr:'usage_limit_reached'}));
  process.exit(1);
}
const stage = prompt.match(/^# (\\w+) node/)[1];
const result = {stage_ok:true, handoff:'saved', evidence:'checked', changed_files:[], checks:['check -> pass'], verified:true, sound:true, accept:true, match_pct:100, gaps:[]};
if(stage === 'implement') { writeFileSync(join(cwd, 'a.txt'), 'implemented'); result.changed_files=['a.txt']; }
if(stage === 'setgoal') result.spec = ${JSON.stringify(SPEC)};
writeFileSync(output, JSON.stringify({stage_ok:true,result}));
`);
  mkdirSync(join(cwd, '.claude'), { recursive: true });
  writeFileSync(join(cwd, '.claude', 'broker-vendors.json'), JSON.stringify(Object.fromEntries(['claude', 'codex'].map(vendor => [vendor, {
    command: 'node', args: [adapter, '--vendor-id', vendor], requires_binary: null,
    sandboxes: ['read-only', 'workspace-write'], default_sandbox: 'workspace-write',
  }]))));
  return cwd;
}

for (const host_vendor of ['claude', 'codex']) {
  test(`balanced MCP flow: ${host_vendor} drives, peer implements/tests, host gates`, async () => {
    const cwd = balancedRepo();
    const c = await new Client({ CODEX_THREAD_ID: '' }).init();
    const other = host_vendor === 'claude' ? 'codex' : 'claude';
    try {
      const open = await c.call('graph_open', { request: 'r', cwd, allocation: 'balanced', host_vendor, host_model: 'driving-model' });
      const run_id = open.run_id;
      for (const [node_id, payload] of [['plan', ok({ handoff: 'p' })], ['setgoal', ok({ spec: SPEC })], ['critique', ok({ sound: true })]]) {
        const next = await c.call('graph_next', { run_id, cwd });
        assert.equal(next.ready[0].executor, host_vendor);
        assert.equal(next.ready[0].model, 'driving-model');
        assert.ok(next.ready[0].briefing_path.includes(run_id));
        const result = await c.call('graph_submit', { run_id, cwd, node_id, payload });
        assert.equal(result.state, 'done', JSON.stringify(result));
      }
      for (const stage of ['implement', 'test']) {
        const next = await c.call('graph_next', { run_id, cwd });
        assert.equal(next.ready[0].vendor, other);
        assert.equal(next.ready[0].model, other === 'claude' ? 'sonnet' : 'gpt-5.6-sol');
        assert.equal((await c.call('graph_run', { run_id, cwd, node_id: next.ready[0].node_id })).state, 'done');
      }
      const gate = await c.call('graph_next', { run_id, cwd });
      assert.equal(gate.ready[0].executor, host_vendor);
      assert.equal(gate.ready[0].stage, 'gate');
      await c.call('graph_submit', { run_id, cwd, node_id: gate.ready[0].node_id,
        payload: { stage_ok: false, failure_kind: 'quota' } });
      await c.call('graph_retry', { run_id, cwd, node_id: gate.ready[0].node_id, reset_capacity: true });
      // Gate rejection remains a failed verdict; it must not trigger quota recovery.
      const rejected = await c.call('graph_submit', { run_id, cwd, node_id: gate.ready[0].node_id, payload: ok({ accept: false, gaps: ['missing requirement'] }) });
      assert.equal(rejected.state, 'failed');
      assert.equal(rejected.recoverable, undefined);
      assert.ok((await c.call('graph_retry', { run_id, cwd, node_id: gate.ready[0].node_id })).error,
        'historical interruption cannot reopen a rejected gate');
    } finally { c.close(); rmSync(cwd, { recursive: true, force: true }); }
  });
}

test('quota fallback preserves partial files and checkpoint across broker restart', async () => {
  const cwd = balancedRepo();
  let c = await new Client({ CODEX_THREAD_ID: '' }).init();
  try {
    writeFileSync(join(cwd, 'quota-claude'), '1');
    const open = await c.call('graph_open', { request: 'original acceptance', cwd, allocation: 'balanced' });
    const run_id = open.run_id;
    assert.equal(open.ready[0].vendor, 'claude');
    const interrupted = await c.call('graph_run', { run_id, cwd, node_id: 'plan' });
    assert.equal(interrupted.state, 'pending');
    assert.equal(interrupted.recoverable, true);
    assert.equal(readFileSync(join(cwd, 'partial.txt'), 'utf8'), 'retained partial work');
    assert.ok(readFileSync(interrupted.checkpoint_path, 'utf8').includes('partial.txt'));
    c.close();
    c = await new Client({ CODEX_THREAD_ID: '' }).init();
    const next = await c.call('graph_next', { run_id, cwd });
    assert.equal(next.ready[0].vendor, 'codex');
    const done = await c.call('graph_run', { run_id, cwd, node_id: 'plan' });
    assert.equal(done.state, 'done');
    const prompt = readFileSync(join(dirname(done.detail_path), 'prompt.md'), 'utf8');
    assert.ok(prompt.includes(interrupted.checkpoint_path));
    assert.ok(prompt.includes('original acceptance'));
    assert.equal(readFileSync(join(cwd, 'partial.txt'), 'utf8'), 'retained partial work');
    assert.ok((await c.call('graph_retry', { run_id, cwd, node_id: 'plan' })).error, 'completed nodes cannot be reopened through recovery');
  } finally { c.close(); rmSync(cwd, { recursive: true, force: true }); }
});

test('native quota submission falls back; all exhausted blocks until explicit capacity reset', async () => {
  const cwd = balancedRepo();
  const c = await new Client({ CODEX_THREAD_ID: '' }).init();
  try {
    const open = await c.call('graph_open', { request: 'r', cwd, allocation: 'balanced', host_vendor: 'claude' });
    const run_id = open.run_id;
    const native = await c.call('graph_submit', { run_id, cwd, node_id: 'plan', payload: { stage_ok: false, failure_kind: 'quota' } });
    assert.equal(native.recoverable, true);
    const fallback = await c.call('graph_next', { run_id, cwd });
    assert.equal(fallback.ready[0].vendor, 'codex');
    const bypass = await c.call('graph_submit', { run_id, cwd, node_id: 'plan', payload: ok({}) });
    assert.ok(bypass.error);
    writeFileSync(join(cwd, 'quota-codex'), '1');
    await c.call('graph_run', { run_id, cwd, node_id: 'plan' });
    assert.equal((await c.call('graph_next', { run_id, cwd })).state, 'blocked');
    assert.equal((await c.call('graph_status', { run_id, cwd })).state, 'blocked');
    const resumed = await c.call('graph_retry', { run_id, cwd, node_id: 'plan', reset_capacity: true });
    assert.equal(resumed.ready[0].executor, 'claude');
    assert.equal(resumed.ready[0].vendor, 'self');
    assert.ok(readFileSync(resumed.ready[0].briefing_path, 'utf8').includes('Resume after interrupted'));
  } finally { c.close(); rmSync(cwd, { recursive: true, force: true }); }
});

test('single vendor uses native lower model; unsupported native model fails visibly', async () => {
  const cwd = balancedRepo();
  const c = await new Client({ CODEX_THREAD_ID: '' }).init();
  try {
    const open = await c.call('graph_open', { request: 'r', cwd, allocation: 'balanced', host_vendor: 'codex',
      host_model: 'driving-model', candidates: ['codex'], policy: { plan: { model: 'gpt-5.6-sol' } }, native_models: ['gpt-5.6-sol'] });
    assert.equal(open.ready[0].vendor, 'self');
    assert.equal(open.ready[0].model, 'gpt-5.6-sol');
    const unavailable = await c.call('graph_open', { request: 'r', cwd, allocation: 'balanced', host_vendor: 'codex',
      candidates: ['codex'], native_models: ['gpt-6-astra'] });
    assert.equal(unavailable.state, 'blocked');
    assert.match(JSON.stringify(unavailable.ready[0].attempts), /cannot select model/);
    const explicit = await c.call('graph_open', { request: 'r', cwd, allocation: 'balanced', host_vendor: 'codex',
      candidates: ['codex'], native_models: ['gpt-6-astra'], model: 'gpt-6-astra' });
    assert.equal(explicit.ready[0].model, 'gpt-6-astra');
    const a = await c.call('graph_open', { request: 'different run', cwd, allocation: 'balanced', host_vendor: 'codex', candidates: ['codex'] });
    assert.notEqual(open.ready[0].briefing_path, a.ready[0].briefing_path);
  } finally { c.close(); rmSync(cwd, { recursive: true, force: true }); }
});

test('the host model is selectable even when native_models omits it', async () => {
  // A driving session reports itself as e.g. "claude-opus-5[1m]" — a context variant the
  // fresh-agent picker does not list. A fresh native agent with no override inherits the
  // host model, so plan must route to self, not block with a vendor failure.
  const cwd = balancedRepo();
  const c = await new Client({ CODEX_THREAD_ID: '' }).init();
  try {
    const open = await c.call('graph_open', { request: 'r', cwd, allocation: 'balanced', host_vendor: 'codex',
      host_model: 'gpt-5.6-sol[1m]', candidates: ['codex'], native_models: ['gpt-5.6-sol', 'gpt-5.6-mini'] });
    assert.equal(open.state, 'running');
    assert.equal(open.ready[0].vendor, 'self');
    assert.equal(open.ready[0].model, 'gpt-5.6-sol[1m]');
  } finally { c.close(); rmSync(cwd, { recursive: true, force: true }); }
});

test('a default tier resolves against declared native ids; an undeclared tier falls back to the host model, visibly', async () => {
  // The defaults name a tier ("sonnet"); a host lists ids ("claude-sonnet-5"). The second
  // e2e round blocked every implement node on that mismatch with zero failed nodes, and the
  // session's only way out was a second graph_open - an orphan run and a redone spec.
  const cwd = balancedRepo();
  const c = await new Client({ CODEX_THREAD_ID: '' }).init();
  try {
    const ids = await c.call('graph_open', { request: 'r', cwd, allocation: 'balanced', host_vendor: 'codex',
      host_model: 'gpt-5.6-sol[1m]', candidates: ['codex'], policy: { plan: { model: 'mini' } }, native_models: ['gpt-5.6-sol', 'gpt-5.6-mini'] });
    assert.equal(ids.state, 'running');
    assert.equal(ids.ready[0].vendor, 'self');
    assert.equal(ids.ready[0].model, 'gpt-5.6-mini', 'the tier word finds the declared id');
    const fb = await c.call('graph_open', { request: 'r', cwd, allocation: 'balanced', host_vendor: 'codex',
      host_model: 'gpt-5.6-sol', candidates: ['codex'], policy: { plan: { model: 'nano' } }, native_models: ['gpt-5.6-sol'] });
    assert.equal(fb.state, 'running');
    assert.equal(fb.ready[0].model, 'gpt-5.6-sol', 'an undeclared tier runs on the host model instead of killing the run');
    assert.match(JSON.stringify(fb.ready[0]), /not in native_models, host model used/, 'the substitution is visible in the routing reason');
  } finally { c.close(); rmSync(cwd, { recursive: true, force: true }); }
});

test('a rejected goal gate is re-judged after the subgoal retry, instead of wedging the run', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritiqueWith(c, cwd, runId, INDEPENDENT);
    await passSubgoal(c, cwd, runId, 'U1');
    await passSubgoal(c, cwd, runId, 'U2');
    const g = await c.call('graph_submit', { run_id: runId, cwd, node_id: 'gate:goal:1', payload: ok({ accept: false, match_pct: 50, gaps: ['U2 never wired to U1'], reason: 'halves do not meet' }) });
    assert.equal(g.state, 'failed');
    let nx = await c.call('graph_next', { run_id: runId, cwd });
    assert.equal(nx.state, 'blocked', 'a rejection with retries left holds the report');
    const rt = await c.call('graph_retry', { run_id: runId, cwd, subgoal_id: 'U2' });
    assert.equal(rt.retried, true);
    const prompt = readFileSync(rt.ready.find((n) => n.node_id === 'implement:U2:2').briefing_path, 'utf8');
    assert.match(prompt, /goal gate gate:goal:1: halves do not meet/, 'the retried subgoal hears why the whole was rejected');
    assert.match(prompt, /U2 never wired to U1/);
    await passSubgoal(c, cwd, runId, 'U2', 2);
    nx = await c.call('graph_next', { run_id: runId, cwd });
    assert.deepEqual(nx.ready.map((n) => n.node_id), ['gate:goal:2'], 'a fresh goal gate judges the rebuilt whole');
    const st = await c.call('graph_status', { run_id: runId, cwd });
    assert.equal(st.nodes.find((n) => n.node_id === 'gate:goal:1').state, 'failed', 'the rejection stays as evidence');
    assert.deepEqual(st.nodes.find((n) => n.node_id === 'gate:goal:2').deps.sort(), ['gate:U1:1', 'gate:U2:2']);
    assert.deepEqual(st.nodes.find((n) => n.node_id === 'report').after, ['gate:goal:2']);
    const gatePrompt = readFileSync(nx.ready[0].briefing_path, 'utf8');
    assert.match(gatePrompt, /Previous attempt was rejected[\s\S]*U2 never wired to U1/);
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'gate:goal:2', payload: ok({ accept: true, match_pct: 90 }) });
    nx = await c.call('graph_next', { run_id: runId, cwd });
    assert.deepEqual(nx.ready.map((n) => n.node_id), ['report']);
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'report', payload: ok({ handoff: 'done' }) });
    assert.equal((await c.call('graph_status', { run_id: runId, cwd })).state, 'complete');
  });
});

// ---------- registering a vendor does not enrol it in "auto" ----------
// The default candidate list is empty on purpose: a run that does not name a vendor
// stays on the orchestrator, even when a perfectly ready vendor is registered. Without
// a test, restoring the old `Object.keys(vendors)` would silently start delegating
// every unnamed run to whatever happened to be installed.

test('auto does not pick up a registered, ready vendor that was never named', async () => {
  const cwd = repoWithFakeVendor();
  process.env.FAKE_REPLY = '{"stage_ok":true,"handoff":"h","evidence":"e"}';
  const c = await new Client().init();
  try {
    const auto = await c.call('graph_open', { request: 'r', cwd, vendor: 'auto' });
    assert.equal(auto.ready[0].vendor, 'self',
      'an unnamed run must stay on the orchestrator even with a ready vendor installed');

    const named = await c.call('graph_open', { request: 'r', cwd, vendor: 'fake' });
    assert.equal(named.ready[0].vendor, 'fake', 'naming the vendor still routes to it');

    const listed = await c.call('graph_open', { request: 'r', cwd, vendor: 'auto', candidates: ['fake'] });
    assert.equal(listed.ready[0].vendor, 'fake', 'listing it in candidates still routes to it');
  } finally {
    c.close();
    delete process.env.FAKE_REPLY;
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('a run with no vendor argument at all stays on the orchestrator', async () => {
  const cwd = repoWithFakeVendor();
  const c = await new Client().init();
  try {
    const r = await c.call('graph_open', { request: 'r', cwd });
    assert.equal(r.ready[0].vendor, 'self');
    assert.ok(r.ready[0].briefing_path, 'a self node needs its briefing written to disk');
  } finally {
    c.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

// ---------- who decides which vendor and model runs each phase ----------
// Nobody did. One vendor was chosen at graph_open and used for plan, implement and
// report alike, while `model` existed only as an argument the caller had to remember on
// every graph_run - so the harness contract (reasoning on a strong model, execution on
// whatever can write here) had no way to be expressed at all.

const FULL_POLICY = {
  plan: { vendor: 'self', model: 'opus' },
  setgoal: { vendor: 'self', model: 'opus' },
  implement: { vendor: 'fake', model: 'exec-model' },
  gate: { vendor: 'self', model: 'opus' },
  report: { vendor: 'self', model: 'sonnet' },
};

test('a stage policy routes each phase to its own vendor and model', async () => {
  const cwd = repoWithFakeVendor();
  const c = await new Client().init();
  try {
    const open = await c.call('graph_open', {
      request: 'r', cwd, vendor: 'fake', model: 'run-default', policy: FULL_POLICY,
    });
    const plan = open.ready.find((n) => n.node_id === 'plan');
    assert.equal(plan.vendor, 'self', 'plan is pinned to self by policy');
    assert.equal(plan.model, 'opus');

    await c.call('graph_submit', { run_id: open.run_id, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
    await c.call('graph_submit', { run_id: open.run_id, cwd, node_id: 'setgoal', payload: ok({ spec: SPEC }) });

    // critique has no policy entry: it must inherit the run-level vendor and model
    const nx = await c.call('graph_next', { run_id: open.run_id, cwd });
    const critique = nx.ready.find((n) => n.node_id === 'critique');
    assert.equal(critique.vendor, 'fake', 'an unpolicied stage falls back to the run vendor');
    assert.equal(critique.model, 'run-default', 'and to the run model');
  } finally {
    c.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('the broker forwards a stage policy model to the readiness probe', async () => {
  const cwd = repoWithFakeVendor();
  const log = join(cwd, 'adapter-args.jsonl');
  process.env.FAKE_ARGS_LOG = log;
  const c = await new Client().init();
  try {
    const open = await c.call('graph_open', {
      request: 'r', cwd, vendor: 'self',
      policy: { plan: { vendor: 'fake', model: 'probe-model' } },
    });
    assert.equal(open.ready[0].vendor, 'fake');
    const calls = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
    const detect = calls.find((call) => call.includes('--detect'));
    assert.ok(detect, 'the vendor adapter must receive a readiness call');
    assert.equal(detect[detect.indexOf('--model') + 1], 'probe-model');
  } finally {
    c.close();
    delete process.env.FAKE_ARGS_LOG;
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('the Codex adapter probes reachability and writes with the selected model', () => {
  const cwd = repo();
  const bin = join(cwd, 'bin');
  const log = join(cwd, 'codex-args.jsonl');
  const output = join(cwd, 'probe-result.json');
  mkdirSync(bin);
  const stub = join(bin, 'codex');
  writeFileSync(stub, `#!/usr/bin/env node
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
appendFileSync(process.env.CODEX_ARGS_LOG, JSON.stringify(args) + '\\n');
if (args.includes('--version')) process.exit(0);
const prompt = args.at(-1) || '';
if (prompt.includes('CODEX_READY')) process.stdout.write('CODEX_READY\\n');
const match = prompt.match(/Create a file named ([^ ]+)/);
if (match) {
  const cwdArg = args[args.indexOf('-C') + 1];
  writeFileSync(join(cwdArg, match[1]), 'PROBE_OK\\n');
}
process.exit(0);
`);
  chmodSync(stub, 0o755);
  try {
    const result = spawnSync('node', [
      CODEX_ADAPTER,
      '--detect', '--cwd', cwd, '--sandbox', 'workspace-write',
      '--model', 'probe-model', '--output', output,
    ], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CODEX_ARGS_LOG: log },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(readFileSync(output, 'utf8')).codex.ready, true);
    const calls = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse)
      .filter((call) => call[0] === 'exec');
    assert.equal(calls.length, 2, 'detect must run one read-only smoke and one write probe');
    for (const call of calls) {
      assert.equal(call[call.indexOf('-m') + 1], 'probe-model');
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('a policy can route reasoning and execution to different vendors in one run', async () => {
  const cwd = repoWithFakeVendor();
  process.env.FAKE_REPLY = '{"stage_ok":true,"sound":true,"handoff":"h","evidence":"e"}';
  const c = await new Client().init();
  try {
    const { run_id } = await c.call('graph_open', {
      request: 'r', cwd, vendor: 'self',
      policy: { critique: { vendor: 'fake' }, implement: { vendor: 'fake', model: 'exec-model' } },
    });
    await c.call('graph_submit', { run_id, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
    await c.call('graph_submit', { run_id, cwd, node_id: 'setgoal', payload: ok({ spec: SPEC }) });

    const nx = await c.call('graph_next', { run_id, cwd });
    assert.equal(nx.ready.find((n) => n.node_id === 'critique').vendor, 'fake',
      'one run must be able to send reasoning to a vendor and keep the rest on self');

    const v = await c.call('graph_run', { run_id, cwd, node_id: 'critique' });
    assert.equal(v.state, 'done');
    assert.equal(v.vendor, 'fake');

    const after = await c.call('graph_next', { run_id, cwd });
    const impl = after.ready.find((n) => n.node_id === 'implement:U1:1');
    assert.equal(impl.vendor, 'fake');
    assert.equal(impl.model, 'exec-model', 'the executor gets its own model, not the reasoning one');
  } finally {
    c.close();
    delete process.env.FAKE_REPLY;
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('gate:goal can be policied separately from the per-subgoal gates', async () => {
  const cwd = repoWithFakeVendor();
  const c = await new Client().init();
  try {
    const { run_id } = await c.call('graph_open', {
      request: 'r', cwd, vendor: 'self',
      policy: { gate: { model: 'gate-model' }, 'gate:goal': { model: 'goal-gate-model' } },
    });
    await c.call('graph_submit', { run_id, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
    await c.call('graph_submit', { run_id, cwd, node_id: 'setgoal', payload: ok({ spec: SPEC }) });
    await c.call('graph_submit', { run_id, cwd, node_id: 'critique', payload: ok({ sound: true }) });
    for (const sg of ['U1', 'U2']) {
      const f = dirty(cwd);
      await c.call('graph_submit', { run_id, cwd, node_id: `implement:${sg}:1`, payload: ok({ changed_files: [f] }) });
      await c.call('graph_submit', { run_id, cwd, node_id: `test:${sg}:1`, payload: ok({ verified: true }) });
      const nx = await c.call('graph_next', { run_id, cwd });
      const gate = nx.ready.find((n) => n.node_id === `gate:${sg}:1`);
      assert.equal(gate.model, 'gate-model', 'a subgoal gate uses the gate policy');
      await c.call('graph_submit', { run_id, cwd, node_id: gate.node_id, payload: ok({ accept: true, match_pct: 95 }) });
    }
    const nx = await c.call('graph_next', { run_id, cwd });
    const goalGate = nx.ready.find((n) => n.node_id.startsWith('gate:goal'));
    assert.equal(goalGate.model, 'goal-gate-model', 'the goal gate may be judged by a different model');
  } finally {
    c.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

// ---------- quota discovered at probe time ----------
// The real Codex adapter buries the usage-limit message at codex.smoke.stderr and writes
// nothing to its own stderr, so a probe-time exhaustion is indistinguishable from a broken
// vendor unless the report is searched. Reproduces that exact shape.
function quotaProbeRepo() {
  const cwd = repo();
  const adapter = join(cwd, 'quota-probe-adapter.mjs');
  writeFileSync(adapter, `
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const a = process.argv.slice(2), get = k => a[a.indexOf(k) + 1];
const cwd = get('--cwd'), vendor = get('--vendor-id'), output = get('--output');
if (a.includes('--detect')) {
  if (existsSync(join(cwd, 'broken-' + vendor))) {
    writeFileSync(output, JSON.stringify({ ok: false, codex: { available: true, ready: false, reachable: false,
      reason: 'sandbox denied write access',
      smoke: { exit_code: 1, stdout: '', stderr: 'operation not permitted; the model produced no output limit' } } }));
    process.exit(1);
  }
  if (existsSync(join(cwd, 'quota-' + vendor))) {
    writeFileSync(output, JSON.stringify({ ok: false, codex: { available: true, ready: false, reachable: false,
      reason: 'codex unreachable',
      smoke: { exit_code: 1, stdout: '', stderr: "You've hit your usage limit. Upgrade to Pro, visit settings to purchase more credits or try again at 4:21 AM." } } }));
    process.exit(1);
  }
  writeFileSync(output, JSON.stringify({ vendor: { ready: true, reachable: true, reason: '' } }));
  process.exit(0);
}
const stage = readFileSync(get('--prompt-file'), 'utf8').match(/^# (\\w+) node/)[1];
const result = { stage_ok: true, handoff: 'h', evidence: 'e', changed_files: [], checks: ['c -> pass'], verified: true, sound: true, accept: true, match_pct: 100, gaps: [] };
if (stage === 'implement') { writeFileSync(join(cwd, 'a.txt'), 'implemented'); result.changed_files = ['a.txt']; }
writeFileSync(output, JSON.stringify({ stage_ok: true, result }));
`);
  mkdirSync(join(cwd, '.claude'), { recursive: true });
  writeFileSync(join(cwd, '.claude', 'broker-vendors.json'), JSON.stringify(Object.fromEntries(['claude', 'codex'].map(vendor => [vendor, {
    command: 'node', args: [adapter, '--vendor-id', vendor], requires_binary: null,
    sandboxes: ['read-only', 'workspace-write'], default_sandbox: 'workspace-write',
  }]))));
  writeFileSync(join(cwd, 'quota-codex'), '');
  return cwd;
}

// Same fixture, but the probe fails for a reason that has nothing to do with capacity.
function brokenProbeRepo() {
  const cwd = quotaProbeRepo();
  rmSync(join(cwd, 'quota-codex'));
  writeFileSync(join(cwd, 'broken-codex'), '');
  return cwd;
}

test('a probe rejected for usage limits is recorded as spent capacity, not a broken vendor', async () => {
  const cwd = quotaProbeRepo();
  const c = await new Client({ CODEX_THREAD_ID: '' }).init();
  try {
    const { run_id } = await c.call('graph_open', { request: 'r', cwd, allocation: 'balanced',
      host_vendor: 'claude', host_model: 'driving-model' });
    for (const [node_id, payload] of [['plan', ok({ handoff: 'p' })], ['setgoal', ok({ spec: SPEC })], ['critique', ok({ sound: true })]]) {
      await c.call('graph_next', { run_id, cwd });
      assert.equal((await c.call('graph_submit', { run_id, cwd, node_id, payload })).state, 'done');
    }
    // Implement prefers the peer vendor; its probe is out of quota, so the run falls back.
    const next = await c.call('graph_next', { run_id, cwd });
    assert.equal(next.ready[0].executor, 'claude', 'the exhausted peer must not be assigned');

    const full = await c.call('graph_status', { run_id, cwd, full: true });
    assert.match(String((full.unavailable_vendors || {}).codex || ''), /capacity/i,
      'a quota-exhausted probe must mark the vendor as spent capacity so reset_capacity is the way back');
  } finally {
    c.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('capacity reset alone restores a vendor excluded at probe time, with no interrupted node to name', async () => {
  const cwd = quotaProbeRepo();
  const c = await new Client({ CODEX_THREAD_ID: '' }).init();
  try {
    const { run_id } = await c.call('graph_open', { request: 'r', cwd, allocation: 'balanced',
      host_vendor: 'claude', host_model: 'driving-model' });
    for (const [node_id, payload] of [['plan', ok({ handoff: 'p' })], ['setgoal', ok({ spec: SPEC })], ['critique', ok({ sound: true })]]) {
      await c.call('graph_next', { run_id, cwd });
      await c.call('graph_submit', { run_id, cwd, node_id, payload });
    }
    await c.call('graph_next', { run_id, cwd });
    assert.ok((await c.call('graph_status', { run_id, cwd, full: true })).unavailable_vendors.codex, 'precondition: codex is excluded');

    rmSync(join(cwd, 'quota-codex'));  // capacity came back
    const reset = await c.call('graph_retry', { run_id, cwd, reset_capacity: true });

    const full = await c.call('graph_status', { run_id, cwd, full: true });
    assert.deepEqual(full.unavailable_vendors, {}, 'a capacity reset must clear probe-time exclusions');
    assert.equal(reset.ready?.[0]?.vendor, 'codex', 'the recovered vendor is offered again for execution work');
  } finally {
    c.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('a rejected graph_retry leaves capacity untouched; a failed call must not half-apply', async () => {
  const cwd = quotaProbeRepo();
  const c = await new Client({ CODEX_THREAD_ID: '' }).init();
  try {
    const { run_id } = await c.call('graph_open', { request: 'r', cwd, allocation: 'balanced',
      host_vendor: 'claude', host_model: 'driving-model' });
    for (const [node_id, payload] of [['plan', ok({ handoff: 'p' })], ['setgoal', ok({ spec: SPEC })], ['critique', ok({ sound: true })]]) {
      await c.call('graph_next', { run_id, cwd });
      await c.call('graph_submit', { run_id, cwd, node_id, payload });
    }
    await c.call('graph_next', { run_id, cwd });
    const before = await c.call('graph_status', { run_id, cwd, full: true });
    assert.ok(before.unavailable_vendors.codex, 'precondition: codex is excluded');

    // 'implement:U1:1' is pending but was never interrupted, so this retry is rejected.
    const r = await c.call('graph_retry', { run_id, cwd, node_id: 'implement:U1:1', reset_capacity: true });
    assert.match(String(r.error || ''), /interrupted pending node/);

    const after = await c.call('graph_status', { run_id, cwd, full: true });
    assert.deepEqual(after.unavailable_vendors, before.unavailable_vendors,
      'a retry that throws must not have already cleared capacity exclusions');
    assert.equal(after.capacity_epoch, before.capacity_epoch, 'nor bumped the capacity epoch');
  } finally {
    c.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('an ordinary probe failure is not laundered into a capacity exclusion', async () => {
  const cwd = brokenProbeRepo();
  const c = await new Client({ CODEX_THREAD_ID: '' }).init();
  try {
    const { run_id } = await c.call('graph_open', { request: 'r', cwd, allocation: 'balanced',
      host_vendor: 'claude', host_model: 'driving-model' });
    for (const [node_id, payload] of [['plan', ok({ handoff: 'p' })], ['setgoal', ok({ spec: SPEC })], ['critique', ok({ sound: true })]]) {
      await c.call('graph_next', { run_id, cwd });
      await c.call('graph_submit', { run_id, cwd, node_id, payload });
    }
    const next = await c.call('graph_next', { run_id, cwd });
    assert.equal(next.ready[0].executor, 'claude', 'a broken peer is still routed around');

    const full = await c.call('graph_status', { run_id, cwd, full: true });
    assert.deepEqual(full.unavailable_vendors, {},
      'a broken vendor must stay probeable; only spent capacity is held against the run');
  } finally {
    c.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

// A briefing names files by absolute path, so a truthful executor reports them that way.
// The cross-check compared the claim to git's relative output and called every honest
// absolute claim a lie.
test('an absolute changed_files path inside cwd verifies instead of contradicting', async () => {
  const cwd = repoWithFakeVendor();
  const c = await new Client().init();
  try {
    const { run_id } = await c.call('graph_open', { request: 'r', cwd, vendor: 'self', isolated: true });
    for (const [node_id, payload] of [['plan', ok({ handoff: 'p' })], ['setgoal', ok({ spec: SPEC })], ['critique', ok({ sound: true })]]) {
      await c.call('graph_submit', { run_id, cwd, node_id, payload });
    }
    const rel = dirty(cwd);
    const r = await c.call('graph_submit', { run_id, cwd, node_id: 'implement:U1:1',
      payload: ok({ changed_files: [join(cwd, rel)] }) });

    assert.equal(r.state, 'done', JSON.stringify(r));
    assert.equal(r.changed_files_verified, true, 'the file really is in the worktree');
    assert.equal(r.contradicted_files, undefined, 'an existing file must not be called contradicted');
  } finally {
    c.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('an absolute path outside cwd is still contradicted', async () => {
  const cwd = repoWithFakeVendor();
  const c = await new Client().init();
  try {
    const { run_id } = await c.call('graph_open', { request: 'r', cwd, vendor: 'self', isolated: true });
    for (const [node_id, payload] of [['plan', ok({ handoff: 'p' })], ['setgoal', ok({ spec: SPEC })], ['critique', ok({ sound: true })]]) {
      await c.call('graph_submit', { run_id, cwd, node_id, payload });
    }
    dirty(cwd);
    const r = await c.call('graph_submit', { run_id, cwd, node_id: 'implement:U1:1',
      payload: ok({ changed_files: ['/etc/hosts'] }) });

    assert.equal(r.state, 'failed');
    assert.deepEqual(r.contradicted_files, ['/etc/hosts']);
  } finally {
    c.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

// A lead that lost its run_id - a fresh session, a compaction, a second operator - had no
// way back into a run through the MCP, only through the transcript.
test('every run in a directory is listable without knowing a run_id', async () => {
  const cwd = repo();
  const c = await new Client().init();
  try {
    const first = await openRun(c, cwd);
    const second = await openRun(c, cwd, { request: 'the second request' });
    const overview = await c.call('graph_status', { cwd });
    assert.deepEqual([...overview.runs.map((r) => r.run_id)].sort(), [first, second].sort());
    const stamps = overview.runs.map((r) => Date.parse(r.created_at));
    assert.deepEqual(stamps, [...stamps].sort((x, y) => y - x), 'newest run is not listed first');
    const fresh = overview.runs.find((r) => r.run_id === second);
    assert.equal(fresh.request, 'the second request');
    assert.equal(fresh.state, 'running');
    assert.equal(fresh.counts.pending, 3);
    assert.deepEqual(fresh.running, []);
    assert.equal(fresh.last_finished, null);
    // The overview is a progress view, never a way around the one-node-at-a-time rule.
    assert.ok(!JSON.stringify(overview).includes('acceptance'), 'the overview leaked payload');

    await c.call('graph_submit', { run_id: first, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
    const row = (await c.call('graph_status', { cwd })).runs.find((r) => r.run_id === first);
    assert.deepEqual(row.last_finished, { node_id: 'plan', stage: 'plan', state: 'done' });
    assert.equal(row.counts.done, 1);
  } finally { c.close(); rmSync(cwd, { recursive: true, force: true }); }
});

// The driver grading its own account of the run is exactly the self-attestation the gate
// stages exist to prevent; report now goes to the peer for the same reason.
test('the peer vendor, not the driver, writes the run report', async () => {
  const cwd = balancedRepo();
  const c = await new Client({ CODEX_THREAD_ID: '' }).init();
  try {
    const { run_id } = await c.call('graph_open', {
      request: 'r', cwd, allocation: 'balanced', host_vendor: 'claude', host_model: 'driving-model' });
    let report = null;
    for (let i = 0; i < 24 && !report; i++) {
      const next = await c.call('graph_next', { run_id, cwd });
      assert.ok(next.ready.length, `run stalled with nothing ready: ${JSON.stringify(next.counts)}`);
      const node = next.ready[0];
      if (node.stage === 'report') { report = node; break; }
      // Host-vendor work comes back as self; only the peer's nodes are actually run.
      const r = node.vendor === 'self'
        ? await c.call('graph_submit', { run_id, cwd, node_id: node.node_id,
          payload: ok(node.stage === 'setgoal' ? { spec: SPEC } : { handoff: 'h', sound: true, accept: true, match_pct: 100, gaps: [] }) })
        : await c.call('graph_run', { run_id, cwd, node_id: node.node_id });
      assert.equal(r.state, 'done', JSON.stringify(r));
    }
    assert.ok(report, 'the run never reached its report node');
    assert.equal(report.executor, 'codex');
    assert.equal(report.model, 'gpt-5.6-sol');
    assert.match(report.routing_reason, /preference=codex/);
    assert.equal((await c.call('graph_run', { run_id, cwd, node_id: 'report' })).state, 'done');
    assert.equal((await c.call('graph_status', { run_id, cwd })).state, 'complete');
  } finally { c.close(); rmSync(cwd, { recursive: true, force: true }); }
});

// ---------- run-file contract the graph mod reads: owner, created_at, cost_usd, last_step ----------

const runFile = (cwd, runId) => join(cwd, '.harness-run', 'broker', 'runs', `${runId}.json`);
const readRun = (cwd, runId) => JSON.parse(readFileSync(runFile(cwd, runId), 'utf8'));

test('owner is stored exactly as given, and is null when none is given', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    assert.equal(readRun(cwd, runId).owner, null);
    const key = 'E-abcd1234/P2';
    const owner = { task_id: 'T-9', key, extra: 'kept' };
    const owned = await openRun(c, cwd, { owner });
    assert.deepEqual(readRun(cwd, owned).owner, owner);
    assert.equal(readRun(cwd, owned).owner.key, key, 'the STORY key was rewritten');
  });
});

test('owner stored with an EPIC key (an S task) reads back the same in runs --list', async () => {
  await withRun(async ({ c, cwd }) => {
    const owner = { task_id: 'T-3', key: 'E-abcd1234' };
    const owned = await openRun(c, cwd, { owner });
    assert.deepEqual(readRun(cwd, owned).owner, owner);
    const list = spawnSync('node', [BROKER, 'runs', '--list', '--json', '--cwd', cwd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.deepEqual(JSON.parse(list.stdout).find((r) => r.run_id === owned).owner, owner);
  });
});

test('graph_open owner description names E-xxxxxxxx, E-xxxxxxxx/Pn and omission', async () => {
  const c = await new Client().init();
  try {
    const open = (await c.send('tools/list', {})).result.tools.find((t) => t.name === 'graph_open');
    const d = open.inputSchema.properties.owner.description;
    assert.match(d, /E-xxxxxxxx(?!\/)/);
    assert.match(d, /E-xxxxxxxx\/Pn/);
    assert.match(d, /omit/i);
  } finally { c.close(); }
});

test('graph_open declares owner {task_id, key}', async () => {
  const c = await new Client().init();
  try {
    const open = (await c.send('tools/list', {})).result.tools.find((t) => t.name === 'graph_open');
    const owner = open.inputSchema.properties.owner;
    assert.equal(owner.type, 'object');
    assert.deepEqual(Object.keys(owner.properties).sort(), ['key', 'task_id']);
  } finally { c.close(); }
});

test('cost_usd is present and null on every new run', async () => {
  await withRun(async ({ cwd, runId }) => {
    const run = readRun(cwd, runId);
    assert.ok('cost_usd' in run, 'cost_usd missing from a new run');
    assert.equal(run.cost_usd, null);
  });
});

test('created_at is set once at createRun and owner/cost_usd/created_at survive a later submit byte for byte', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    const before = readRun(cwd, runId);
    assert.ok(Number.isInteger(before.created_at) && before.created_at > 0);
    assert.deepEqual(before.owner, { task_id: 'T-1', key: 'E-abcd1234/P1' });
    assert.equal(before.cost_usd, null);
    await new Promise((r) => setTimeout(r, 15));
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'p' }) });
    const after = readRun(cwd, runId);
    assert.equal(after.created_at, before.created_at);
    assert.equal(JSON.stringify(after.owner), JSON.stringify(before.owner));
    assert.equal(after.cost_usd, before.cost_usd);
  }, { owner: { task_id: 'T-1', key: 'E-abcd1234/P1' } });
});

// reason (a gate or failed node) > handoff > last of checks > evidence
test('nodes[].last_step takes the first non-empty of reason, handoff, last check, evidence', async () => {
  const cwd = repo();
  const c = await new Client().init();
  try {
    const stepOf = async (payload) => {
      const id = await openRun(c, cwd);
      await c.call('graph_submit', { run_id: id, cwd, node_id: 'plan', payload });
      return readRun(cwd, id).nodes.find((n) => n.node_id === 'plan').last_step;
    };
    assert.equal(await stepOf({ stage_ok: false, reason: 'R', handoff: 'H', checks: ['c1', 'c2'], evidence: 'E' }), 'R');
    assert.equal(await stepOf({ stage_ok: true, handoff: 'H', checks: ['c1', 'c2'], evidence: 'E' }), 'H');
    assert.equal(await stepOf({ stage_ok: true, handoff: '  ', checks: ['c1', 'c2'], evidence: 'E' }), 'c2');
    assert.equal(await stepOf({ stage_ok: true, checks: [], evidence: 'E' }), 'E');
    assert.equal(await stepOf({ stage_ok: true }), null);
  } finally { c.close(); rmSync(cwd, { recursive: true, force: true }); }
});

test('last_step collapses whitespace to one line and is cut to 120 chars', async () => {
  const cwd = repo();
  const c = await new Client().init();
  try {
    const stepOf = async (handoff) => {
      const id = await openRun(c, cwd);
      await c.call('graph_submit', { run_id: id, cwd, node_id: 'plan', payload: ok({ handoff }) });
      return readRun(cwd, id).nodes.find((n) => n.node_id === 'plan').last_step;
    };
    assert.equal(await stepOf('  a\n\n  b\tc \r\n d  '), 'a b c d');
    const long = await stepOf('x'.repeat(300));
    assert.equal(long.length, 120);
    assert.equal(long, 'x'.repeat(120));
    assert.equal((await stepOf('y'.repeat(119) + '\n' + 'z'.repeat(50))).length, 120);
  } finally { c.close(); rmSync(cwd, { recursive: true, force: true }); }
});

test('last_step lands in the same run-file write as the node result', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'together' }) });
    const plan = readRun(cwd, runId).nodes.find((n) => n.node_id === 'plan');
    assert.equal(plan.state, 'done');
    assert.equal(plan.last_step, 'together');
    assert.equal(readRun(cwd, runId).nodes.find((n) => n.node_id === 'setgoal').last_step, undefined);
  });
});

function dirSnapshot(cwd) {
  const dir = join(cwd, '.harness-run', 'broker', 'runs');
  return readdirSync(dir).sort().map((f) => {
    const p = join(dir, f);
    return [f, readFileSync(p, 'utf8'), statSync(p).mtimeMs];
  });
}

test('a run file without created_at reads as unknown and is never backfilled', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    const p = runFile(cwd, runId);
    const stripped = readRun(cwd, runId);
    delete stripped.created_at;
    writeFileSync(p, JSON.stringify(stripped, null, 2));
    const before = dirSnapshot(cwd);

    const overview = await c.call('graph_status', { cwd });
    assert.equal(overview.runs.find((r) => r.run_id === runId).created_at, 'unknown');
    assert.equal((await c.call('graph_status', { run_id: runId, cwd })).run_id, runId);
    assert.equal((await c.call('graph_next', { run_id: runId, cwd })).run_id, runId);
    const list = spawnSync('node', [BROKER, 'runs', '--list', '--json', '--cwd', cwd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(JSON.parse(list.stdout)[0].created_at, 'unknown');

    assert.deepEqual(dirSnapshot(cwd), before, 'a reader wrote the run dir');
    assert.ok(!('created_at' in readRun(cwd, runId)));
  });
});

test('runs --list prints one line per run and --json the same rows, with no stdin and no write', async () => {
  const cwd = repo();
  const c = await new Client().init();
  try {
    const standalone = await openRun(c, cwd);
    const owned = await openRun(c, cwd, { owner: { task_id: 'T-7', key: 'E-abcd1234/P2' } });
    const legacy = await openRun(c, cwd);
    await c.call('graph_submit', { run_id: owned, cwd, node_id: 'plan', payload: ok({ handoff: 'plan\nwritten' }) });
    forceRunning(cwd, owned, 'setgoal', 1000);
    const p = runFile(cwd, legacy);
    const stripped = readRun(cwd, legacy);
    delete stripped.created_at;
    writeFileSync(p, JSON.stringify(stripped, null, 2));
    // The order is by last change (store.mjs orderRows), so the three mtimes are set outright:
    // owned newest, then legacy, then standalone. A run of unknown age sorts by its mtime like any other.
    const touch = (id, agoMs) => { const t = new Date(Date.now() - agoMs); utimesSync(runFile(cwd, id), t, t); };
    touch(owned, 1000);
    touch(legacy, 60 * 60 * 1000);
    touch(standalone, 2 * 60 * 60 * 1000);
    const before = dirSnapshot(cwd);

    const run = (...args) => spawnSync('node', [BROKER, 'runs', '--list', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000 });
    const text = run('--cwd', cwd);
    assert.equal(text.status, 0, text.stderr);
    const lines = text.stdout.trimEnd().split('\n');
    assert.equal(lines.length, 3);
    const line = (id) => lines.find((l) => l.startsWith(id.slice(0, 8) + '  '));
    const iso = (id) => new Date(readRun(cwd, id).created_at).toISOString();
    assert.equal(line(standalone), `${standalone.slice(0, 8)}  running  —  ${iso(standalone)}  —  —`);
    assert.equal(line(owned), `${owned.slice(0, 8)}  running  E-abcd1234/P2  ${iso(owned)}  —  setgoal: plan written`);
    assert.equal(line(legacy), `${legacy.slice(0, 8)}  running  —  unknown  —  —`);
    assert.deepEqual(lines.map((l) => l.slice(0, 8)), [owned, legacy, standalone].map((id) => id.slice(0, 8)),
      'newest change first; a run of unknown age is placed by its mtime, not sunk last');

    const json = run('--json', '--cwd', cwd);
    assert.equal(json.status, 0, json.stderr);
    const rows = JSON.parse(json.stdout);
    assert.equal(rows.length, 3);
    const row = (id) => rows.find((r) => r.id8 === id.slice(0, 8));
    const oldKeys = (r) => Object.fromEntries(['id8', 'state', 'owner', 'created_at', 'cost_usd', 'running'].map((k) => [k, r[k]]));
    assert.deepEqual(oldKeys(row(standalone)), { id8: standalone.slice(0, 8), state: 'running', owner: null, created_at: iso(standalone), cost_usd: null, running: null });
    assert.deepEqual(oldKeys(row(owned)), {
      id8: owned.slice(0, 8), state: 'running', owner: { task_id: 'T-7', key: 'E-abcd1234/P2' },
      created_at: iso(owned), cost_usd: null, running: { node_id: 'setgoal', last_step: 'plan written' },
    });
    assert.equal(row(legacy).created_at, 'unknown');

    assert.deepEqual(dirSnapshot(cwd), before, 'runs --list wrote the run dir');
    const empty = repo();
    try {
      const none = run('--cwd', empty);
      assert.equal(none.status, 0);
      assert.equal(none.stdout, '');
      assert.deepEqual(JSON.parse(run('--json', '--cwd', empty).stdout), []);
    } finally { rmSync(empty, { recursive: true, force: true }); }
  } finally { c.close(); rmSync(cwd, { recursive: true, force: true }); }
});

// ---------- runs --list / runs --show: the full row the graph pane draws ----------

const readout = (args) => spawnSync('node', [BROKER, 'runs', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000 });
const listRows = (cwd) => JSON.parse(readout(['--list', '--json', '--cwd', cwd]).stdout);
const HOUR = 60 * 60 * 1000;
const setAge = (cwd, runId, ageMs) => {
  const t = new Date(Date.now() - ageMs);
  utimesSync(runFile(cwd, runId), t, t);
};

test('runs --list row: run_id, file, request, max_retries, subgoals, nodes', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritique(c, cwd, runId);
    const row = listRows(cwd)[0];
    assert.equal(row.run_id, runId);
    assert.equal(row.file, runFile(cwd, runId));
    assert.equal(row.request, 'r');
    assert.equal(row.max_retries, 2);
    assert.deepEqual(row.subgoals, [{ id: 'U1', title: 'first' }, { id: 'U2', title: 'second' }]);
    assert.equal(row.routing_blocked, false);
    assert.deepEqual(row.unavailable_vendors, {});
    assert.equal(row.acting, false);
    assert.equal(row.rejects, 0);
    const plan = row.nodes.find((n) => n.node_id === 'plan');
    assert.deepEqual(Object.keys(plan).sort(), ['agent', 'attempt', 'feedback', 'finished_at', 'last_step', 'node_id', 'reason', 'stage', 'started_at', 'state', 'subgoal_id']);
    assert.equal(plan.state, 'done');
    assert.equal(plan.last_step, 'p');
    assert.equal(plan.reason, null);
    assert.equal(plan.subgoal_id, null);
    assert.equal(plan.attempt, 1);
  });
});

test('runs --list row: request is the first line, cut with … when long', async () => {
  const cwd = repo();
  const c = await new Client().init();
  try {
    const id = (await c.call('graph_open', { request: `${'x'.repeat(300)}\nsecond line`, cwd, vendor: 'self' })).run_id;
    const row = listRows(cwd).find((r) => r.run_id === id);
    assert.ok(row.request.endsWith('…'));
    assert.ok(row.request.length < 150);
    assert.ok(!row.request.includes('second'));
  } finally { c.close(); rmSync(cwd, { recursive: true, force: true }); }
});

test('runs --list row: last_change is the run file mtime, age_ms follows it', async () => {
  await withRun(async ({ cwd, runId }) => {
    setAge(cwd, runId, HOUR);
    const row = listRows(cwd)[0];
    assert.equal(row.last_change_ms, statSync(runFile(cwd, runId)).mtimeMs);
    assert.equal(row.last_change, new Date(row.last_change_ms).toISOString());
    assert.ok(row.age_ms >= HOUR && row.age_ms < HOUR + 60000);
  });
});

test('runs --list row: open/stalled at 1h, 3h and 13h', async () => {
  await withRun(async ({ cwd, runId }) => {
    const at = (age) => { setAge(cwd, runId, age); const r = listRows(cwd)[0]; return [r.open, r.stalled]; };
    assert.deepEqual(at(HOUR), [true, false]);
    assert.deepEqual(at(3 * HOUR), [true, true]);
    assert.deepEqual(at(13 * HOUR), [false, false]);
  });
});

test('runs --list row: a run last touched exactly 2h ago is stalled', async () => {
  assert.equal(STALL_AFTER_MS, 2 * HOUR);
  await withRun(async ({ cwd, runId }) => {
    setAge(cwd, runId, STALL_AFTER_MS);
    const r = listRows(cwd)[0];
    assert.equal(r.open, true);
    assert.equal(r.stalled, true);
  });
  const run = { run_id: 'abcdef012345', nodes: [{ node_id: 'plan', stage: 'plan', state: 'pending', deps: [] }] };
  const now = 10 * HOUR * 10;
  assert.equal(runRow(run, { file: '/f', mtimeMs: now - STALL_AFTER_MS + 1, now }).stalled, false);
  assert.equal(runRow(run, { file: '/f', mtimeMs: now - STALL_AFTER_MS, now }).stalled, true);
});

test('runs --list row: a run last touched exactly 12h ago is not open', async () => {
  assert.equal(OPEN_UNDER_MS, 12 * HOUR);
  await withRun(async ({ cwd, runId }) => {
    setAge(cwd, runId, OPEN_UNDER_MS);
    const r = listRows(cwd)[0];
    assert.equal(r.open, false);
    assert.equal(r.stalled, false);
  });
  const run = { run_id: 'abcdef012345', nodes: [{ node_id: 'plan', stage: 'plan', state: 'pending', deps: [] }] };
  const now = 100 * HOUR;
  assert.equal(runRow(run, { file: '/f', mtimeMs: now - OPEN_UNDER_MS + 1, now }).open, true);
  assert.equal(runRow(run, { file: '/f', mtimeMs: now - OPEN_UNDER_MS, now }).open, false);
});

test('runs --list row: a complete run is not open, however fresh', async () => {
  const run = { run_id: 'abcdef012345', nodes: [{ node_id: 'report', stage: 'report', state: 'done', deps: [] }] };
  const r = runRow(run, { file: '/f', mtimeMs: 1000, now: 1000 });
  assert.equal(r.state, 'complete');
  assert.equal(r.open, false);
  assert.equal(r.stalled, false);
});

test('runs --list row: last_step is the newest finished node, last_step null when none finished', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    assert.equal(listRows(cwd)[0].last_step, null);
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: ok({ handoff: 'plan written' }) });
    assert.equal(listRows(cwd)[0].last_step, 'plan written');
  });
});

test('runs --list row: acting is true while a node runs, rejects counts failed nodes', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await c.call('graph_submit', { run_id: runId, cwd, node_id: 'plan', payload: { stage_ok: false, reason: 'no good', evidence: 'e' } });
    const failed = listRows(cwd)[0];
    assert.equal(failed.rejects, 1);
    assert.equal(failed.nodes.find((n) => n.node_id === 'plan').reason, 'no good');
    forceRunning(cwd, runId, 'setgoal', 1000);
    assert.equal(listRows(cwd)[0].acting, true);
  });
});

test('runs --list row: routing_blocked and unavailable_vendors come from the run file', async () => {
  await withRun(async ({ cwd, runId }) => {
    const p = runFile(cwd, runId);
    const run = readRun(cwd, runId);
    run.routing_blocked = true;
    run.unavailable_vendors = { codex: 'usage capacity exhausted in this run' };
    writeFileSync(p, JSON.stringify(run, null, 2));
    const row = listRows(cwd)[0];
    assert.equal(row.routing_blocked, true);
    assert.deepEqual(row.unavailable_vendors, { codex: 'usage capacity exhausted in this run' });
  });
});

test('runs --list row: owner, cost_usd and id8/state/running stay, null when absent', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    const row = listRows(cwd)[0];
    assert.equal(row.id8, runId.slice(0, 8));
    assert.equal(row.state, 'running');
    assert.equal(row.owner, null);
    assert.equal(row.cost_usd, null);
    assert.equal(row.running, null);
    const p = runFile(cwd, runId);
    const run = readRun(cwd, runId);
    run.cost_usd = 1.25;
    writeFileSync(p, JSON.stringify(run, null, 2));
    assert.equal(listRows(cwd)[0].cost_usd, 1.25);
  });
});

test('runs --show returns the same row as runs --list', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritique(c, cwd, runId);
    const listed = listRows(cwd)[0];
    const shown = readout(['--show', runFile(cwd, runId), '--json']);
    assert.equal(shown.status, 0, shown.stderr);
    const { age_ms: a, ...rest } = JSON.parse(shown.stdout);
    const { age_ms: b, ...want } = listed;
    assert.deepEqual(rest, want);
  });
});

test('runs --show reads a teams-engine run file on a .teams_output/broker/runs path, owner/cost_usd/last_step null', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'broker-show-'));
  try {
    const runs = join(dir, '.teams_output', 'broker', 'runs');
    mkdirSync(runs, { recursive: true });
    const file = join(runs, 'feedbeef-0000.json');
    writeFileSync(file, JSON.stringify({
      run_id: 'feedbeef-0000', request: 'teams node', created_at: 1000,
      nodes: [{ node_id: 'plan', stage: 'plan', deps: [], state: 'running' }],
    }));
    const before = readFileSync(file, 'utf8');
    const out = readout(['--show', file, '--json']);
    assert.equal(out.status, 0, out.stderr);
    const row = JSON.parse(out.stdout);
    assert.equal(row.file, file);
    assert.equal(row.owner, null);
    assert.equal(row.cost_usd, null);
    assert.equal(row.last_step, null);
    assert.equal(row.nodes[0].last_step, null);
    assert.equal(row.acting, true);
    assert.equal(readFileSync(file, 'utf8'), before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('runs --show with a missing or bad path: non-zero, one stderr line, empty stdout, nothing written', async () => {
  await withRun(async ({ cwd, runId }) => {
    const before = dirSnapshot(cwd);
    const bad = join(cwd, 'bad.json');
    writeFileSync(bad, '{not json');
    for (const path of [join(cwd, 'nope.json'), bad]) {
      const out = readout(['--show', path, '--json']);
      assert.notEqual(out.status, 0);
      assert.equal(out.stdout, '');
      assert.equal(out.stderr.trim().split('\n').filter(Boolean).length, 1, out.stderr);
    }
    const noarg = readout(['--show']);
    assert.notEqual(noarg.status, 0);
    assert.equal(noarg.stdout, '');
    assert.deepEqual(dirSnapshot(cwd), before, 'runs --show wrote the run dir');
  });
});

test('runs usage line names both --list and --show', async () => {
  const out = readout([]);
  assert.equal(out.status, 2);
  assert.match(out.stderr, /--list/);
  assert.match(out.stderr, /--show/);
});

test('runs --list skips a run file whose name does not match its run_id, and still lists the others', async () => {
  await withRun(async ({ cwd, runId }) => {
    writeFileSync(join(dirname(runFile(cwd, runId)), 'bbbb2222.json'), readFileSync(runFile(cwd, runId), 'utf8').replace(runId, 'aaaa1111-0000-0000-0000-000000000000'));
    const out = readout(['--list', '--json', '--cwd', cwd]);
    assert.equal(out.status, 0, out.stderr);
    assert.deepEqual(JSON.parse(out.stdout).map((r) => r.run_id), [runId]);
  });
});

test('runRow: the [teams-task <id>] prefix is not part of the request title; other brackets stay', () => {
  const row = (request) => runRow({ run_id: 'r1', request, nodes: [] }, { file: '/f', mtimeMs: 1000, now: 1000 }).request;
  assert.equal(row('[teams-task 97f05d73-860c-4538-8203-e9a0f925b366] Add a line\nmore'), 'Add a line');
  assert.equal(row('[fix] keep this'), '[fix] keep this');
});

// ---------- critique rounds with severity (card 48, F1) ----------
// A critique:N node that recorded a result is a round; every problem carries blocker|major|minor|nit;
// max_critique_rounds (default 2, apart from max_retries) ends the critiquing, not the run.

const sub = (c, cwd, runId, node_id, payload) => c.call('graph_submit', { run_id: runId, cwd, node_id, payload });
const statusOf = (c, cwd, runId) => c.call('graph_status', { run_id: runId, cwd });
const toSpec = async (c, cwd, runId, spec = SPEC) => {
  await sub(c, cwd, runId, 'plan', ok({ handoff: 'p' }));
  await sub(c, cwd, runId, 'setgoal', ok({ spec, handoff: 's' }));
};
const briefOf = async (c, cwd, runId, nodeId) => {
  const nx = await c.call('graph_next', { run_id: runId, cwd });
  return readFileSync(nx.ready.find((n) => n.node_id === nodeId).briefing_path, 'utf8');
};
const SEV_KEYS = ['blocker', 'major', 'minor', 'nit'];

test('a fresh run has one critique node, a cap of 2, no rounds and four zero counts', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    const st = await statusOf(c, cwd, runId);
    assert.deepEqual(st.nodes.filter((n) => n.stage === 'critique').map((n) => n.node_id), ['critique']);
    assert.equal(st.max_critique_rounds, 2);
    assert.deepEqual(Object.keys(st.severity), SEV_KEYS);
    assert.deepEqual(Object.values(st.severity), [0, 0, 0, 0]);
    assert.deepEqual(st.rounds, []);
    assert.equal(st.goal_gate, null);
  });
});

test('a rejected-then-accepted critique is two rounds with their severities, in the harness key order', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await toSpec(c, cwd, runId);
    await sub(c, cwd, runId, 'critique', ok({ sound: false, problems: [{ severity: 'blocker', text: 'AC-1 cannot be checked' }, 'Nit: wording'] }));
    assert.equal((await c.call('graph_retry', { run_id: runId, cwd })).retried, true);
    await sub(c, cwd, runId, 'setgoal:2', ok({ spec: SPEC }));
    await sub(c, cwd, runId, 'critique:2', ok({ sound: true, problems: [{ severity: 'minor', text: 'a check to add' }] }));

    const st = await statusOf(c, cwd, runId);
    assert.equal(st.rounds.length, 2);
    assert.deepEqual(st.rounds[0], {
      round: 1, file: 'critique', sound: false,
      problems: [{ severity: 'blocker', text: 'AC-1 cannot be checked' }, { severity: 'nit', text: 'Nit: wording' }],
    });
    assert.deepEqual(st.rounds[1], { round: 2, file: 'critique:2', sound: true, problems: [{ severity: 'minor', text: 'a check to add' }] });
    assert.deepEqual(st.severity, { blocker: 1, major: 0, minor: 1, nit: 1 });
    assert.deepEqual(Object.keys(st.severity), SEV_KEYS);
    assert.deepEqual(Object.keys(st.rounds[0]), ['round', 'file', 'sound', 'problems']);
    const keys = Object.keys(st);
    assert.deepEqual(keys.slice(keys.indexOf('max_critique_rounds'), keys.indexOf('max_critique_rounds') + 3), ['max_critique_rounds', 'severity', 'rounds']);
    assert.equal(st.nodes.find((n) => n.node_id === 'critique').state, 'skipped', 'round 1 was retired, and is still listed');
  });
});

test('problem severity is normalised the harness way: field, prefix, unknown value, object keys', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await toSpec(c, cwd, runId);
    await sub(c, cwd, runId, 'critique', ok({ sound: false, problems: [
      { severity: ' Major ', text: 't' },
      'Nit: reword the title', '[minor] m', 'Blocker - b', 'plain words',
      { severity: 'high', text: 'h' },
      { text: 'Nit: from an object' },
      { problem: 'p' }, { description: 'd' }, { reason: 'r' }, { text: 'T', problem: 'P' },
    ] }));
    const got = (await statusOf(c, cwd, runId)).rounds[0].problems;
    assert.deepEqual(got, [
      { severity: 'major', text: 't' },
      { severity: 'nit', text: 'Nit: reword the title' },
      { severity: 'minor', text: '[minor] m' },
      { severity: 'blocker', text: 'Blocker - b' },
      { severity: 'major', text: 'plain words' },
      { severity: 'major', text: 'h' },
      { severity: 'nit', text: 'Nit: from an object' },
      { severity: 'major', text: 'p' }, { severity: 'major', text: 'd' }, { severity: 'major', text: 'r' }, { severity: 'major', text: 'T' },
    ]);
    for (const p of got) assert.deepEqual(Object.keys(p), ['severity', 'text']);
  });
});

test('problems that are not an array read as [] and do not fail the node; a missing sound reads null', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await toSpec(c, cwd, runId);
    const v = await sub(c, cwd, runId, 'critique', ok({ sound: true, problems: 'not a list' }));
    assert.equal(v.state, 'done');
    assert.deepEqual((await statusOf(c, cwd, runId)).rounds[0].problems, []);
  });
  await withRun(async ({ c, cwd, runId }) => {
    await toSpec(c, cwd, runId);
    const v = await sub(c, cwd, runId, 'critique', ok({ problems: ['x'] }));
    assert.equal(v.state, 'failed', 'a critique with no verdict still fails');
    assert.equal((await statusOf(c, cwd, runId)).rounds[0].sound, null);
  });
});

test('a critique node that never recorded a submission is not a round', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await toSpec(c, cwd, runId);
    assert.deepEqual((await statusOf(c, cwd, runId)).rounds, [], 'pending');
    await sub(c, cwd, runId, 'critique', ok({ sound: false, problems: ['x'] }));
    await c.call('graph_retry', { run_id: runId, cwd });
    let st = await statusOf(c, cwd, runId);
    assert.equal(st.nodes.some((n) => n.node_id === 'critique:2'), true);
    assert.deepEqual(st.rounds.map((r) => r.file), ['critique'], 'critique:2 is pending');
    forceRunning(cwd, runId, 'setgoal:2', 1000);
    st = await statusOf(c, cwd, runId);
    assert.deepEqual(st.rounds.map((r) => r.file), ['critique']);
    assert.deepEqual(Object.values(st.severity).reduce((a, b) => a + b, 0), 1);
  });
});

test('a stated blocker or major forces sound:false; minor, nit and an unstated severity do not', async () => {
  const verdictOf = async (payload) => {
    let out;
    await withRun(async ({ c, cwd, runId }) => {
      await toSpec(c, cwd, runId);
      out = { v: await sub(c, cwd, runId, 'critique', ok(payload)), run: readRun(cwd, runId) };
    });
    return out;
  };
  const major = await verdictOf({ sound: true, problems: [{ severity: 'major', text: 'the dep graph is fake' }] });
  assert.equal(major.v.state, 'failed');
  assert.equal(major.v.sound, false, 'the verdict returned to the caller agrees');
  assert.match(major.v.reason, /the dep graph is fake/, 'the reason names the problem even with blocking empty');
  assert.equal(major.run.nodes.find((n) => n.node_id === 'critique').result.sound, false);

  const prefixed = await verdictOf({ sound: true, problems: ['[blocker] no way to verify AC-2'] });
  assert.equal(prefixed.v.state, 'failed');
  assert.match(prefixed.v.reason, /no way to verify AC-2/);

  const advice = await verdictOf({ sound: true, problems: [{ severity: 'minor', text: 'add a check' }, 'Nit: wording'] });
  assert.equal(advice.v.state, 'done');
  assert.equal(advice.v.sound, true);
  assert.equal(advice.run.nodes.find((n) => n.node_id === 'critique').result.problems.length, 2, 'the problems are kept');

  const unstated = await verdictOf({ sound: true, problems: ['vague, but I did not say how bad'] });
  assert.equal(unstated.v.state, 'done', 'only a severity the critic stated forces the verdict');

  const withBlocking = await verdictOf({ sound: false, blocking: ['cannot run'], problems: [{ severity: 'nit', text: 'n' }] });
  assert.deepEqual(withBlocking.run.nodes.find((n) => n.node_id === 'critique').result.blocking, ['cannot run'], 'blocking is its own list, untouched');
});

test('the spec-retry feedback and the gaps print each problem as severity and text, never [object Object]', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await toSpec(c, cwd, runId);
    await sub(c, cwd, runId, 'critique', ok({ sound: false, blocking: ['plain blocking'], problems: [{ severity: 'blocker', text: 'AC-1 is vague' }, 'Nit: wording'] }));
    await c.call('graph_retry', { run_id: runId, cwd });
    const brief = await briefOf(c, cwd, runId, 'setgoal:2');
    assert.match(brief, /plain blocking/);
    assert.match(brief, /\[blocker\] AC-1 is vague/);
    assert.match(brief, /\[nit\] Nit: wording/);
    assert.doesNotMatch(brief, /\[object Object\]/);
  });
});

test('max_critique_rounds: 2 unless given as an integer of at least 1', async () => {
  for (const [given, want] of [[undefined, 2], [3, 3], [1, 1], [0, 2], [-1, 2], [1.5, 2], ['3', 2], [null, 2]]) {
    await withRun(async ({ c, cwd, runId }) => {
      assert.equal((await statusOf(c, cwd, runId)).max_critique_rounds, want, `given ${JSON.stringify(given)}`);
    }, given === undefined ? {} : { max_critique_rounds: given });
  }
});

test('at the cap a rejected critique is settled: no critique:3, the subgoals implement, the unmet problems ride in the briefings', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await toSpec(c, cwd, runId);
    await sub(c, cwd, runId, 'critique', ok({ sound: false, problems: [{ severity: 'major', text: 'round one flaw' }] }));
    assert.equal((await c.call('graph_retry', { run_id: runId, cwd })).retried, true, 'below the cap a spec retry is the next round');
    await sub(c, cwd, runId, 'setgoal:2', ok({ spec: SPEC }));
    const v = await sub(c, cwd, runId, 'critique:2', ok({
      sound: false, blocking: ['no way to verify AC-1'],
      problems: [{ severity: 'blocker', text: 'AC-1 is unfalsifiable' }, { severity: 'nit', text: 'reword the title' }],
    }));
    assert.equal(v.state, 'done', 'settled so its dependants can run');
    assert.equal(v.sound, false, 'the verdict still says rejected');
    assert.equal(v.stage_ok, true);

    const st = await statusOf(c, cwd, runId);
    assert.deepEqual(st.nodes.filter((n) => /^(critique|setgoal):3/.test(n.node_id)), []);
    assert.deepEqual(st.rounds.map((r) => [r.round, r.sound]), [[1, false], [2, false]]);
    const nx = await c.call('graph_next', { run_id: runId, cwd });
    assert.equal(nx.state, 'running');
    assert.deepEqual(nx.ready.map((n) => n.node_id), ['implement:U1:2']);
    const brief = readFileSync(nx.ready[0].briefing_path, 'utf8');
    assert.match(brief, /\[blocker\] AC-1 is unfalsifiable/);
    assert.match(brief, /\[nit\] reword the title/);
    assert.match(brief, /no way to verify AC-1/);
    assert.match(brief, /UNMET/);

    const again = await c.call('graph_retry', { run_id: runId, cwd });
    assert.equal(again.retried, false);
    assert.match(again.reason, /round limit/);
    assert.deepEqual(again.unreachable, []);
    assert.deepEqual((await statusOf(c, cwd, runId)).nodes.map((n) => n.node_id), st.nodes.map((n) => n.node_id), 'a further retry creates nothing');

    // the report is briefed with them too
    await passSubgoal(c, cwd, runId, 'U1', 2);
    await passSubgoal(c, cwd, runId, 'U2', 2);
    await sub(c, cwd, runId, 'gate:goal:2', ok({ accept: true, match_pct: 95 }));
    assert.match(await briefOf(c, cwd, runId, 'report:2'), /\[blocker\] AC-1 is unfalsifiable/);
  });
});

test('a cap of 1: the first rejection goes on to implement with no spec retry offered', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await toSpec(c, cwd, runId);
    const v = await sub(c, cwd, runId, 'critique', ok({ sound: false, problems: [{ severity: 'blocker', text: 'b' }] }));
    assert.equal(v.state, 'done');
    const st = await statusOf(c, cwd, runId);
    assert.equal(st.rounds.length, 1);
    assert.equal(st.nodes.some((n) => n.node_id === 'critique:2'), false);
    assert.deepEqual((await c.call('graph_next', { run_id: runId, cwd })).ready.map((n) => n.node_id), ['implement:U1:1']);
    const r = await c.call('graph_retry', { run_id: runId, cwd });
    assert.equal(r.retried, false);
    assert.match(r.reason, /round limit/);
  }, { max_critique_rounds: 1 });
});

test('the retry budget still bounds on top of the cap, and an accepted round 1 means one round', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await toSpec(c, cwd, runId);
    await sub(c, cwd, runId, 'critique', ok({ sound: false, problems: ['x'] }));
    await c.call('graph_retry', { run_id: runId, cwd });
    await sub(c, cwd, runId, 'setgoal:2', ok({ spec: SPEC }));
    await sub(c, cwd, runId, 'critique:2', ok({ sound: false, problems: ['y'] }));
    const r = await c.call('graph_retry', { run_id: runId, cwd });
    assert.equal(r.retried, false);
    assert.equal(r.reason, 'retry budget exhausted');
    assert.ok(r.unreachable.includes('implement:U1:2'));
  }, { max_retries: 1, max_critique_rounds: 5 });
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritique(c, cwd, runId);
    const st = await statusOf(c, cwd, runId);
    assert.equal(st.rounds.length, 1);
    assert.equal(st.nodes.some((n) => n.node_id === 'critique:2'), false);
  });
});

test('an accepted critique carries its minor problems to the implement node as advice', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await toSpec(c, cwd, runId);
    await sub(c, cwd, runId, 'critique', ok({ sound: true, problems: [{ severity: 'minor', text: 'tighten the scope note' }] }));
    const brief = await briefOf(c, cwd, runId, 'implement:U1:1');
    assert.match(brief, /\[minor\] tighten the scope note/);
    assert.match(brief, /advice/);
    assert.doesNotMatch(brief, /UNMET/);
  });
});

test('the critique prompt asks for severity, states the rule, and says which round of how many', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await sub(c, cwd, runId, 'plan', ok({ handoff: 'p' }));
    await sub(c, cwd, runId, 'setgoal', ok({ spec: SPEC }));
    const one = await briefOf(c, cwd, runId, 'critique');
    assert.match(one, /"severity": "blocker\|major\|minor\|nit"/);
    for (const word of SEV_KEYS) assert.match(one, new RegExp(`\\b${word}\\b`));
    assert.match(one, /A blocker or major problem makes sound false; a minor or nit never does/);
    assert.match(one, /critique round 1 of 3/);
    assert.match(one, /a rejected spec still goes on to implement/);
    assert.match(one, /A spec you would merely improve is not a spec you should reject/);
    assert.match(one, /unbounded refutation always finds something/i);
    await sub(c, cwd, runId, 'critique', ok({ sound: false, problems: ['x'] }));
    await c.call('graph_retry', { run_id: runId, cwd });
    await sub(c, cwd, runId, 'setgoal:2', ok({ spec: SPEC }));
    assert.match(await briefOf(c, cwd, runId, 'critique:2'), /critique round 2 of 3/);
  }, { max_critique_rounds: 3 });
});

test('graph_status without run_id is unchanged by critique rounds and the goal gate', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await throughCritique(c, cwd, runId);
    const overview = await c.call('graph_status', { cwd });
    assert.deepEqual(Object.keys(overview), ['cwds', 'runs']);
    for (const k of ['rounds', 'severity', 'max_critique_rounds', 'goal_gate']) assert.equal(k in overview.runs[0], false, k);
  });
});

test('runs --list and --show read now.round 2 while critique:2 runs', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await toSpec(c, cwd, runId);
    await sub(c, cwd, runId, 'critique', ok({ sound: false, problems: ['x'] }));
    await c.call('graph_retry', { run_id: runId, cwd });
    await sub(c, cwd, runId, 'setgoal:2', ok({ spec: SPEC }));
    forceRunning(cwd, runId, 'critique:2', 1000);
    assert.equal(listRows(cwd)[0].now.round, 2);
    const shown = readout(['--show', runFile(cwd, runId), '--json']);
    assert.equal(JSON.parse(shown.stdout).now.round, 2);
    assert.equal(JSON.parse(shown.stdout).now.stage, 'critique:2');
  });
});

// ---------- the run list order (store.mjs orderRows) ----------

test('runs --list --json: waits on you first, then the newest failure, then the newest change', async () => {
  const cwd = repo();
  const c = await new Client().init();
  try {
    const plain = await openRun(c, cwd);
    const failed = await openRun(c, cwd);
    const waiting = await openRun(c, cwd);
    const older = await openRun(c, cwd);
    const edit = (id, fn, agoMs) => {
      const run = readRun(cwd, id);
      fn(run);
      writeFileSync(runFile(cwd, id), JSON.stringify(run, null, 2));
      const t = new Date(Date.now() - agoMs);
      utimesSync(runFile(cwd, id), t, t);
    };
    edit(plain, () => {}, 1000);
    edit(failed, (r) => { const n = r.nodes.find((x) => x.node_id === 'plan'); n.state = 'failed'; n.finished_at = Date.now() - 5000; }, 2 * HOUR_MS);
    edit(waiting, (r) => { r.routing_blocked = true; }, 3 * HOUR_MS);
    edit(older, () => {}, 30 * 60 * 1000);
    const rows = JSON.parse(spawnSync('node', [BROKER, 'runs', '--list', '--json', '--cwd', cwd], { encoding: 'utf8' }).stdout);
    assert.deepEqual(rows.map((r) => r.run_id), [waiting, failed, plain, older]);
    assert.ok(rows[0].now.waiting, 'the first row is the one that waits on you');
  } finally { c.close(); rmSync(cwd, { recursive: true, force: true }); }
});
const HOUR_MS = 60 * 60 * 1000;

// ---------- the goal gate verdict on graph_status (card 48, F3) ----------

async function toGoalGate(c, cwd, runId) {
  await throughCritiqueWith(c, cwd, runId, INDEPENDENT);
  await passSubgoal(c, cwd, runId, 'U1');
  await passSubgoal(c, cwd, runId, 'U2');
}

test('goal_gate is null until gate:goal has a result, then {node_id, accept, match_pct, gaps, pass, critique}', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    assert.equal((await statusOf(c, cwd, runId)).goal_gate, null, 'before the spec');
    await toGoalGate(c, cwd, runId);
    assert.equal((await statusOf(c, cwd, runId)).goal_gate, null, 'the subgoal gates passed but the goal gate has not run');
    await sub(c, cwd, runId, 'gate:goal:1', ok({ accept: true, match_pct: 92, gaps: [] }));
    const st = await statusOf(c, cwd, runId);
    assert.deepEqual(Object.keys(st.goal_gate), ['node_id', 'accept', 'match_pct', 'gaps', 'pass', 'critique']);
    assert.deepEqual({ ...st.goal_gate, critique: undefined }, { node_id: 'gate:goal:1', accept: true, match_pct: 92, gaps: [], pass: true, critique: undefined });
    assert.deepEqual(st.goal_gate.critique, { max_critique_rounds: st.max_critique_rounds, severity: st.severity, rounds: st.rounds },
      'the critique inside goal_gate is the rounds view itself');
  });
});

test('goal_gate.pass needs accept===true and match_pct>=90, and a failed gate carries its gaps', async () => {
  const gateWith = async (payload) => {
    let gg;
    await withRun(async ({ c, cwd, runId }) => {
      await toGoalGate(c, cwd, runId);
      await sub(c, cwd, runId, 'gate:goal:1', ok(payload));
      gg = (await statusOf(c, cwd, runId)).goal_gate;
    });
    return gg;
  };
  assert.equal((await gateWith({ accept: true, match_pct: 90 })).pass, true);
  assert.equal((await gateWith({ accept: true, match_pct: 85 })).pass, false);
  assert.equal((await gateWith({ accept: false, match_pct: 95 })).pass, false);
  assert.equal((await gateWith({ accept: true })).pass, false, 'no match_pct is no pass');
  const failed = await gateWith({ accept: false, match_pct: 40, gaps: ['U2 never wired to U1'] });
  assert.equal(failed.pass, false);
  assert.deepEqual(failed.gaps, ['U2 never wired to U1']);
  assert.equal(failed.accept, false);
});

test('goal_gate is the gate:goal node, not a subgoal gate, even though the subgoal gates passed at 95', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await toGoalGate(c, cwd, runId);
    await sub(c, cwd, runId, 'gate:goal:1', ok({ accept: false, match_pct: 55, gaps: ['g'] }));
    const gg = (await statusOf(c, cwd, runId)).goal_gate;
    assert.equal(gg.node_id, 'gate:goal:1');
    assert.equal(gg.match_pct, 55);
  });
});

test('goal_gate.critique shows two rounds when the critique was rejected then accepted, with a problem lacking severity as the rounds view shows it', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await toSpec(c, cwd, runId, INDEPENDENT);
    await sub(c, cwd, runId, 'critique', ok({ sound: false, problems: [{ severity: 'blocker', text: 'b' }, 'unlabelled'] }));
    await c.call('graph_retry', { run_id: runId, cwd });
    await sub(c, cwd, runId, 'setgoal:2', ok({ spec: INDEPENDENT }));
    await sub(c, cwd, runId, 'critique:2', ok({ sound: true, problems: [{ severity: 'minor', text: 'm' }] }));
    await passSubgoal(c, cwd, runId, 'U1', 2);
    await passSubgoal(c, cwd, runId, 'U2', 2);
    await sub(c, cwd, runId, 'gate:goal:2', ok({ accept: true, match_pct: 95 }));
    const st = await statusOf(c, cwd, runId);
    assert.equal(st.goal_gate.node_id, 'gate:goal:2');
    assert.equal(st.goal_gate.critique.rounds.length, 2);
    assert.deepEqual(st.goal_gate.critique.rounds[0].problems.map((p) => p.severity), ['blocker', 'major']);
    assert.deepEqual(st.goal_gate.critique, { max_critique_rounds: st.max_critique_rounds, severity: st.severity, rounds: st.rounds });
  });
});

test('a run stopped at the round limit shows the limit and the unmet problem; pass follows accept and match_pct alone', async () => {
  await withRun(async ({ c, cwd, runId }) => {
    await toSpec(c, cwd, runId, INDEPENDENT);
    await sub(c, cwd, runId, 'critique', ok({ sound: false, problems: [{ severity: 'blocker', text: 'unmet at the limit' }] }));
    await passSubgoal(c, cwd, runId, 'U1');
    await passSubgoal(c, cwd, runId, 'U2');
    await sub(c, cwd, runId, 'gate:goal:1', ok({ accept: true, match_pct: 96 }));
    const gg = (await statusOf(c, cwd, runId)).goal_gate;
    assert.equal(gg.critique.max_critique_rounds, 1);
    assert.deepEqual(gg.critique.rounds[0], { round: 1, file: 'critique', sound: false, problems: [{ severity: 'blocker', text: 'unmet at the limit' }] });
    assert.equal(gg.pass, true, 'the unmet critique problem does not decide pass');
  }, { max_critique_rounds: 1 });
});

// ---------- Codex availability: the adapter, and the fallback to Claude (card 48, F3) ----------

// A stand-in codex adapter whose detect answer is a file in the run's cwd.
function codexRepo(state, binary = null) {
  const cwd = repo();
  writeFileSync(join(cwd, 'codex-state.json'), JSON.stringify(state));
  const adapter = join(cwd, 'fake-codex-adapter.mjs');
  writeFileSync(adapter, `
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
const a = process.argv.slice(2), get = (k) => a[a.indexOf(k) + 1];
const cwd = get('--cwd');
appendFileSync(join(cwd, 'codex-calls.log'), (a.includes('--detect') ? 'detect' : 'run') + '\\n');
if (a.includes('--detect')) {
  const s = JSON.parse(readFileSync(join(cwd, 'codex-state.json'), 'utf8'));
  writeFileSync(get('--output'), JSON.stringify({ codex: s }));
  process.exit(s.ready ? 0 : 1);
}
process.exit(1);
`);
  mkdirSync(join(cwd, '.claude'), { recursive: true });
  writeFileSync(join(cwd, '.claude', 'broker-vendors.json'), JSON.stringify({
    codex: { command: 'node', args: [adapter], requires_binary: binary, sandboxes: ['read-only', 'workspace-write'], default_sandbox: 'workspace-write' },
  }));
  return { cwd, adapter };
}

// Open an ordered "auto" run whose only candidate is codex, advance by submit to `stage`, and
// return that stage's entry from graph_next.
async function codexNode(c, cwd, stage, extra = {}) {
  const open = await c.call('graph_open', { request: 'r', cwd, vendor: 'auto', candidates: ['codex'], ...extra });
  const runId = open.run_id;
  const find = async (id) => (await c.call('graph_next', { run_id: runId, cwd })).ready.find((n) => n.node_id === id);
  if (stage === 'plan') return { runId, entry: open.ready.find((n) => n.node_id === 'plan') };
  await sub(c, cwd, runId, 'plan', ok({ handoff: 'p' }));
  await sub(c, cwd, runId, 'setgoal', ok({ spec: SPEC }));
  if (stage === 'critique') return { runId, entry: await find('critique') };
  await sub(c, cwd, runId, 'critique', ok({ sound: true }));
  if (stage === 'implement') return { runId, entry: await find('implement:U1:1') };
  await sub(c, cwd, runId, 'implement:U1:1', ok({ changed_files: [dirty(cwd)], handoff: 'h' }));
  return { runId, entry: await find('test:U1:1') };
}

test('auto with codex unreachable (auth 401) on an Implement node: a Claude route with routing.fallback, attempts kept, readable on graph_status and in the run file', async () => {
  const { cwd, adapter } = codexRepo({ ready: false, reachable: false, reason: '401 Unauthorized' });
  const c = await new Client({ CODEX_THREAD_ID: '' }).init();
  try {
    const { runId, entry } = await codexNode(c, cwd, 'implement');
    assert.equal(entry.vendor, 'self', 'degraded off codex');
    assert.equal(entry.fallback.from, 'codex');
    assert.equal(entry.fallback.to, 'claude');
    assert.equal(entry.fallback.reason, '401 Unauthorized', 'the adapter string verbatim');
    assert.equal(entry.fallback.ready, false);
    assert.equal(entry.fallback.reachable, false);
    assert.equal(entry.fallback.adapter, adapter, 'which adapter answered');
    assert.ok(!Number.isNaN(Date.parse(entry.fallback.at)));
    assert.deepEqual(Object.keys(entry.fallback), ['from', 'to', 'reason', 'ready', 'reachable', 'adapter', 'at']);
    assert.deepEqual(entry.attempts, [{ vendor: 'codex', ready: false, reason: '401 Unauthorized' }]);

    const st = await statusOf(c, cwd, runId);
    const node = st.nodes.find((n) => n.node_id === 'implement:U1:1');
    assert.deepEqual(node.routing.fallback, entry.fallback);
    assert.deepEqual(node.routing.attempts, entry.attempts);
    const onDisk = readRun(cwd, runId).nodes.find((n) => n.node_id === 'implement:U1:1');
    assert.deepEqual(onDisk.routing.fallback, entry.fallback);
    assert.deepEqual(onDisk.routing.attempts, entry.attempts, 'attempts[] outlives the route call');
  } finally { c.close(); rmSync(cwd, { recursive: true, force: true }); }
});

for (const [name, state, binary, reasoningFalls] of [
  ['not executable', { ready: false, reachable: false, reason: 'unused' }, 'no-such-binary-for-codex', true],
  ['unreachable (auth)', { ready: false, reachable: false, reason: '401 Unauthorized' }, null, true],
  ['reachable but not ready', { ready: false, reachable: true, reason: 'write probe failed' }, null, false],
]) {
  test(`codex ${name}: Implement and Test fall back to Claude; plan and critique ${reasoningFalls ? 'fall back too' : 'keep Codex'}`, async () => {
    for (const stage of ['implement', 'test', 'plan', 'critique']) {
      const { cwd } = codexRepo(state, binary);
      const c = await new Client({ CODEX_THREAD_ID: '' }).init();
      try {
        const { entry } = await codexNode(c, cwd, stage);
        const execution = stage === 'implement' || stage === 'test';
        if (execution || reasoningFalls) {
          assert.equal(entry.vendor, 'self', `${name} / ${stage}`);
          assert.equal(entry.fallback.to, 'claude');
          assert.ok(entry.fallback.reason, 'a reason is always recorded');
          assert.equal(entry.fallback.ready, false);
        } else {
          assert.equal(entry.vendor, 'codex', `${name} / ${stage}`);
          assert.equal(entry.fallback, undefined);
        }
      } finally { c.close(); rmSync(cwd, { recursive: true, force: true }); }
    }
  });
}

test('codex ready: the node stays on codex, no fallback, the adapter is reported', async () => {
  const { cwd, adapter } = codexRepo({ ready: true, reachable: true, reason: '' });
  const c = await new Client({ CODEX_THREAD_ID: '' }).init();
  try {
    const { entry } = await codexNode(c, cwd, 'implement');
    assert.equal(entry.vendor, 'codex');
    assert.equal(entry.fallback, undefined);
    assert.equal(entry.adapter.path, adapter);
    assert.equal(entry.adapter.source, 'project', 'a project vendor entry wins over the builtin adapter');
  } finally { c.close(); rmSync(cwd, { recursive: true, force: true }); }
});

test('a named codex vendor that is not ready stays vendor-failure, with no fallback record', async () => {
  const { cwd } = codexRepo({ ready: false, reachable: false, reason: '401 Unauthorized' });
  const c = await new Client({ CODEX_THREAD_ID: '' }).init();
  try {
    const open = await c.call('graph_open', { request: 'r', cwd, vendor: 'codex' });
    assert.equal(open.ready[0].vendor, 'vendor-failure');
    assert.match(JSON.stringify(open.ready[0].attempts), /401 Unauthorized/);
    assert.equal(open.ready[0].fallback, undefined);
    assert.equal(open.state, 'blocked');
  } finally { c.close(); rmSync(cwd, { recursive: true, force: true }); }
});

test('a Codex thread never routes to Codex: Claude with the nested-CLI reason, and the adapter is not started', async () => {
  const { cwd } = codexRepo({ ready: true, reachable: true, reason: '' });
  const c = await new Client({ CODEX_THREAD_ID: 'thread-1' }).init();
  try {
    const { entry } = await codexNode(c, cwd, 'implement');
    assert.equal(entry.vendor, 'self');
    assert.equal(entry.fallback.to, 'claude');
    assert.equal(entry.fallback.reason, 'Codex hosts must use native agents; nested Codex CLI is disabled');
    assert.match(JSON.stringify(entry.attempts), /nested Codex CLI is disabled/);
    assert.equal(existsSync(join(cwd, 'codex-calls.log')), false, 'the adapter was never started');
  } finally { c.close(); rmSync(cwd, { recursive: true, force: true }); }
});

// The builtin codex vendor runs harness/engine/codex-exec-adapter.mjs, in place; graph's own
// copy only when the sibling harness/ directory is absent. PATH carries node alone so the real
// codex CLI is never started: the probe stops at "requires codex on PATH".
const NO_CODEX_PATH = dirname(process.execPath);

test('the builtin codex vendor resolves to harness/engine/codex-exec-adapter.mjs, referenced in place', async () => {
  const cwd = repo();
  const c = await new Client({ CODEX_THREAD_ID: '', PATH: NO_CODEX_PATH }).init();
  try {
    const open = await c.call('graph_open', { request: 'r', cwd, vendor: 'auto', candidates: ['codex'] });
    const harness = resolve(dirname(BROKER), '..', '..', 'harness', 'engine', 'codex-exec-adapter.mjs');
    assert.equal(existsSync(harness), true);
    assert.deepEqual(open.ready[0].adapter, { path: harness, source: 'harness', reason: '' });
    assert.equal(open.ready[0].fallback.adapter, harness);
    assert.match(open.ready[0].fallback.reason, /requires codex on PATH/);
  } finally { c.close(); rmSync(cwd, { recursive: true, force: true }); }
});

test('without a sibling harness/ directory the builtin codex vendor falls back to graph/adapters, and says so', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'graph-alone-')));
  const cwd = repo();
  try {
    cpSync(resolve(dirname(BROKER), '..'), join(root, 'graph'), { recursive: true, filter: (src) => !src.includes('node_modules') });
    const c = await new Client({ CODEX_THREAD_ID: '', PATH: NO_CODEX_PATH }, join(root, 'graph', 'mcp', 'broker.mjs')).init();
    try {
      const open = await c.call('graph_open', { request: 'r', cwd, vendor: 'auto', candidates: ['codex'] });
      assert.equal(open.ready[0].adapter.source, 'graph');
      assert.equal(open.ready[0].adapter.path, join(root, 'graph', 'adapters', 'codex-exec-adapter.mjs'));
      assert.match(open.ready[0].adapter.reason, /harness\/engine\/codex-exec-adapter\.mjs not present/);
      assert.equal(open.ready[0].fallback.adapter, open.ready[0].adapter.path);
    } finally { c.close(); }
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});

// ---------- the same shape as the harness engine (fallback-check.mjs --show --json) ----------

test('max_critique_rounds, severity and rounds equal the harness row for the same critique history', async () => {
  const harness = resolve(dirname(BROKER), '..', '..', 'harness', 'engine', 'fallback-check.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'harness-run-'));
  try {
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ max_critique_rounds: 2 }));
    writeFileSync(join(dir, '01-plan.md'), 'plan\n');
    writeFileSync(join(dir, '02-critique.r1.json'), JSON.stringify({ sound: false, problems: [{ severity: 'major', text: 'm1' }, { severity: 'nit', text: 'n1' }] }));
    writeFileSync(join(dir, '02-critique.json'), JSON.stringify({ sound: true, problems: [{ severity: 'minor', text: 'mi' }] }));
    const shown = spawnSync('node', [harness, '--show', dir, '--json'], { encoding: 'utf8' });
    assert.equal(shown.status, 0, shown.stderr);
    const theirs = JSON.parse(shown.stdout);

    await withRun(async ({ c, cwd, runId }) => {
      await toSpec(c, cwd, runId);
      await sub(c, cwd, runId, 'critique', ok({ sound: false, problems: [{ severity: 'major', text: 'm1' }, { severity: 'nit', text: 'n1' }] }));
      await c.call('graph_retry', { run_id: runId, cwd });
      await sub(c, cwd, runId, 'setgoal:2', ok({ spec: SPEC }));
      await sub(c, cwd, runId, 'critique:2', ok({ sound: true, problems: [{ severity: 'minor', text: 'mi' }] }));
      const ours = await statusOf(c, cwd, runId);

      assert.equal(ours.max_critique_rounds, theirs.max_critique_rounds);
      assert.deepEqual(ours.severity, theirs.severity);
      assert.deepEqual(Object.keys(ours.severity), Object.keys(theirs.severity), 'key order');
      assert.deepEqual(ours.rounds.map(({ file, ...r }) => r), theirs.rounds.map(({ file, ...r }) => r));
      assert.deepEqual(Object.keys(ours.rounds[0]), Object.keys(theirs.rounds[0]), 'the file value differs by design (a node id here)');
      const sharedKeys = Object.keys(theirs).filter((k) => ['max_critique_rounds', 'severity', 'rounds'].includes(k));
      assert.deepEqual(Object.keys(ours).filter((k) => sharedKeys.includes(k)), sharedKeys, 'same key order');
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
