// The codex adapter's stage output schemas go to OpenAI's strict structured outputs, which refuse
// the whole request (400 invalid_json_schema) unless every object has additionalProperties:false
// and lists every property in required. code-beta-X2 (2026-09-26): upstream_defects was neither,
// and every codex implement node failed "adapter exit 1" before codex did any work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLAUDE_ADAPTER = join(dirname(fileURLToPath(import.meta.url)), '..', 'adapters', 'claude-exec-adapter.mjs');
const BROKER_SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'mcp', 'broker-tools.mjs');
const ADAPTER = join(dirname(fileURLToPath(import.meta.url)), '..', 'adapters', 'codex-exec-adapter.mjs');

// Every object node strict: additionalProperties false, required === every property key.
function strictViolations(schema, path = '$', out = []) {
  if (!schema || typeof schema !== 'object') return out;
  const types = [].concat(schema.type || []);
  if (types.includes('object') || schema.properties) {
    if (schema.additionalProperties !== false) out.push(`${path}: additionalProperties must be false`);
    const keys = Object.keys(schema.properties || {}).sort();
    const req = [...(schema.required || [])].sort();
    if (JSON.stringify(keys) !== JSON.stringify(req)) out.push(`${path}: required ${JSON.stringify(req)} != properties ${JSON.stringify(keys)}`);
    for (const [k, v] of Object.entries(schema.properties || {})) strictViolations(v, `${path}.${k}`, out);
  }
  if (schema.items) strictViolations(schema.items, `${path}[]`, out);
  return out;
}

function fakeCodex(dir, reply) {
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'codex'), `#!/usr/bin/env node
const fs = require('node:fs');
const a = process.argv.slice(2);
if (a.includes('--version')) { console.log('codex 0.0.0'); process.exit(0); }
const schema = a.includes('--output-schema') ? a[a.indexOf('--output-schema') + 1] : null;
if (schema) fs.copyFileSync(schema, ${JSON.stringify(join(dir, 'seen-schema.json'))});
const out = a[a.indexOf('-o') + 1];
fs.writeFileSync(out, ${JSON.stringify(JSON.stringify(reply))});
process.exit(0);
`);
  chmodSync(join(bin, 'codex'), 0o755);
  return bin;
}

