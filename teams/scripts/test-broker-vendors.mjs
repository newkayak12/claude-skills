#!/usr/bin/env node
// broker-vendors.mjs: the vendor registry, ledger, adapter invocation and readiness probe,
// exercised through the module's own exports (test-broker.mjs covers the same code only through a
// spawned broker).
//
//   node --test teams/scripts/test-broker-vendors.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AUTO_CANDIDATES,
  HARNESS_ROOT,
  brokerDir,
  loadVendors,
  probe,
  probeCache,
  readJson,
  record,
  runAdapter,
  syncOpenNodes,
} from '../mcp/broker-vendors.mjs';

function tmp(fn) {
  const d = mkdtempSync(join(tmpdir(), 'broker-vendors-'));
  const restore = process.env.BROKER_VENDORS;
  delete process.env.BROKER_VENDORS;
  const done = () => {
    if (restore === undefined) delete process.env.BROKER_VENDORS; else process.env.BROKER_VENDORS = restore;
    rmSync(d, { recursive: true, force: true });
  };
  const out = fn(d);
  return out && typeof out.then === 'function' ? out.finally(done) : (done(), out);
}

const node = (src) => ({ command: process.execPath, args: ['-e', src] });

test('AUTO_CANDIDATES names the two builtins, host vendor last, an unknown host changes nothing', () => {
  assert.deepEqual(AUTO_CANDIDATES(undefined), ['claude', 'codex']);
  assert.deepEqual(AUTO_CANDIDATES('claude'), ['codex', 'claude']);
  assert.deepEqual(AUTO_CANDIDATES('codex'), ['claude', 'codex']);
  assert.deepEqual(AUTO_CANDIDATES('gemini'), ['claude', 'codex']);
});

test('loadVendors: builtins point at real adapters; project and env registries layer on top; a malformed one is ignored', () => tmp((d) => {
  const base = loadVendors(d);
  assert.deepEqual(Object.keys(base).sort(), ['claude', 'codex']);
  for (const v of Object.values(base)) assert.ok(existsSync(v.args[0]), `adapter missing: ${v.args[0]}`);
  assert.equal(base.claude.requires_binary, 'claude');
  assert.ok(base.codex.sandboxes.includes('read-only'));

  mkdirSync(join(d, '.claude'));
  writeFileSync(join(d, '.claude', 'broker-vendors.json'), JSON.stringify({ mine: { command: 'x' }, codex: { command: 'override' } }));
  const merged = loadVendors(d);
  assert.equal(merged.mine.command, 'x');
  assert.equal(merged.codex.command, 'override');

  const envFile = join(d, 'env.json');
  writeFileSync(envFile, JSON.stringify({ viaenv: { command: 'y' } }));
  process.env.BROKER_VENDORS = envFile;
  assert.equal(loadVendors(d).viaenv.command, 'y');

  writeFileSync(join(d, '.claude', 'broker-vendors.json'), '{ not json');
  assert.equal(loadVendors(d).mine, undefined, 'a malformed project file adds nothing and breaks nothing');
  assert.equal(loadVendors(d).claude.command, 'node');
}));

test('loadVendors hands out a fresh copy: mutating one result never leaks into the next', () => tmp((d) => {
  loadVendors(d).claude.command = 'tampered';
  assert.equal(loadVendors(d).claude.command, 'node');
}));

