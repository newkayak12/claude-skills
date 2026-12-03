#!/usr/bin/env node
// taskmanager-harness.mjs owns size S on the development harness and the engine's own scope
// verdict; taskmanager.mjs re-exports its public names unchanged.
//
//   node --test teams/scripts/test-taskmanager-harness.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as facade from '../mcp/taskmanager.mjs';
import * as mod from '../mcp/taskmanager-harness.mjs';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const OWNED = [
  'openHarnessRun', 'scopePathsFromRun', 'ownWritesPath', 'readOwnWrites', 'computeScopeVerdict',
  'terminalBlocked', 'serviceHarnessRun',
];

test('every public name taskmanager-harness.mjs owns is the facade\'s own binding', () => {
  for (const name of OWNED) {
    assert.equal(typeof mod[name], 'function', `${name} is not exported by taskmanager-harness.mjs`);
    assert.equal(facade[name], mod[name], `${name} on the facade is not the module's binding`);
  }
});

test('ownWritesPath puts a run\'s own-writes ledger under the cwd\'s .harness-run/writes', () => {
  assert.equal(mod.ownWritesPath('/w', 'R1'), '/w/.harness-run/writes/R1.jsonl');
});

test('terminalBlocked is null for no run file and for a run that is not blocked', () => {
  assert.equal(mod.terminalBlocked(null), null);
  assert.equal(mod.terminalBlocked({ nodes: [] }), null);
});

test('readOwnWrites is null when the ledger does not exist', () => {
  assert.equal(mod.readOwnWrites('/nonexistent-cwd-for-test', 'R1'), null);
});

// Plugin layouts: A = installed, no graph/ (the E-e72bc9d0 layout); B = dev checkout with graph/mcp/broker.mjs.
function withLayout(kind, fn) {
  const saved = process.env.CLAUDE_PLUGIN_ROOT;
  const tmp = mkdtempSync(join(tmpdir(), 'teams-prompt-layout-'));
  try {
    const teams = kind === 'A' ? join(tmp, 'cache', 'mkt', 'teams', '0.1.0') : join(tmp, 'teams');
    mkdirSync(join(teams, '.claude-plugin'), { recursive: true });
    writeFileSync(join(teams, '.claude-plugin', 'plugin.json'), '{"name":"teams"}');
    if (kind === 'B') {
      mkdirSync(join(tmp, 'graph', '.claude-plugin'), { recursive: true });
      mkdirSync(join(tmp, 'graph', 'mcp'), { recursive: true });
      writeFileSync(join(tmp, 'graph', '.claude-plugin', 'plugin.json'), '{"name":"graph"}');
      writeFileSync(join(tmp, 'graph', 'mcp', 'broker.mjs'), '');
    }
    process.env.CLAUDE_PLUGIN_ROOT = teams;
    return fn();
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_PLUGIN_ROOT; else process.env.CLAUDE_PLUGIN_ROOT = saved;
    rmSync(tmp, { recursive: true, force: true });
  }
}
const promptTask = () => ({ run_id: 'abcdef12-0000-4000-8000-000000000000', request: 'r', harness_run: { cwd: '/w', pointer: '/t/harness-run.json', report_path: '/t/harness-report.md' } });

test('harnessPrompt without the graph MCP tells the driver to take Route 2 now and never to work outside a run', () => withLayout('A', () => {
  for (const opts of [{}, { resume: true }]) {
    const p = mod.harnessPrompt(promptTask(), opts);
    assert.match(p, /not attached to this session/);
    assert.match(p, /take Route 2 now/);
    assert.match(p, /Never do the request's work outside a harness run/);
  }
}));

test('harnessPrompt with the graph MCP keeps Route 1 first and still names Route 2 as binding', () => withLayout('B', () => {
  const p = mod.harnessPrompt(promptTask());
  assert.match(p, /graph_open\(\{request: "\[teams-task /);
  assert.doesNotMatch(p, /not attached to this session/);
  assert.match(p, /Never do the request's work outside a harness run/);
}));