for (const stage of ['implement', 'test']) {
  test(`the ${stage} output schema is valid under strict structured outputs, and a null optional field comes back absent`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-schema-'));
    try {
      spawnSync('git', ['init', '-q'], { cwd: dir });
      const reply = stage === 'implement'
        ? { stage_ok: true, handoff: 'h', changed_files: [], checks: ['c -> ok'], evidence: 'e', upstream_defects: null }
        : { stage_ok: true, verified: true, checks: ['c -> ok'], evidence: 'e', upstream_defects: [{ package: 'P1', title: 't', evidence: null, touches: null }] };
      const bin = fakeCodex(dir, reply);
      writeFileSync(join(dir, 'prompt.md'), 'do it');
      const r = spawnSync('node', [ADAPTER, '--stage', stage, '--cwd', dir, '--prompt-file', join(dir, 'prompt.md'), '--output', join(dir, 'out.json'), '--sandbox', 'danger-full-access'],
        { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
      const schema = JSON.parse(readFileSync(join(dir, 'seen-schema.json'), 'utf8'));
      assert.deepEqual(strictViolations(schema), [], 'schema must pass strict structured outputs');
      const out = JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'));
      assert.ok(out.result, r.stderr + JSON.stringify(out).slice(0, 400));
      if (stage === 'implement') assert.equal('upstream_defects' in out.result, false);
      else assert.deepEqual(out.result.upstream_defects, [{ package: 'P1', title: 't' }]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

// broker.mjs passes --verify to whichever vendor's adapter runs a review/gate dispatch,
// uniformly across vendors (see broker.mjs's `verifies` flag). The claude adapter needs it
// to change its --tools profile; codex has no such flag - its -s sandbox already governs
// writes at the OS level regardless of stage - so this only has to prove the codex adapter
// recognizes the flag instead of calling usage() (exit 2) on an argument it does not know.
test('the adapter accepts --verify as a recognized no-op (broker sends it to every vendor uniformly for review/gate)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-verify-'));
  try {
    spawnSync('git', ['init', '-q'], { cwd: dir });
    const reply = { stage_ok: true, verified: true, checks: ['c -> ok'], evidence: 'e' };
    const bin = fakeCodex(dir, reply);
    writeFileSync(join(dir, 'prompt.md'), 'do it');
    // No --stage: this is exactly how broker.mjs dispatches a reasoning node (review/gate) -
    // unstaged, so review's own shape is not forced through implement/test's strict schema.
    const r = spawnSync('node', [
      ADAPTER, '--cwd', dir, '--prompt-file', join(dir, 'prompt.md'),
      '--output', join(dir, 'out.json'), '--sandbox', 'read-only', '--verify',
    ], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    assert.notEqual(r.status, 2, `--verify must not be treated as an unknown argument: ${r.stderr}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('code-beta-X4: a retry claiming the file its earlier attempt left dirty is carried, not contradicted; a file nobody touched still is', () => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-carry-'));
  try {
    const git = (...a) => spawnSync('git', a, { cwd: dir, encoding: 'utf8' });
    git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
    writeFileSync(join(dir, 'src.mjs'), 'export {};\n');
    writeFileSync(join(dir, 'b.mjs'), 'export {};\n');
    git('add', '.'); git('commit', '-qm', 'stub');
    writeFileSync(join(dir, 'src.mjs'), 'export const a = 1;\n'); // attempt 1's work, uncommitted
    const run = (claim) => {
      const bin = fakeCodex(dir, { stage_ok: true, handoff: 'h', changed_files: claim, checks: ['node --test -> 1 pass'], evidence: 'e', upstream_defects: null });
      // this attempt's own write
      writeFileSync(join(bin, 'codex'), readFileSync(join(bin, 'codex'), 'utf8').replace("process.exit(0);\n`", '').replace(/process\.exit\(0\);\s*$/, `fs.writeFileSync(${JSON.stringify(join(dir, 'b.mjs'))}, 'export const b = ' + Date.now() + ';\\n');\nprocess.exit(0);\n`));
      writeFileSync(join(dir, 'prompt.md'), 'do it');
      spawnSync('node', [ADAPTER, '--stage', 'implement', '--cwd', dir, '--prompt-file', join(dir, 'prompt.md'), '--output', join(dir, 'out.json'), '--sandbox', 'danger-full-access', '--isolated'],
        { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
      return JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'));
    };
    const ok = run(['src.mjs', 'b.mjs (modified)']);
    assert.equal(ok.ok, true, JSON.stringify(ok.result && ok.result.verification_error));
    assert.deepEqual(ok.result.carried_files, ['src.mjs']);
    const ghost = run(['b.mjs', 'ghost.mjs']);
    assert.equal(ghost.ok, false);
    assert.match(ghost.result.verification_error, /ghost\.mjs/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------- flags broker.mjs passes, and the project wiki config ----------

// A fake codex that records its argv and answers a valid implement reply; a fake claude likewise.
function recordingCodex(dir) {
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'codex'), `#!/usr/bin/env node
const fs = require('node:fs');
const a = process.argv.slice(2);
if (a.includes('--version')) { console.log('codex 0.0.0'); process.exit(0); }
fs.writeFileSync(${JSON.stringify(join(dir, 'argv.json'))}, JSON.stringify(a));
fs.writeFileSync(a[a.indexOf('-o') + 1], ${JSON.stringify(JSON.stringify({ stage_ok: true, handoff: 'h', changed_files: [], checks: ['c -> ok'], evidence: 'e', upstream_defects: null }))});
`);
  writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node
console.log(JSON.stringify({ result: '{}' }));
`);
  chmodSync(join(bin, 'codex'), 0o755);
  chmodSync(join(bin, 'claude'), 0o755);
  return bin;
}

// Every flag the adapter-args block of broker.mjs can pass, with whether it takes a value. The test
// below reads the block's own source, so a flag added there without being added here fails it -
// the way 0.47.0 broke (--no-wiki reached codex, which exited 2).
const BROKER_FLAGS = { '--stage': 'implement', '--cwd': 'CWD', '--prompt-file': 'PROMPT', '--events-output': 'EVENTS', '--output': 'OUT',
  '--sandbox': 'read-only', '--verify': null, '--no-wiki': null, '--isolated': null, '--add-dir': 'ADD', '--model': 'm' };

test('every flag the broker adapter-args block can pass is accepted by both adapters (no usage exit, no unknown argument)', () => {
  const src = readFileSync(BROKER_SRC, 'utf8');
  const start = src.indexOf("...(reasoning ? [] : ['--stage'");
  const end = src.indexOf('\n', src.indexOf("if (chosenModel) args.push('--model'", start));
  assert.ok(start > 0 && end > start, 'the broker adapter-args block moved: update this test');
  const seen = new Set(src.slice(start, end).match(/'--[a-z-]+'/g).map((x) => x.slice(1, -1)));
  assert.deepEqual([...seen].filter((f) => !(f in BROKER_FLAGS)), [], 'broker passes a flag this test does not know');
  assert.deepEqual(Object.keys(BROKER_FLAGS).filter((f) => !seen.has(f)), [], 'this test lists a flag the broker no longer passes');

  const dir = mkdtempSync(join(tmpdir(), 'adapter-flags-'));
  try {
    spawnSync('git', ['init', '-q'], { cwd: dir });
    const bin = recordingCodex(dir);
    writeFileSync(join(dir, 'prompt.md'), 'do it');
    const val = (v) => ({ CWD: dir, PROMPT: join(dir, 'prompt.md'), EVENTS: join(dir, 'events.jsonl'), OUT: join(dir, 'out.json'), ADD: dir }[v] || v);
    const full = Object.entries(BROKER_FLAGS).flatMap(([f, v]) => (v === null ? [f] : [f, val(v)]));
    const noStage = full.filter((x, i) => x !== '--stage' && full[i - 1] !== '--stage'); // a reasoning node
    for (const [label, argv] of [['judging staged (test)', full], ['judging reasoning', noStage], ['non-judging', full.filter((x) => !['--no-wiki', '--verify'].includes(x))]]) {
      for (const adapter of [ADAPTER, CLAUDE_ADAPTER]) {
        const r = spawnSync('node', [adapter, ...argv], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TEAMS_WIKI_ROOT: '' } });
        assert.notEqual(r.status, 2, `${label} ${adapter}: ${r.stderr}`);
        assert.doesNotMatch(r.stderr, /usage:|unknown argument/, `${label} ${adapter}`);
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const WIKI_SERVER = join(dirname(fileURLToPath(import.meta.url)), '..', 'mcp', 'server.mjs');
function codexArgv(extra, env, root = 'x') {
  const dir = mkdtempSync(join(tmpdir(), 'codex-wiki-'));
  try {
    spawnSync('git', ['init', '-q'], { cwd: dir });
    const bin = recordingCodex(dir);
    writeFileSync(join(dir, 'prompt.md'), 'do it');
    spawnSync('node', [ADAPTER, '--stage', 'implement', '--cwd', dir, '--prompt-file', join(dir, 'prompt.md'), '--output', join(dir, 'out.json'), '--sandbox', 'danger-full-access', ...extra],
      { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TEAMS_WIKI_ROOT: '', TEAMS_ASK_TASK_ID: undefined, HARNESS_TASKS_DIR: undefined, ...env } });
    return JSON.parse(readFileSync(join(dir, 'argv.json'), 'utf8'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const cOverrides = (argv) => argv.flatMap((x, i) => (argv[i - 1] === '-c' && x.startsWith('mcp_servers.') ? [x] : []));

test('TEAMS_WIKI_ROOT set: codex exec gets exactly two -c pairs (command, args) that parse back to the exact values, awkward root included', () => {
  const root = '/proj/my "quoted" dir\\back';
  const argv = codexArgv([], { TEAMS_WIKI_ROOT: root });
  assert.equal(cOverrides(argv).length, 2);
  const [cmd, args] = cOverrides(argv);
  assert.equal(cmd.slice(0, cmd.indexOf('=')), 'mcp_servers.teams.command');
  assert.equal(JSON.parse(cmd.slice(cmd.indexOf('=') + 1)), process.execPath);
  assert.equal(args.slice(0, args.indexOf('=')), 'mcp_servers.teams.args');
  assert.deepEqual(JSON.parse(args.slice(args.indexOf('=') + 1)), [WIKI_SERVER, '--stage', 'node', '--root', root]);
  assert.ok(isAbsolute(WIKI_SERVER));
  assert.equal(argv[argv.length - 1], 'do it', 'the prompt stays last');
});

// key -> parsed TOML value of every -c override
const teamsConfig = (argv) => Object.fromEntries(cOverrides(argv).map((v) => [v.slice(0, v.indexOf('=')), JSON.parse(v.slice(v.indexOf('=') + 1))]));

test('F3-AC-7: --no-wiki or no TEAMS_WIKI_ROOT keeps the --stage node server and hides wiki_* through its env', () => {
  for (const [label, extra, env, rootArgs] of [
    ['no root', [], {}, []],
    ['--no-wiki', ['--no-wiki'], { TEAMS_WIKI_ROOT: '/proj/main' }, ['--root', '/proj/main']],
  ]) {
    assert.deepEqual(teamsConfig(codexArgv(extra, env)), {
      'mcp_servers.teams.command': process.execPath,
      'mcp_servers.teams.args': [WIKI_SERVER, '--stage', 'node', ...rootArgs],
      'mcp_servers.teams.env.TEAMS_WIKI_OFF': '1',
    }, label);
  }
});

test('F3-AC-7: TEAMS_ASK_TASK_ID and HARNESS_TASKS_DIR (resolved) are forwarded to the server env when set, absent otherwise', () => {
  const forwarded = teamsConfig(codexArgv([], { TEAMS_WIKI_ROOT: '/proj/main', TEAMS_ASK_TASK_ID: 'task "1"', HARNESS_TASKS_DIR: '/abs/x/../tasks' }));
  assert.equal(forwarded['mcp_servers.teams.env.TEAMS_ASK_TASK_ID'], 'task "1"');
  assert.equal(forwarded['mcp_servers.teams.env.HARNESS_TASKS_DIR'], '/abs/tasks');
  assert.equal('mcp_servers.teams.env.TEAMS_WIKI_OFF' in forwarded, false);
  const relative = teamsConfig(codexArgv([], { HARNESS_TASKS_DIR: 'rel-tasks' }))['mcp_servers.teams.env.HARNESS_TASKS_DIR'];
  assert.ok(isAbsolute(relative) && relative.endsWith('/rel-tasks'), relative);
  const absent = Object.keys(teamsConfig(codexArgv([], { TEAMS_WIKI_ROOT: '/proj/main' })));
  assert.deepEqual(absent, ['mcp_servers.teams.command', 'mcp_servers.teams.args']);
});

test('codex exec: the write/smoke probes (--detect) never get the teams server, even with the driver env set', () => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-detect-'));
  try {
    spawnSync('git', ['init', '-q'], { cwd: dir });
    const bin = recordingCodex(dir);
    spawnSync('node', [ADAPTER, '--detect', '--cwd', dir, '--output', join(dir, 'out.json'), '--sandbox', 'danger-full-access'],
      { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TEAMS_WIKI_ROOT: '/proj/main', TEAMS_ASK_TASK_ID: 't', HARNESS_TASKS_DIR: '/t' } });
    const seen = (() => { try { return readFileSync(join(dir, 'argv.json'), 'utf8'); } catch { return '[]'; } })();
    assert.deepEqual(cOverrides(JSON.parse(seen)), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Card 169: a failed Codex probe names its cause line, on both the teams and the harness adapter.
// Fake `codex` under a tmp dir only; the real Codex is never touched.
const HARNESS_ADAPTER = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'harness', 'engine', 'codex-exec-adapter.mjs');
const SMOKE_PROMPT = 'Run the shell command `cat .codex-read-probe-x` and reply with exactly the text it prints. Do not guess.';

// A codex whose `exec` prints `stderr` / `stdout` and exits `status`; `--version` answers.
function fakeFailingCodex(dir, { stderr = '', stdout = '', status = 1 }) {
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'codex'), `#!/usr/bin/env node
const a = process.argv.slice(2);
if (a.includes('--version')) { console.log('codex-cli 0.0.0'); process.exit(0); }
process.stderr.write(${JSON.stringify(stderr)});
process.stdout.write(${JSON.stringify(stdout)});
process.exit(${status});
`);
  chmodSync(join(bin, 'codex'), 0o755);
  return bin;
}

function detectWith(adapter, spec) {
  const dir = mkdtempSync(join(tmpdir(), 'card169-'));
  const savedPath = process.env.PATH;
  try {
    const bin = fakeFailingCodex(dir, spec);
    process.env.PATH = `${bin}:${savedPath}`;
    const out = join(dir, 'report.json');
    spawnSync(process.execPath, [adapter, '--detect', '--cwd', dir, '--output', out],
      { cwd: dir, encoding: 'utf8', env: process.env });
    return JSON.parse(readFileSync(out, 'utf8'));
  } finally { process.env.PATH = savedPath; rmSync(dir, { recursive: true, force: true }); }
}

const BANNER = `OpenAI Codex v0.0.0 (research preview)\n--------\nworkdir: /x\nmodel: gpt\nprovider: openai\napproval: never\nsandbox: read-only\nreasoning effort: none\nsession id: abc\n--------\nuser\n${SMOKE_PROMPT}\n`;

for (const [name, adapter] of [['teams', ADAPTER], ['harness', HARNESS_ADAPTER]]) {
  test(`card169: ${name} adapter names the bwrap line, not the banner, when the sandbox cannot start`, () => {
    const report = detectWith(adapter, { stderr: `${BANNER}Reading additional input from stdin...\nbwrap: loopback: Failed RTM_NEWADDR: Operation not permitted\n` });
    assert.equal(report.codex.reachable, false);
    assert.match(report.codex.reason, /^codex unreachable: bwrap: loopback: Failed RTM_NEWADDR/);
    assert.equal(report.codex.smoke.cause, report.codex.reason.replace(/^codex unreachable: /, ''));
  });

  test(`card169: ${name} adapter names the usage-limit line without ERROR: (curly apostrophe)`, () => {
    const report = detectWith(adapter, { stderr: `${BANNER}ERROR: You’ve hit your usage limit. Upgrade to Pro or try again at Dec 3rd, 2026 2:46 PM.\n` });
    assert.match(report.codex.reason, /hit your usage limit/);
    assert.match(report.codex.reason, /Dec 3rd/);
    assert.doesNotMatch(report.codex.reason, /ERROR:/);
  });

  test(`card169: ${name} adapter with no output and exit 1 says exactly "exit 1"`, () => {
    const report = detectWith(adapter, { status: 1 });
    assert.equal(report.codex.reason, 'codex unreachable: exit 1');
  });

  test(`card169: ${name} adapter skips the echoed prompt, banner and hook line to the 401 line`, () => {
    const report = detectWith(adapter, { stderr: `${BANNER}hook: PostToolUse denied\nERROR: unexpected status 401 Unauthorized: bad key\n` });
    assert.match(report.codex.smoke.cause, /^unexpected status 401 Unauthorized/);
    assert.equal(report.codex.reason, `codex unreachable: ${report.codex.smoke.cause}`);
  });

  test(`card169: ${name} adapter caps a 500-char ERROR line at 300 chars`, () => {
    const report = detectWith(adapter, { stderr: `ERROR: ${'x'.repeat(500)}\n` });
    const n = (report.codex.smoke.cause || '').length;
    assert.ok(n > 0 && n <= 300, String(n));
  });

  test(`card169: ${name} adapter names the missing read token when exit 0 prints nothing`, () => {
    const report = detectWith(adapter, { status: 0 });
    assert.equal(report.codex.reachable, false);
    assert.match(report.codex.reason, /^codex unreachable: .*token/);
  });

  test(`card169: ${name} adapter prefers the bwrap line over an earlier 401 line`, () => {
    const report = detectWith(adapter, { stderr: 'ERROR: unexpected status 401 Unauthorized\nbwrap: loopback: Failed RTM_NEWADDR: Operation not permitted\n' });
    assert.match(report.codex.reason, /^codex unreachable: bwrap: loopback/);
  });

  test(`card169: ${name} adapter takes the last ERROR line of two`, () => {
    const report = detectWith(adapter, { stderr: 'ERROR: first failure\nERROR: second failure\n' });
    assert.equal(report.codex.reason, 'codex unreachable: second failure');
  });

  test(`card169: ${name} adapter names "Not logged in. Run codex login"`, () => {
    const report = detectWith(adapter, { stderr: `${BANNER}Not logged in. Run codex login\n` });
    assert.match(report.codex.reason, /^codex unreachable: Not logged in\. Run codex login/);
  });
}

// Card 169 F1: sandbox-start classification and the fallback re-run. A shim whose read-only and
// workspace-write sandboxes cannot start (bwrap) while danger-full-access works. Teams adapter only.
const BWRAP = 'bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted';

function sandboxShim(dir, { failing = ['read-only', 'workspace-write'], stderr = `${BWRAP}\n` } = {}) {
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'codex'), `#!/usr/bin/env node
const fs = require('node:fs');
const a = process.argv.slice(2);
if (a.includes('--version')) { console.log('codex-cli 0.0.0'); process.exit(0); }
const sb = a[a.indexOf('-s') + 1];
fs.appendFileSync(${JSON.stringify(join(dir, 'calls.log'))}, sb + '\\n');
if (${JSON.stringify(failing)}.includes(sb)) { process.stderr.write(${JSON.stringify(stderr)}); process.exit(1); }
const m = /cat (\\.codex-read-probe-[\\w-]+)/.exec(a[a.length - 1]);
if (m) process.stdout.write(fs.readFileSync(a[a.indexOf('-C') + 1] + '/' + m[1], 'utf8'));
process.exit(0);
`);
  chmodSync(join(bin, 'codex'), 0o755);
  return bin;
}

function detectFallback({ sandbox = 'read-only', fallback, shim } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'card169-fb-'));
  try {
    const bin = sandboxShim(dir, shim);
    const out = join(dir, 'report.json');
    const args = [ADAPTER, '--detect', '--cwd', dir, '--output', out, '--sandbox', sandbox];
    if (fallback !== undefined) args.push('--sandbox-fallback', fallback);
    const r = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    let calls = [];
    try { calls = readFileSync(join(dir, 'calls.log'), 'utf8').split('\n').filter(Boolean); } catch { /* never called */ }
    return { report: JSON.parse(readFileSync(out, 'utf8')).codex, calls, status: r.status };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('card169 F1: bwrap smoke failure is sandbox-start with the verbatim line (AC-1), no fallback list means no re-run (AC-6)', () => {
  const { report, calls } = detectFallback();
  assert.equal(report.failure_class, 'sandbox-start');
  assert.equal(report.cause, BWRAP);
  assert.equal(report.sandbox_ok, null);
  assert.deepEqual(report.sandboxes_tried, [{ sandbox: 'read-only', ok: false, cause: BWRAP }]);
  assert.deepEqual(calls, ['read-only']);
});

test('card169 F1: re-runs under the fallback, stops at the first that works, reachable stays false, no write-ready (AC-5, AC-10, AC-11)', () => {
  const { report, calls } = detectFallback({ fallback: 'workspace-write,danger-full-access' });
  assert.deepEqual(report.sandboxes_tried, [
    { sandbox: 'read-only', ok: false, cause: BWRAP },
    { sandbox: 'workspace-write', ok: false, cause: BWRAP },
    { sandbox: 'danger-full-access', ok: true, cause: null },
  ]);
  assert.equal(report.sandbox_ok, 'danger-full-access');
  assert.equal(report.reachable, false);
  assert.equal(report.ready, false);
  assert.equal(report.failure_class, 'sandbox-start');
  assert.deepEqual(calls, ['read-only', 'workspace-write', 'danger-full-access']);
});

test('card169 F1: first working fallback stops the loop', () => {
  const { report, calls } = detectFallback({ fallback: 'danger-full-access,workspace-write' });
  assert.equal(report.sandbox_ok, 'danger-full-access');
  assert.equal(report.sandboxes_tried.length, 2);
  assert.deepEqual(calls, ['read-only', 'danger-full-access']);
});

test('card169 F1: every fallback failing leaves sandbox_ok null with all attempts listed', () => {
  const { report } = detectFallback({ fallback: 'workspace-write', shim: { failing: ['read-only', 'workspace-write', 'danger-full-access'] } });
  assert.equal(report.sandbox_ok, null);
  assert.equal(report.sandboxes_tried.length, 2);
});

test('card169 F1: a fallback equal to the original sandbox is skipped (AC-13)', () => {
  const { report, calls } = detectFallback({ fallback: 'read-only,danger-full-access' });
  assert.deepEqual(report.sandboxes_tried.map(t => t.sandbox), ['read-only', 'danger-full-access']);
  assert.deepEqual(calls, ['read-only', 'danger-full-access']);
});

test('card169 F1: a working original sandbox is sandbox_ok with one entry, no re-run (AC-7)', () => {
  const { report, calls } = detectFallback({ sandbox: 'danger-full-access', fallback: 'read-only' });
  assert.equal(report.failure_class, null);
  assert.equal(report.cause, null);
  assert.equal(report.sandbox_ok, 'danger-full-access');
  assert.deepEqual(report.sandboxes_tried, [{ sandbox: 'danger-full-access', ok: true, cause: null }]);
  assert.equal(calls.filter(c => c !== 'danger-full-access').length, 0);
});

test('card169 F1: quota beats sandbox-start and does not re-run (AC-2, AC-6)', () => {
  const { report, calls } = detectFallback({ fallback: 'danger-full-access', shim: { stderr: `${BWRAP}\nERROR: You’ve hit your usage limit.\n` } });
  assert.equal(report.failure_class, 'quota');
  assert.equal(report.sandbox_ok, null);
  assert.deepEqual(calls, ['read-only']);
});

test('card169 F1: auth and cli failures are classified, no re-run (AC-3, AC-6)', () => {
  const auth = detectFallback({ fallback: 'danger-full-access', shim: { stderr: 'Not logged in. Run codex login\n' } });
  assert.equal(auth.report.failure_class, 'auth');
  assert.deepEqual(auth.calls, ['read-only']);
  const cli = detectFallback({ fallback: 'danger-full-access', shim: { stderr: 'something odd happened\n' } });
  assert.equal(cli.report.failure_class, 'cli');
  assert.equal(cli.report.sandbox_ok, null);
  assert.deepEqual(cli.calls, ['read-only']);
});

test('card169 F1: a codex whose --version fails is failure_class cli with an empty tried list (AC-3)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'card169-fb-'));
  try {
    const bin = join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'codex'), '#!/usr/bin/env node\nprocess.stderr.write("boom\\n"); process.exit(1);\n');
    chmodSync(join(bin, 'codex'), 0o755);
    const out = join(dir, 'r.json');
    spawnSync(process.execPath, [ADAPTER, '--detect', '--cwd', dir, '--output', out, '--sandbox-fallback', 'danger-full-access'],
      { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    const c = JSON.parse(readFileSync(out, 'utf8')).codex;
    assert.equal(c.failure_class, 'cli');
    assert.match(c.cause, /boom|exit 1/);
    assert.deepEqual(c.sandboxes_tried, []);
    assert.equal(c.sandbox_ok, null);
    assert.equal(c.reachable, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Card 169 F2: codex exec cannot answer an approval, so every exec carries approval_policy="never".
// The shim mimics codex 0.177.4: a sandbox that cannot start shows the bwrap line only when no
// approval can be asked; otherwise the escalation is rejected and the line never appears.
function approvalShim(dir) {
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'codex'), `#!/usr/bin/env node
const fs = require('node:fs');
const a = process.argv.slice(2);
if (a.includes('--version')) { console.log('codex-cli 0.177.4'); process.exit(0); }
fs.appendFileSync(${JSON.stringify(join(dir, 'argvs.jsonl'))}, JSON.stringify(a) + '\\n');
const sb = a[a.indexOf('-s') + 1];
const never = a.some((x, i) => a[i - 1] === '-c' && x === 'approval_policy="never"');
if (sb !== 'danger-full-access') {
  if (never) process.stderr.write(${JSON.stringify(`${BWRAP}\n`)});
  else process.stderr.write('WARNING: This thread is configured to ask a human for approval\\nERROR exec_command failed: CreateProcess { message: "Rejected(\\\\"approval request failed\\\\")" }\\n');
  process.exit(0);
}
const prompt = a[a.length - 1];
const m = /cat (\\.codex-read-probe-[\\w-]+)/.exec(prompt);
if (m) process.stdout.write(fs.readFileSync(a[a.indexOf('-C') + 1] + '/' + m[1], 'utf8'));
const w = /file named (\\S+)/.exec(prompt);
if (w) fs.writeFileSync(a[a.indexOf('-C') + 1] + '/' + w[1], 'PROBE_OK');
if (a.includes('-o')) fs.writeFileSync(a[a.indexOf('-o') + 1], ${JSON.stringify(JSON.stringify({ stage_ok: true, handoff: 'h', changed_files: [], checks: ['c -> ok'], evidence: 'e', upstream_defects: null }))});
process.exit(0);
`);
  chmodSync(join(bin, 'codex'), 0o755);
  return bin;
}

function runApproval(args, { prompt = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'card169-ap-'));
  try {
    spawnSync('git', ['init', '-q'], { cwd: dir });
    const bin = approvalShim(dir);
    if (prompt) writeFileSync(join(dir, 'prompt.md'), 'do it');
    spawnSync(process.execPath, [ADAPTER, ...args.map((x) => (x === 'DIR' ? dir : x === 'PROMPT' ? join(dir, 'prompt.md') : x === 'OUT' ? join(dir, 'report.json') : x))],
      { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TEAMS_WIKI_ROOT: '' } });
    let argvs = [];
    try { argvs = readFileSync(join(dir, 'argvs.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { /* never called */ }
    return { argvs, report: JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('card169 F2: the detect smoke, the detect write probe and an implement run all pass -c approval_policy="never" before the prompt', () => {
  const detect = runApproval(['--detect', '--cwd', 'DIR', '--output', 'OUT', '--sandbox', 'danger-full-access']);
  const stage = runApproval(['--stage', 'implement', '--cwd', 'DIR', '--prompt-file', 'PROMPT', '--output', 'OUT', '--sandbox', 'danger-full-access'], { prompt: true });
  const execs = [...detect.argvs, ...stage.argvs].filter((a) => a[0] === 'exec');
  assert.equal(detect.argvs.length, 2, 'detect runs the smoke and the write probe');
  assert.equal(stage.argvs.length, 1);
  for (const argv of execs) {
    const i = argv.indexOf('-c');
    assert.ok(i >= 0 && i < argv.length - 1, JSON.stringify(argv));
    assert.ok(argv.some((x, j) => x === '-c' && argv[j + 1] === 'approval_policy="never"' && j < argv.length - 2), `pair before the prompt: ${JSON.stringify(argv)}`);
  }
});

test('card169 F2: a sandbox that cannot start is sandbox-start with the bwrap line, and the fallback reaches danger-full-access', () => {
  const { report } = runApproval(['--detect', '--cwd', 'DIR', '--output', 'OUT', '--sandbox', 'read-only', '--sandbox-fallback', 'danger-full-access']);
  assert.equal(report.codex.failure_class, 'sandbox-start');
  assert.equal(report.codex.cause, BWRAP);
  assert.equal(report.codex.sandbox_ok, 'danger-full-access');
});

test('card169 F2: workspace-write without a fallback gives a reason with the bwrap line and no approval wording', () => {
  const { report } = runApproval(['--detect', '--cwd', 'DIR', '--output', 'OUT', '--sandbox', 'workspace-write']);
  assert.ok(report.codex.reason.includes(BWRAP), report.codex.reason);
  assert.doesNotMatch(report.codex.reason, /approval/i);
});

test('card169 F1: an unknown --sandbox-fallback value is a usage error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'card169-fb-'));
  try {
    const bin = sandboxShim(dir);
    const r = spawnSync(process.execPath, [ADAPTER, '--detect', '--cwd', dir, '--output', join(dir, 'r.json'), '--sandbox-fallback', 'bogus'],
      { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    assert.equal(r.status, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
