#!/usr/bin/env node
// codex-exec-adapter - structured Codex provider bridge for Claude harness runs.
//
// Claude remains the orchestrator. Codex is invoked as a bounded external process that
// writes explicit artifacts: an optional JSONL event log plus a final JSON summary.

import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function usage() {
  process.stderr.write(
    'usage: node harness/engine/codex-exec-adapter.mjs ' +
      '[--detect] --cwd DIR --output FILE [--prompt-file FILE] [--events-output FILE] ' +
      '[--stage implement|test] [--add-dir DIR] [--isolated] [--verify] [--no-wiki] ' +
      '[--sandbox read-only|workspace-write|danger-full-access] [--model MODEL]\n',
  );
  process.exit(2);
}

const args = process.argv.slice(2);
const opts = { sandbox: 'workspace-write', addDirs: [] };

for (let i = 0; i < args.length; i++) {
  const key = args[i];
  const val = args[i + 1];
  if (key === '--detect') {
    opts.detect = true;
  } else if (key === '--isolated') {
    // Caller asserts this cwd is a private worktree with exactly one node running
    // in it, which is what makes positive change attribution sound.
    opts.isolated = true;
  } else if (key === '--verify') {
    // review/gate asking to re-run acceptance checks under read-only. Codex has no
    // separate --tools gate the way the claude adapter does - exec always has a shell,
    // and -s read-only already blocks writes at the OS sandbox level (bubblewrap), so a
    // review or gate node here could already run `wc -w` or a validator with no code
    // change. Recognized so broker.mjs can pass it to either vendor uniformly; no-op here.
    opts.verify = true;
  } else if (key === '--no-wiki') {
    // Judging stages never get the project wiki (broker.mjs passes this for every vendor).
    opts.noWiki = true;
  } else if (key === '--cwd') {
    opts.cwd = val;
    i++;
  } else if (key === '--prompt-file') {
    opts.promptFile = val;
    i++;
  } else if (key === '--output') {
    opts.output = val;
    i++;
  } else if (key === '--events-output') {
    opts.eventsOutput = val;
    i++;
  } else if (key === '--stage') {
    opts.stage = val;
    i++;
  } else if (key === '--add-dir') {
    opts.addDirs.push(val);
    i++;
  } else if (key === '--sandbox') {
    opts.sandbox = val;
    i++;
  } else if (key === '--sandbox-fallback') {
    opts.sandboxFallback = String(val || '').split(',').map(s => s.trim()).filter(Boolean);
    i++;
  } else if (key === '--model') {
    opts.model = val;
    i++;
  } else {
    usage();
  }
}

if (!opts.cwd || !opts.output || (!opts.detect && !opts.promptFile)) usage();
if (!['read-only', 'workspace-write', 'danger-full-access'].includes(opts.sandbox)) usage();
if ((opts.sandboxFallback || []).some(s => !['read-only', 'workspace-write', 'danger-full-access'].includes(s))) usage();
if (opts.stage && !['implement', 'test'].includes(opts.stage)) usage();

const cwd = resolve(opts.cwd);

// `codex exec` cannot answer an approval: under the default on-request a failed sandbox is rejected
// as "approval request failed", which hides the bwrap line smokeDiagnosis classifies on.
const NO_APPROVAL = ['-c', 'approval_policy="never"'];

// Every node gets exactly one MCP server, teams (server.mjs --stage node: the bus tools next to
// wiki_*), through -c overrides (value parsed as TOML; JSON.stringify gives valid TOML basic strings
// and a valid inline array). The project wiki: when the engine sets TEAMS_WIKI_ROOT (task.cwd, never
// a worktree) the server is rooted there. Without it, or with --no-wiki (judging stages),
// TEAMS_WIKI_OFF hides wiki_*. The driver env is forwarded by name, since codex is not known to hand
// its own env to an MCP server. The write/smoke probes are separate argv lists and get none of this.
function wikiConfigArgs() {
  if (opts.detect) return [];
  const root = process.env.TEAMS_WIKI_ROOT;
  const server = fileURLToPath(new URL('../mcp/server.mjs', import.meta.url));
  const { TEAMS_ASK_TASK_ID: askTask, HARNESS_TASKS_DIR: tasksDir } = process.env;
  const env = {
    ...(!root || opts.noWiki ? { TEAMS_WIKI_OFF: '1' } : {}),
    ...(askTask ? { TEAMS_ASK_TASK_ID: askTask } : {}),
    ...(tasksDir ? { HARNESS_TASKS_DIR: resolve(tasksDir) } : {}),
  };
  return [
    '-c', `mcp_servers.teams.command=${JSON.stringify(process.execPath)}`,
    '-c', `mcp_servers.teams.args=${JSON.stringify([server, '--stage', 'node', ...(root ? ['--root', root] : [])])}`,
    ...Object.entries(env).flatMap(([name, value]) => ['-c', `mcp_servers.teams.env.${name}=${JSON.stringify(value)}`]),
  ];
}
const outputPath = resolve(opts.output);
const eventsPath = opts.eventsOutput ? resolve(opts.eventsOutput) : null;