test('record appends one timestamped JSON line under HARNESS_ROOT/broker and never throws', () => tmp((d) => {
  assert.equal(HARNESS_ROOT, '.teams_output');
  assert.equal(brokerDir(d), join(d, '.teams_output', 'broker'));
  record(d, { event: 'a', n: 1 });
  record(d, { event: 'b' });
  const lines = readFileSync(join(brokerDir(d), 'ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => l.event), ['a', 'b']);
  assert.equal(typeof lines[0].ts, 'number');
  assert.equal(lines[0].n, 1);

  const asFile = join(d, 'plain-file');
  writeFileSync(asFile, 'x');
  assert.doesNotThrow(() => record(asFile, { event: 'unwritable' }), 'the ledger is evidence, never a dependency');
}));

test('syncOpenNodes snapshots only running nodes, keyed by ticket else node_id', () => tmp((d) => {
  const run = {
    run_id: 'r1', cwd: d,
    nodes: [
      { node_id: 'plan:1', stage: 'plan', state: 'done' },
      { node_id: 'implement:U1:1', stage: 'implement', state: 'running', ticket: 'tk-1', started_at: 111 },
      { node_id: 'test:U1:1', stage: 'test', state: 'running' },
    ],
  };
  syncOpenNodes(run);
  const map = readJson(join(brokerDir(d), 'open-nodes.json'));
  assert.deepEqual(Object.keys(map).sort(), ['test:U1:1', 'tk-1']);
  assert.deepEqual(map['tk-1'], { run_id: 'r1', node_id: 'implement:U1:1', stage: 'implement', cwd: d, opened_at: 111 });
  run.nodes[1].state = 'done';
  run.nodes[2].state = 'done';
  syncOpenNodes(run);
  assert.deepEqual(readJson(join(brokerDir(d), 'open-nodes.json')), {}, 'derived from the graph, so it empties with it');
}));

test('readJson returns the parsed value, or null for a missing or malformed file', () => tmp((d) => {
  writeFileSync(join(d, 'ok.json'), '{"a":1}');
  writeFileSync(join(d, 'bad.json'), '{');
  assert.deepEqual(readJson(join(d, 'ok.json')), { a: 1 });
  assert.equal(readJson(join(d, 'bad.json')), null);
  assert.equal(readJson(join(d, 'absent.json')), null);
}));

test('runAdapter captures stdout, stderr and the exit status, and marks the child as a node (HARNESS_NODE=1)', async () => {
  const r = await runAdapter(node("process.stdout.write('out:' + process.env.HARNESS_NODE); process.stderr.write('err'); process.exit(3)"), [], process.cwd());
  assert.equal(r.status, 3);
  assert.equal(r.stdout, 'out:1');
  assert.equal(r.stderr, 'err');
  assert.equal(r.killed_for, '');
});

test('runAdapter passes vendor args first, then the extra args', async () => {
  const r = await runAdapter(node('process.stdout.write(process.argv.slice(1).join(","))'), ['a', 'b'], process.cwd());
  assert.equal(r.stdout, 'a,b');
});

test('runAdapter kills a child that outlives timeoutMs and says so (killed_for: timeout)', async () => {
  const r = await runAdapter(node('setTimeout(() => {}, 60000)'), [], process.cwd(), { timeoutMs: 150 });
  assert.equal(r.killed_for, 'timeout');
  assert.notEqual(r.status, 0);
});

test('runAdapter hands the caller a cancel; calling it stops the child (killed_for: cancelled)', async () => {
  let cancel;
  const p = runAdapter(node('setTimeout(() => {}, 60000)'), [], process.cwd(), { register: (fn) => { cancel = fn; }, timeoutMs: 60000 });
  assert.equal(typeof cancel, 'function');
  setTimeout(() => cancel(), 100);
  const r = await p;
  assert.equal(r.killed_for, 'cancelled');
});

test('runAdapter reports a command that cannot start as status null with the error, never a rejection', async () => {
  const r = await runAdapter({ command: join(tmpdir(), 'definitely-not-a-command-xyz') }, [], process.cwd());
  assert.equal(r.status, null);
  assert.ok(r.error, 'the spawn error rides along');
});

// probe() refuses a vendor whose args[0] is not a file, so a fake adapter is a real script.
function scriptVendor(d, source) {
  const script = join(d, 'adapter.cjs');
  writeFileSync(script, source);
  return { command: process.execPath, args: [script] };
}
const reportAdapter = (d, report) => scriptVendor(d, `
const a = process.argv; const out = a[a.indexOf('--output') + 1];
require('node:fs').writeFileSync(out, JSON.stringify(${JSON.stringify(report)}));
`);

test('probe: a vendor whose --detect says ready is ready, the answer is cached, and the model keys the cache', () => tmp(async (d) => {
  probeCache.clear();
  const vendor = reportAdapter(d, { ok: true, ready: true, reachable: true });
  const a = await probe('fake', vendor, d, 'workspace-write', 'm1');
  assert.equal(a.ready, true);
  assert.equal(a.reachable, true);
  assert.ok(!a.quota);
  assert.equal(probeCache.size, 1);
  assert.equal(await probe('fake', vendor, d, 'workspace-write', 'm1'), a, 'second ask is the cached object');
  await probe('fake', vendor, d, 'workspace-write', 'm2');
  assert.equal(probeCache.size, 2, 'another model is another route');
  const files = readdirSync(brokerDir(d)).filter((f) => f.startsWith('probe-fake-workspace-write-'));
  assert.equal(files.length, 2, 'each model writes its own probe file (name carries a model hash) under the broker dir');
}));

test('probe: not ready but reachable is reported as exactly that (a reasoning node only needs reachable)', () => tmp(async (d) => {
  probeCache.clear();
  const r = await probe('half', reportAdapter(d, { ok: false, ready: false, reachable: true, reason: 'read-only' }), d, 'read-only');
  assert.equal(r.ready, false);
  assert.equal(r.reachable, true);
  assert.equal(r.reason, 'read-only');
}));

// F3-AC-13: a shorter probe must not shorten the wait. This adapter is slower than any measured
// claude probe (about 6.5s at most) and still well inside the timeout.
test('probe: a slow adapter within the timeout is still ready', () => tmp(async (d) => {
  probeCache.clear();
  const saved = process.env.BROKER_PROBE_TIMEOUT_MS;
  process.env.BROKER_PROBE_TIMEOUT_MS = '60000';
  try {
    const slow = scriptVendor(d, `
const a = process.argv; const out = a[a.indexOf('--output') + 1];
setTimeout(() => require('node:fs').writeFileSync(out, JSON.stringify({ ok: true, ready: true, reachable: true })), 7000);
`);
    const r = await probe('slow', slow, d, 'workspace-write');
    assert.deepEqual([r.ready, r.reachable, r.reason], [true, true, '']);
  } finally {
    if (saved === undefined) delete process.env.BROKER_PROBE_TIMEOUT_MS; else process.env.BROKER_PROBE_TIMEOUT_MS = saved;
  }
}));

test('probe: a vendor with no adapter file, or whose binary is missing, is refused with a named reason', () => tmp(async (d) => {
  probeCache.clear();
  const noAdapter = await probe('ghost', { command: 'node', args: [join(d, 'nope.mjs')] }, d, 'workspace-write');
  assert.deepEqual([noAdapter.ready, noAdapter.reachable], [false, false]);
  assert.match(noAdapter.reason, /vendor "ghost" has no adapter at .*nope\.mjs/);

  const noBinary = await probe('bare', { command: 'node', args: [process.execPath], requires_binary: 'definitely-not-a-binary-xyz' }, d, 'workspace-write');
  assert.equal(noBinary.ready, false);
  assert.match(noBinary.reason, /requires definitely-not-a-binary-xyz on PATH/);
}));

test('probe: a spent usage limit is a quota, not a broken vendor, and its notice is kept in the reason', () => tmp(async (d) => {
  probeCache.clear();
  const r = await probe('spent', reportAdapter(d, { ok: false, ready: false, failure_kind: 'quota', last_message: "You've hit your usage limit. Try again at 5pm" }), d, 'workspace-write');
  assert.equal(r.quota, true);
  assert.equal(r.ready, false);
  assert.match(r.reason, /^usage capacity exhausted at probe: .*usage limit/);
}));

test('probe: an adapter that exits non-zero and writes nothing is not ready, with the exit in the reason', () => tmp(async (d) => {
  probeCache.clear();
  const r = await probe('dead', scriptVendor(d, 'console.error("boom"); process.exit(2)'), d, 'workspace-write');
  assert.equal(r.ready, false);
  assert.match(r.reason, /adapter exit 2: boom/);
}));

// Card 169: probe() runs the real teams adapter against a fake `codex` (tmp dir, PATH restored).
async function probeFakeCodex(stderr) {
  const d = mkdtempSync(join(tmpdir(), 'card169-broker-'));
  const savedPath = process.env.PATH;
  const savedVendors = process.env.BROKER_VENDORS;
  delete process.env.BROKER_VENDORS;
  try {
    const bin = join(d, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'codex'), `#!/usr/bin/env node
if (process.argv.includes('--version')) { console.log('codex-cli 0.0.0'); process.exit(0); }
process.stderr.write(${JSON.stringify(stderr)});
process.exit(1);
`, { mode: 0o755 });
    const cwd = join(d, 'proj');
    mkdirSync(cwd);
    process.env.PATH = `${bin}:${savedPath}`;
    probeCache.clear();
    return await probe('codex', loadVendors(cwd).codex, cwd, 'read-only');
  } finally {
    process.env.PATH = savedPath;
    if (savedVendors === undefined) delete process.env.BROKER_VENDORS; else process.env.BROKER_VENDORS = savedVendors;
    probeCache.clear();
    rmSync(d, { recursive: true, force: true });
  }
}

test('card169: probe() names the bwrap cause for a codex whose sandbox cannot start', async () => {
  const r = await probeFakeCodex('sandbox: read-only\nReading additional input from stdin...\nbwrap: loopback: Failed RTM_NEWADDR: Operation not permitted\n');
  assert.equal(r.reachable, false);
  assert.ok(!r.quota, JSON.stringify(r));
  assert.match(r.reason, /^codex unreachable: bwrap: loopback/);
});

test('card169 guard: probe() reports a usage-limit refusal as quota with the limit line', async () => {
  const r = await probeFakeCodex('ERROR: You’ve hit your usage limit. Try again at Dec 3rd, 2026 2:46 PM.\n');
  assert.equal(r.reachable, false);
  assert.equal(r.quota, true);
  assert.match(r.reason, /^usage capacity exhausted at probe: .*hit your usage limit/);
});

// Card 169 F1 (C1 contract): probe(..., fallbacks) against a codex whose read-only sandbox cannot start.
const BWRAP_LINE = 'bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted';
async function probeBwrapCodex(fn) {
  const d = mkdtempSync(join(tmpdir(), 'card169-fb-broker-'));
  const savedPath = process.env.PATH;
  const savedVendors = process.env.BROKER_VENDORS;
  delete process.env.BROKER_VENDORS;
  try {
    const bin = join(d, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'codex'), `#!/usr/bin/env node
const fs = require('node:fs');
const a = process.argv.slice(2);
if (a.includes('--version')) { console.log('codex-cli 0.0.0'); process.exit(0); }
const sb = a[a.indexOf('-s') + 1];
if (sb !== 'danger-full-access') { process.stderr.write(${JSON.stringify(BWRAP_LINE + '\n')}); process.exit(1); }
const m = /cat (\\.codex-read-probe-[\\w-]+)/.exec(a[a.length - 1]);
if (m) process.stdout.write(fs.readFileSync(a[a.indexOf('-C') + 1] + '/' + m[1], 'utf8'));
`, { mode: 0o755 });
    const cwd = join(d, 'proj');
    mkdirSync(cwd);
    process.env.PATH = `${bin}:${savedPath}`;
    probeCache.clear();
    return await fn(cwd, loadVendors(cwd).codex);
  } finally {
    process.env.PATH = savedPath;
    if (savedVendors === undefined) delete process.env.BROKER_VENDORS; else process.env.BROKER_VENDORS = savedVendors;
    probeCache.clear();
    rmSync(d, { recursive: true, force: true });
  }
}