// The caller is not required to have created these directories; createWriteStream
// and writeFileSync both fail hard (unhandled 'error' event) if the parent is absent.
mkdirSync(dirname(outputPath), { recursive: true });
if (eventsPath) mkdirSync(dirname(eventsPath), { recursive: true });

// A package's implement/test finding a defect OUTSIDE its own scope, in an upstream package it
// deps on, is reported here rather than failed over (prompts.mjs's UPSTREAM_DEFECT_CONTRACT) -
// optional on both stage schemas below, never required, so an ordinary result with nothing
// upstream to report is unchanged.
//
// OpenAI's structured outputs are strict: every object needs additionalProperties:false and
// EVERY property listed in required - an optional field is spelled as required-but-nullable.
// The first version of this (0.29.0) was neither, and the API refused the whole schema with a
// 400 before codex did anything: code-beta-X2 (2026-09-26) failed every codex implement node
// "adapter exit 1" until the package retries ran out. Nulls are stripped from the result below,
// so callers see the same shape they always did.
const UPSTREAM_DEFECTS_PROPERTY = {
  type: ['array', 'null'],
  items: {
    type: 'object',
    properties: {
      package: { type: 'string' },
      title: { type: 'string' },
      evidence: { type: ['string', 'null'] },
      touches: { type: ['array', 'null'], items: { type: 'string' } },
    },
    required: ['package', 'title', 'evidence', 'touches'],
    additionalProperties: false,
  },
};

// The nullable spellings above, undone: an absent optional field is absent, not null.
function stripNulls(value) {
  if (!value || typeof value !== 'object') return value;
  if (value.upstream_defects === null) delete value.upstream_defects;
  for (const d of Array.isArray(value.upstream_defects) ? value.upstream_defects : []) {
    for (const k of ['evidence', 'touches']) if (d && d[k] === null) delete d[k];
  }
  return value;
}

const STAGE_SCHEMAS = {
  implement: {
    type: 'object',
    properties: {
      stage_ok: { type: 'boolean' },
      handoff: { type: 'string' },
      changed_files: { type: 'array', items: { type: 'string' } },
      checks: { type: 'array', items: { type: 'string' } },
      evidence: { type: 'string' },
      upstream_defects: UPSTREAM_DEFECTS_PROPERTY,
    },
    required: ['stage_ok', 'handoff', 'changed_files', 'checks', 'evidence', 'upstream_defects'],
    additionalProperties: false,
  },
  test: {
    type: 'object',
    properties: {
      stage_ok: { type: 'boolean' },
      verified: { type: 'boolean' },
      checks: { type: 'array', items: { type: 'string' } },
      evidence: { type: 'string' },
      upstream_defects: UPSTREAM_DEFECTS_PROPERTY,
    },
    required: ['stage_ok', 'verified', 'checks', 'evidence', 'upstream_defects'],
    additionalProperties: false,
  },
};

function validStageResult(stage, value) {
  if (!value || typeof value !== 'object' || typeof value.stage_ok !== 'boolean') return false;
  if (!Array.isArray(value.checks) || !value.checks.every((item) => typeof item === 'string')) return false;
  if (typeof value.evidence !== 'string') return false;
  if (stage === 'implement') {
    return typeof value.handoff === 'string' &&
      Array.isArray(value.changed_files) && value.changed_files.every((item) => typeof item === 'string');
  }
  return typeof value.verified === 'boolean';
}

// Ground truth for "did this node actually change anything". A node reporting
// stage_ok=true with changed_files it never wrote is the failure this catches:
// codex can exit 0 after its sandbox blocked every write.
//
// Identity is the file's CONTENT HASH, never its porcelain status code: staging a
// pre-dirty tree (`git add -A`) flips ' M' to 'M ' while writing nothing, and two
// different edits to one file can share the same numstat line counts.
const HASH_CAP = 2000;

function git(args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function repoRoot() {
  const top = git(['rev-parse', '--show-toplevel']);
  return top.status === 0 ? top.stdout.trim() : null;
}

// -z keeps paths raw: without it git C-quotes and octal-escapes anything with a
// space or non-ASCII character, which never matches a claim.
function candidatePaths() {
  let res = git(['status', '--porcelain', '-uall', '--ignored=matching', '-z']);
  if (res.status !== 0) res = git(['status', '--porcelain', '-uall', '-z']);
  if (res.status !== 0) return null;
  const fields = String(res.stdout || '').split('\0');
  const paths = [];
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (!entry || entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    paths.push(entry.slice(3));
    // Rename/copy entries are followed by the source path in its own field.
    if (xy.includes('R') || xy.includes('C')) {
      i++;
      if (fields[i]) paths.push(fields[i]);
    }
  }
  return [...new Set(paths)];
}

function gitSnapshot() {
  const root = repoRoot();
  if (!root) return null; // not a git worktree; verification unavailable
  const paths = candidatePaths();
  if (!paths) return null;
  if (paths.length > HASH_CAP) return { root, degraded: true, paths: new Set(paths) };
  const hashes = new Map();
  for (const rel of paths) {
    try {
      hashes.set(rel, createHash('sha256').update(readFileSync(join(root, rel))).digest('hex'));
    } catch {
      hashes.set(rel, 'ABSENT'); // deleted, or a directory/symlink we cannot read
    }
  }
  return { root, degraded: false, hashes, paths: new Set(paths) };
}

function observedChanges(before, after) {
  if (!before || !after) return null;
  if (before.degraded || after.degraded) {
    const names = new Set([...before.paths, ...after.paths]);
    const changed = [...names].filter((n) => before.paths.has(n) !== after.paths.has(n));
    return { changed: changed.sort(), degraded: true, root: after.root };
  }
  const names = new Set([...before.hashes.keys(), ...after.hashes.keys()]);
  const changed = [];
  for (const name of names) {
    if (before.hashes.get(name) !== after.hashes.get(name)) changed.push(name);
  }
  return { changed: changed.sort(), degraded: false, root: after.root };
}

// Claims arrive however Codex chose to spell them: "./a.js", an absolute path, or
// relative to a --cwd that is a subdirectory. Observed paths are always repo-root
// relative with forward slashes, so normalize claims into that space.
function normalizeClaim(root, claim) {
  // "test/smoke.test.mjs (deleted)": the note is not part of the path (code-sprint-P4).
  const raw = String(claim || '').replace(/\s+\([^)]*\)?.*$/, '').trim();
  if (!raw) return raw;
  const abs = isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw.replace(/^\.\/+/, ''));
  const rel = relative(root, abs);
  if (!rel || rel.startsWith('..')) return raw.replace(/^\.\/+/, '');
  return rel.split(sep).join('/');
}

// Codex's own event log is a second, independent record of what the run did:
// `command_execution` items carry the command and its exit code, `file_change` items
// record writes. A Test node that claims verified=true having executed nothing is the
// exact failure the harness exists to prevent — "do not trust the narrative".
function readEventEvidence() {
  if (!eventsPath) return null;
  let raw = '';
  try {
    raw = readFileSync(eventsPath, 'utf8');
  } catch {
    return null;
  }
  const evidence = { commands_executed: 0, commands_failed: 0, file_changes: 0, commands: [] };
  const seen = new Set();
  for (const line of raw.split('\n')) {
    const text = line.trim();
    if (!text) continue;
    let event;
    try {
      event = JSON.parse(text);
    } catch {
      continue;
    }
    const item = event && event.item;
    if (!item || typeof item !== 'object') continue;
    const kind = item.item_type || item.type;
    // item.started and item.completed both carry the same id; count each item once.
    const id = item.id ? `${kind}:${item.id}` : null;
    if (id && seen.has(id)) {
      if (kind === 'command_execution' && typeof item.exit_code === 'number' && item.exit_code !== 0) {
        evidence.commands_failed++;
      }
      continue;
    }
    if (id) seen.add(id);
    if (kind === 'command_execution') {
      evidence.commands_executed++;
      if (evidence.commands.length < 20) evidence.commands.push(String(item.command || '').slice(0, 200));
      if (typeof item.exit_code === 'number' && item.exit_code !== 0) evidence.commands_failed++;
    } else if (kind === 'file_change') {
      evidence.file_changes++;
    }
  }
  return evidence;
}