test('card169 F1: probe() passes the four fields through, sandbox_ok is the fallback, ready stays false (AC-9, AC-10, AC-11)', async () => {
  const r = await probeBwrapCodex((cwd, v) => probe('codex', v, cwd, 'read-only', undefined, ['danger-full-access']));
  assert.equal(r.failure_class, 'sandbox-start');
  assert.equal(r.cause, BWRAP_LINE);
  assert.deepEqual(r.sandboxes_tried, [
    { sandbox: 'read-only', ok: false, cause: BWRAP_LINE },
    { sandbox: 'danger-full-access', ok: true, cause: null },
  ]);
  assert.equal(r.sandbox_ok, 'danger-full-access');
  assert.equal(r.reachable, false);
  assert.equal(r.ready, false);
  assert.ok(!r.quota);
});

test('card169 F1: probe() without a list does not re-run; the list keys the cache and the output filename (AC-8, AC-9)', async () => {
  await probeBwrapCodex(async (cwd, v) => {
    const plain = await probe('codex', v, cwd, 'read-only');
    assert.equal(plain.failure_class, 'sandbox-start');
    assert.equal(plain.sandbox_ok, null);
    assert.equal(plain.sandboxes_tried.length, 1);
    const withList = await probe('codex', v, cwd, 'read-only', undefined, ['danger-full-access']);
    assert.equal(withList.sandbox_ok, 'danger-full-access');
    assert.ok(probeCache.has(['codex', cwd, 'read-only', 'default'].join(' ')));
    assert.ok(probeCache.has(['codex', cwd, 'read-only', 'default'].join(' ') + ' fb:danger-full-access'));
    const outs = readdirSync(brokerDir(cwd)).filter(f => f.startsWith('probe-codex-read-only'));
    assert.equal(outs.length, 2, outs.join(','));
    assert.ok(outs.some(f => /^probe-codex-read-only-fb[0-9a-f]{8}\.json$/.test(f)), outs.join(','));
  });
});

test('card169 F1: probe() early-return branches carry the four fields with defaults and never pass the flag (AC-12)', () => tmp(async (d) => {
  probeCache.clear();
  const r = await probe('ghost', { args: [join(d, 'none.mjs')], requires_binary: 'node' }, d, 'read-only', undefined, ['danger-full-access']);
  assert.equal(r.ready, false);
  assert.equal(r.failure_class, null);
  assert.equal(r.cause, null);
  assert.deepEqual(r.sandboxes_tried, []);
  assert.equal(r.sandbox_ok, null);
  probeCache.clear();
}));