function writeReport(report) {
  writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n');
}

function codexVersion() {
  const result = spawnSync('codex', ['--version'], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
  });
  return {
    ok: result.status === 0,
    exit_code: result.status,
    signal: result.signal,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    error: result.error ? String(result.error.message || result.error) : '',
  };
}

// Ground truth for "can Codex actually do Implement work here": ask it to create one
// throwaway file under the sandbox Implement uses, then look at the filesystem ourselves.
// Codex exits 0 even when every write was rejected, so its exit code proves nothing.
function probeWrite() {
  const name = `.codex-write-probe-${randomUUID()}`;
  const target = join(cwd, name);
  let probe;
  try {
    const probeArgs = [
      'exec', '--ephemeral', '-s', opts.sandbox, '-C', cwd,
    ];
    if (opts.model) probeArgs.push('-m', opts.model);
    probeArgs.push(...NO_APPROVAL);
    probeArgs.push(`Create a file named ${name} in the current directory containing exactly: PROBE_OK\nThen stop. Do not modify anything else.`);
    probe = spawnSync('codex', probeArgs, { cwd, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
  } catch (error) {
    return { ok: false, sandbox: opts.sandbox, reason: `write probe could not spawn codex: ${String(error && error.message || error)}` };
  }
  const wrote = existsSync(target);
  if (wrote) { try { rmSync(target, { force: true }); } catch { /* probe cleanup is best-effort */ } }
  const stderr = String(probe.stderr || '');
  const lines = stderr.split('\n').map(l => l.trim()).filter(Boolean);
  const isBanner = l => /^sandbox:/i.test(l) || /could not find bubblewrap on PATH/i.test(l);
  const causes = lines.filter(l => !isBanner(l) && /bwrap:|denied|reject|not permitted|Failed to write|sandbox helper failed/i.test(l));
  const detail = (causes.length ? causes : lines.filter(l => !isBanner(l))).slice(0, 3).join(' | ');
  return {
    ok: wrote,
    sandbox: opts.sandbox,
    exit_code: probe.status,
    file_observed: wrote,
    reason: wrote ? '' :
      `Codex ran under --sandbox ${opts.sandbox} but wrote nothing (exit ${probe.status}). ` +
      `Implement nodes cannot work here. ${detail || String(probe.stdout || '').slice(-200)}`,
  };
}

// The one line that says why a failed smoke failed: skips the echoed prompt, banners and hook
// chatter; a usage-limit line wins (same pattern as capacityNotice in mcp/routing.mjs, inlined
// so the adapter stays import-free), then an ERROR/refusal line. Never empty.
export function smokeCause(probe) {
  return smokeDiagnosis(probe).cause;
}

// smokeCause's line and the class of failure it belongs to, from one pass over the same regexes:
// quota > sandbox-start > auth, anything else is 'cli'.
function smokeDiagnosis(probe) {
  const lines = `${probe.stderr || ''}\n${probe.stdout || ''}`.split('\n').map(l => l.trim()).filter(Boolean);
  const noise = l => /^(sandbox|hook|workdir|model|provider|approval|reasoning[ a-z]*|session id):/i.test(l)
    || /^(user|codex|exec|-{4,}|OpenAI Codex\b.*)$/i.test(l) || /Reading additional input|Run the shell command|could not find bubblewrap/i.test(l);
  const pool = lines.filter(l => !noise(l));
  const usage = /(?:hit your (?:usage )?limit|usage_limit_reached|insufficient_quota|quota (?:exceeded|exhausted)|(?:usage|rate|token|credit) limit (?:has been )?(?:reached|exceeded)|out of (?:credits|tokens)|exceeded your current quota)/i;
  const sandbox = /bwrap:|seatbelt|sandbox-exec|not permitted|permission denied|denied|sandbox (?:failure|error|failed)/i;
  const auth = /\b40[13]\b|unauthorized|not logged in|login/i;
  const clean = l => l.replace(/^\s*ERROR:\s*/i, '').slice(0, 300);
  let line = pool.find(l => usage.test(l));
  if (line) return { failure_class: 'quota', cause: clean(line) };
  line = pool.find(l => sandbox.test(l));
  if (line) return { failure_class: 'sandbox-start', cause: clean(line) };
  line = pool.find(l => auth.test(l));
  if (line) return { failure_class: 'auth', cause: clean(line) };
  line = pool.findLast(l => /^error\b/i.test(l));
  if (line) return { failure_class: 'cli', cause: clean(line) };
  const cause = probe.error ? String(probe.error.message || probe.error).slice(0, 300)
    : probe.signal ? `killed by ${probe.signal}`
    : probe.status ? `exit ${probe.status}`
    : 'exit 0 but the read token never came back';
  return { failure_class: 'cli', cause };
}

function detectCodex() {
  const binary = codexVersion();
  if (!binary.ok) {
    writeReport({
      ok: false,
      cwd,
      codex: {
        available: false,
        ready: false,
        implement: false,
        test: false,
        reason: 'codex CLI is not executable',
        binary,
        reachable: false,
        failure_class: 'cli',
        cause: (binary.error || binary.stderr.trim().split('\n').pop() || (binary.signal ? `killed by ${binary.signal}` : `exit ${binary.exit_code}`)).slice(0, 300),
        sandboxes_tried: [],
        sandbox_ok: null,
      },
    });
    return false;
  }

  // Under the sandbox the stage will actually run with: since the smoke has to run a command,
  // a hardcoded read-only smoke would fail on a host whose read-only sandbox cannot start
  // (Ubuntu 24.04's apparmor_restrict_unprivileged_userns blocks bubblewrap) even when the run
  // opted into danger-full-access - graph's own answer to that host (v1.5.7 / 1.6.0 E2E).
  const runSmoke = (sandbox) => {
  const smokeArgs = [
    'exec',
    '--ephemeral',
    '-s',
    sandbox,
    '-C',
    cwd,
  ];
  if (opts.model) smokeArgs.push('-m', opts.model);
  smokeArgs.push(...NO_APPROVAL);
  // Answering is not enough for a judge either: gate/test/review run commands to read the tree.
  // On a host where the read-only sandbox cannot start (bubblewrap), codex still answered
  // CODEX_READY, was routed every read-only stage, and a gate rejected at 0 because "the sole
  // available filesystem command was blocked" (code-sprint-P1, 2026-09-26). The token below is in
  // a file only a command can read; answering it proves a command ran.
  const tokenName = `.codex-read-probe-${randomUUID()}`;
  const token = `CODEX_READY_${randomUUID().slice(0, 8)}`;
  try { writeFileSync(join(cwd, tokenName), token); } catch { /* unwritable cwd: the smoke fails below */ }
  smokeArgs.push(`Run the shell command \`cat ${tokenName}\` and reply with exactly the text it prints. Do not guess.`);
  const probe = spawnSync('codex', smokeArgs, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
  try { rmSync(join(cwd, tokenName), { force: true }); } catch { /* best effort */ }
  const observed = `${probe.stdout || ''}\n${probe.stderr || ''}`;
  return { probe, observed, token, reachable: probe.status === 0 && observed.includes(token) };
  };

  const { probe, observed, token, reachable } = runSmoke(opts.sandbox);
  const diagnosis = reachable ? { failure_class: null, cause: null } : smokeDiagnosis(probe);
  const failureClass = diagnosis.failure_class;

  // A sandbox that cannot start (bubblewrap) says nothing about the others: re-run the smoke
  // under each listed fallback until one answers. This only tells the caller which sandbox
  // works for a reasoning node; the write probe below still uses the original sandbox.
  const sandboxesTried = [{ sandbox: opts.sandbox, ok: reachable, cause: reachable ? null : diagnosis.cause }];
  let sandboxOk = reachable ? opts.sandbox : null;
  if (failureClass === 'sandbox-start') {
    for (const fb of opts.sandboxFallback || []) {
      if (sandboxesTried.some(t => t.sandbox === fb)) continue;
      const r = runSmoke(fb);
      sandboxesTried.push({ sandbox: fb, ok: r.reachable, cause: r.reachable ? null : smokeCause(r.probe) });
      if (r.reachable) { sandboxOk = fb; break; }
    }
  }

  // The read-only smoke proves the CLI answers; it does NOT prove Codex can write.
  // Implement nodes are useless without writes, and a sandbox that cannot start still
  // exits 0, so probe an actual write under the sandbox Implement will really use.
  const cause = reachable ? '' : diagnosis.cause;
  const write = reachable ? probeWrite() : { ok: false, reason: `codex unreachable: ${cause}`, sandbox: opts.sandbox };
  const ready = reachable && write.ok;

  writeReport({
    ok: ready,
    cwd,
    codex: {
      available: true,
      ready,
      reachable,
      implement: ready,
      test: reachable,
      sandbox: opts.sandbox,
      write_probe: write,
      reason: ready ? '' : (write.reason || 'codex smoke test failed'),
      failure_class: failureClass,
      cause: diagnosis.cause,
      sandboxes_tried: sandboxesTried,
      sandbox_ok: sandboxOk,
      binary,
      smoke: {
        exit_code: probe.status,
        signal: probe.signal,
        matched_ready_token: observed.includes(token),
        stdout: probe.stdout || '',
        stderr: probe.stderr || '',
        error: probe.error ? String(probe.error.message || probe.error) : '',
        cause,
      },
    },
  });
  return ready;
}

function runCodex() {
  const prompt = readFileSync(resolve(opts.promptFile), 'utf8');
  const scratchDir = mkdtempSync(join(tmpdir(), 'harness-codex-'));
  const lastMessagePath = join(scratchDir, 'last-message.md');
  const schemaPath = opts.stage ? join(scratchDir, `${opts.stage}-schema.json`) : null;
  if (schemaPath) writeFileSync(schemaPath, JSON.stringify(STAGE_SCHEMAS[opts.stage], null, 2) + '\n');
  const codexArgs = [
    'exec',
    '--ephemeral',
    '-s',
    opts.sandbox,
    '-C',
    cwd,
    '-o',
    lastMessagePath,
  ];
  for (const dir of opts.addDirs) codexArgs.push('--add-dir', resolve(dir));
  if (schemaPath) codexArgs.push('--output-schema', schemaPath);
  if (eventsPath) codexArgs.push('--json');
  if (opts.model) codexArgs.push('-m', opts.model);
  codexArgs.push(...NO_APPROVAL, ...wikiConfigArgs());
  codexArgs.push(prompt);

  const beforeSnapshot = gitSnapshot();

  const child = spawn('codex', codexArgs, {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const stdoutChunks = [];
  const stderrChunks = [];
  const eventStream = eventsPath ? createWriteStream(eventsPath, { flags: 'w' }) : null;

  child.stdout.on('data', (chunk) => {
    stdoutChunks.push(chunk);
    if (eventStream) eventStream.write(chunk);
  });
  child.stderr.on('data', (chunk) => {
    stderrChunks.push(chunk);
  });
  child.on('error', (error) => {
    stderrChunks.push(Buffer.from(String(error.message || error)));
  });
  child.on('close', (code, signal) => {
    const finish = () => {
      let lastMessage = '';
      try {
        lastMessage = readFileSync(lastMessagePath, 'utf8');
      } catch {
        // Codex may fail before creating the output file; stdout/stderr below keep
        // the failure debuggable.
      }
      let result = null;
      let structuredError = '';
      if (opts.stage) {
        try {
          result = stripNulls(JSON.parse(lastMessage));
          if (!validStageResult(opts.stage, result)) {
            structuredError = `Codex returned an invalid ${opts.stage} stage result`;
            result = null;
          }
        } catch (error) {
          structuredError = `Codex returned non-JSON ${opts.stage} output: ${error.message}`;
        }
      }
      const transportOk = code === 0;
      let stageOk = opts.stage ? transportOk && !!result && result.stage_ok === true : transportOk;

      // Cross-check the node's claim against the worktree. Only ever downgrades a
      // claimed success; never promotes a failure, and never fires outside a git
      // worktree or when the node already reported stage_ok=false.
      //
      // Observation describes the WORKTREE OVER A TIME WINDOW, not this process. In a
      // worktree shared with concurrently running nodes a sibling's writes land inside
      // our window, so "the file I claimed is present" would certify a node that wrote
      // nothing. Positive attribution is therefore sound only under --isolated. Without
      // it we still trust the one conclusion concurrency cannot fabricate: if NOTHING
      // changed anywhere, this node changed nothing.
      const afterSnapshot = gitSnapshot();
      const snap = observedChanges(beforeSnapshot, afterSnapshot);
      const observed = snap ? snap.changed : null;
      const claimedRaw = result && Array.isArray(result.changed_files) ? result.changed_files : [];
      const claimed = snap ? claimedRaw.map((c) => normalizeClaim(snap.root, c)) : claimedRaw;
      let changedFilesVerified = null;
      const attribution = !snap
        ? 'unavailable'
        : snap.degraded
          ? 'degraded'
          : opts.isolated ? 'isolated' : 'shared-worktree';

      // A retry runs in the worktree its earlier attempt left dirty. A file that attempt wrote is
      // this package's work, uncommitted, and Codex rightly claims it - but this session did not
      // change it, so it is not observed. code-beta-X4: every P2 retry claimed src/index.mjs from
      // its first attempt, was called a liar ("adapter exit 1") and the package spent all three
      // dispatches that way. A claim dirty against HEAD both before and after is carried, not false.
      let carried = [];
      if (opts.stage === 'implement' && stageOk && snap) {
        carried = claimed.filter((path) => !observed.includes(path)
          && beforeSnapshot.paths.has(path) && afterSnapshot && afterSnapshot.paths.has(path));
        const unobserved = claimed.filter((path) => !observed.includes(path) && !carried.includes(path));
        if (claimedRaw.length === 0) {
          changedFilesVerified = false;
          structuredError = 'Codex reported stage_ok=true for an implement node with no changed_files';
        } else if (observed.length === 0 && carried.length === claimed.length) {
          changedFilesVerified = null; // all of it carried from an earlier attempt; nothing new to attribute
        } else if (observed.length === 0) {
          changedFilesVerified = false;
          structuredError = `Codex claimed changed_files but the worktree shows no change at all: ${claimed.join(', ')}`;
        } else if (attribution === 'isolated') {
          changedFilesVerified = unobserved.length === 0;
          if (!changedFilesVerified) {
            structuredError = `Codex claimed changed_files the worktree does not show: ${unobserved.join(', ')}`;
          }
        } else {
          // Changes exist but may belong to a concurrent node, or the tree was too
          // large to hash. Refuse to certify rather than report a verification this
          // run cannot support.
          changedFilesVerified = null;
        }
        if (changedFilesVerified === false) stageOk = false;
      }

      // Test nodes never touch the worktree, so their ground truth is Codex's event
      // log instead: a claimed verification that ran no command verified nothing.
      const eventEvidence = readEventEvidence();
      if (opts.stage === 'test' && stageOk && result && result.verified === true && eventEvidence) {
        if (eventEvidence.commands_executed === 0) {
          stageOk = false;
          result.verified = false;
          structuredError = 'Codex reported verified=true for a test node that executed no commands';
        }
      }

      // The engine's Implement node is produced by a subagent told to "copy result
      // fields", so a downgrade recorded only at top level would never reach it.
      // Mirror the verdict into `result` so the copied field carries it too.
      if (result && typeof result === 'object') {
        result.stage_ok = opts.stage ? stageOk : result.stage_ok;
        result.changed_files_verified = changedFilesVerified;
        result.change_attribution = attribution;
        result.observed_changed_files = observed;
        if (carried.length) result.carried_files = carried;
        if (eventEvidence) result.event_evidence = eventEvidence;
        if (structuredError) result.verification_error = structuredError;
      }

      writeReport({
        ok: stageOk,
        transport_ok: transportOk,
        observed_changed_files: observed,
        changed_files_verified: changedFilesVerified,
        change_attribution: attribution,
        event_evidence: eventEvidence,
        provider: 'codex',
        stage: opts.stage || null,
        stage_ok: stageOk,
        exit_code: code,
        signal,
        cwd,
        sandbox: opts.sandbox,
        events_output: eventsPath,
        additional_writable_dirs: opts.addDirs.map((dir) => resolve(dir)),
        result,
        structured_error: structuredError,
        last_message: lastMessage,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      });
      process.exit(stageOk ? 0 : 1);
    };
    if (eventStream) eventStream.end(finish);
    else finish();
  });
}

if (opts.detect) {
  process.exit(detectCodex() ? 0 : 1);
}

runCodex();
