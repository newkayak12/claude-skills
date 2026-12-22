// summarize(): the pure builder behind `view.mjs --once --format summary` (the teams-status mod).
//
//   node --test teams/scripts/test-view-summary.mjs
process.env.TZ = 'UTC';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fallbackProgress, collectFromRaw, collectTask } from './lib/view-collect.mjs';
import { SUMMARY_WORD_KEYS, SUBJECT_KEY_OF, SUBJECT_KEYS, NOW_KINDS, summarize, metrics, storyNow, LANE_KEYS, LANE_LABEL, LANE_LABEL_MAX, LANE_BOX_MAX, laneBox, laneHeaderRoom } from './lib/view-summary.mjs';
import { floorOf } from './lib/view-floor.mjs';
import { stageOfNode, STAGE_KEYS } from './lib/view-stages.mjs';
import { dashboardModel } from './lib/view-dashboard.mjs';

const NOW = Date.UTC(2026, 9, 7, 12, 0, 0);
const ms = (id, state, extra = {}) => ({ node_id: id, stage: id.split(':')[0], state, ...extra });
const card = (id, title, state, extra = {}) => ({
  id, title, phase: null, reporter: null, origin: null,
  dispatch: ms(`dispatch:${id}:1`, state), accept: state === 'done' ? ms(`accept:${id}:1`, 'done') : null,
  child: null, ...extra,
});

// Mirrors the demo task: QA-less, audit filed defect D1.
function demo(over = {}) {
  return {
    task_id: 'E-3a3a3bb5-f4b7', ticket: { key: 'E-3a3a3bb5', title: 'Build the expense tracker' },
    request: 'Build the expense tracker', state: 'running', elapsed_ms: 14.2 * 86400000,
    cost: { usd: 0, turns: 0 },
    manager_stages: [
      ms('size', 'done'), ms('shape', 'done'), ms('critique', 'done'), ms('integrate:1', 'done'),
      ms('integrate:2', 'pending'), ms('gate:goal:1', 'pending'), ms('report', 'pending'),
    ],
    packages: [
      card('PLAN', 'Plan (PRD)', 'done', { phase: 'planning' }),
      card('P1', 'module a', 'done'),
      card('P2', 'module b', 'done'),
      card('D1', 'US-2 -> b.txt was never wired', 'pending', { reporter: 'audit', origin: 'planning-audit' }),
    ],
    qa: null,
    audit: { id: 'AUDIT', rounds: [{ ...card('AUDIT:1', 'Planning audit', 'done'), id: 'AUDIT:1', state: 'done' }] },
    s_run: null, events: [],
    ...over,
  };
}

const FORBIDDEN = ['verdict', 'match_pct', 'dispatch:', 'accept:', 'gate:goal', 'integrate:', '/Users/', '/var/', '/tmp/'];
const clean = (m) => {
  // judge.verdict is a field name now (F2-AC-35); the word still must not leak into a value
  const out = summarize(m, { now: NOW });
  const walk = (v) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
      if (k === 'verdict') assert.ok(['accept', 'reject', null].includes(x), `verdict value leaks: ${JSON.stringify(x)}`);
      walk(x);
    }
  };
  walk(out);
  const s = JSON.stringify(out).replaceAll('"verdict":', '"":');
  for (const t of FORBIDDEN) assert.ok(!s.includes(t), `leaked ${t}: ${s}`);
};

test('demo model: counts, stages, now, you', () => {
  const s = summarize(demo(), { now: NOW });
  assert.equal(s.key, 'E-3a3a3bb5');
  assert.equal(s.title, 'Build the expense tracker');
  assert.equal(s.state, 'running');
  assert.equal(s.day, 15);
  assert.equal(s.done, 4);
  assert.equal(s.total, 5);
  assert.deepEqual(s.stages.map((x) => `${x.key}:${x.state}`),
    ['plan:done', 'build:done', 'integrate:done', 'qa:running', 'gate:pending', 'report:pending']);
  assert.equal(s.now.kind, 'fixnext'); // the defect is still pending: next, not being fixed
  assert.equal(s.now.subject, 'US-2 -> b.txt was never wired');
  assert.equal(s.you.count, 0);
  const d1 = s.work.find((w) => w.id === 'D1');
  assert.deepEqual([d1.kind, d1.state, d1.filed_by, d1.reason], ['defect', 'pending', 'audit', null]);
  clean(demo());
});

test('slug is top-level and comes from the ticket; null when absent', () => {
  const slugged = demo({ ticket: { key: 'E-3a3a3bb5', slug: 'expense-tracker', title: 'Build the expense tracker' } });
  assert.equal(summarize(slugged, { now: NOW }).slug, 'expense-tracker');
  assert.equal(summarize(demo(), { now: NOW }).slug, null);
});

test('stalled keeps its state', () => {
  assert.equal(summarize(demo({ state: 'stalled' }), { now: NOW }).state, 'stalled');
  clean(demo({ state: 'stalled' }));
});

test('complete: every stage done, now done, done === total', () => {
  const m = demo({ state: 'complete' });
  m.manager_stages.forEach((n) => { n.state = 'done'; });
  m.packages[3] = card('D1', 'defect', 'done', { reporter: 'audit', origin: 'planning-audit' });
  const s = summarize(m, { now: NOW });
  assert.equal(s.state, 'complete');
  assert.ok(s.stages.every((x) => x.state === 'done'));
  assert.equal(s.now.kind, 'done');
  assert.equal(s.done, s.total);
  clean(m);
});

test('failed package: card failed with a reason, its stage failed, others reason null', () => {
  const m = demo();
  m.packages[2] = card('P2', 'module b', 'failed', { dispatch: ms('dispatch:P2:1', 'failed', { reason: 'tests did not pass in /Users/x/wt' }) });
  const s = summarize(m, { now: NOW });
  const w = s.work.find((x) => x.title === 'module b');
  assert.equal(w.state, 'failed');
  assert.ok(w.reason && w.reason.length > 0);
  assert.ok(!w.reason.includes('/Users/'));
  assert.ok(s.work.filter((x) => x !== w).every((x) => x.reason === null));
  assert.equal(s.stages.find((x) => x.key === 'build').state, 'failed');
  clean(m);
});

test('waiting_human node: you.count 1, now answer', () => {
  const m = demo();
  m.packages[3] = card('D1', 'defect D1', 'pending', { child: { nodes: [ms('qa:1', 'waiting_human')] } });
  const s = summarize(m, { now: NOW });
  assert.equal(s.you.count, 1);
  assert.equal(s.you.items.length, 1);
  assert.equal(s.now.kind, 'answer');
  clean(m);
});

test('s_run with no packages does not throw and still has stages', () => {
  const m = demo({ packages: [], audit: null, manager_stages: [], s_run: { nodes: [ms('plan', 'done'), ms('implement:1', 'running'), ms('gate:goal', 'pending'), ms('report', 'pending')] } });
  const s = summarize(m, { now: NOW });
  assert.ok(s.stages.length > 0);
  assert.equal(s.stages.find((x) => x.key === 'build').state, 'running');
  clean(m);
});

test('log: HH:MM local, newest 20 of 30, no ids', () => {
  const t0 = Date.UTC(2026, 9, 7, 11, 2);
  const events = Array.from({ length: 30 }, (_, i) => ({ ts: t0 + i * 60000, event: 'node_finish', node_id: 'accept:P1:1', state: 'done' }));
  const m = demo({ events });
  const s = summarize(m, { now: NOW });
  assert.equal(s.log.length, 20);
  assert.ok(s.log.every((l) => /^\d{2}:\d{2}$/.test(l.time)));
  assert.equal(s.log[0].time, '11:12');
  assert.deepEqual([s.log[0].kind, s.log[0].subject], ['passed', 'module a']);
  clean(m);
});

test('F4 keys: a failed card with no recorded reason gets reason_key reasonFailed; a recorded one gets none', () => {
  assert.deepEqual(SUMMARY_WORD_KEYS, ['reasonFailed']);
  for (const reason of [null, '/Users/x/wt']) {
    const m = demo();
    m.packages[2] = card('P2', 'module b', 'failed', { dispatch: ms('dispatch:P2:1', 'failed', { reason }) });
    const w = summarize(m, { now: NOW }).work.find((x) => x.title === 'module b');
    assert.deepEqual([w.reason, w.reason_key], ['failed', 'reasonFailed']);
    clean(m);
  }
  const m = demo();
  m.packages[2] = card('P2', 'module b', 'failed', { dispatch: ms('dispatch:P2:1', 'failed', { reason: 'tests did not pass' }) });
  const s = summarize(m, { now: NOW });
  assert.ok(s.work.every((x) => !('reason_key' in x)));
  clean(m);
});

// F4 subject words: every English word the engine writes as a subject maps to a STRINGS key, and nothing else is on the list
test('F4 subjects: each engine-written subject literal has its key, and the list is complete both ways', () => {
  const src = readFileSync(new URL('./lib/view-summary.mjs', import.meta.url), 'utf8');
  const stages = /const HUMAN_STAGE = \{([^}]*)\}/.exec(src)[1];
  const fromStages = [...stages.matchAll(/:\s*'([^']+)'/g)].map((x) => x[1]);
  // the fallbacks and the integrated event's subject, read from the code that writes them
  const fallbacks = [...src.matchAll(/\|\| '(a card|the task|a step)'|'(integration)' : subject/g)].map((x) => x[1] || x[2]);
  const written = new Set([...fromStages, ...fallbacks]);
  assert.deepEqual([...written].sort(), Object.keys(SUBJECT_KEY_OF).sort());
  assert.deepEqual(SUBJECT_KEYS, Object.values(SUBJECT_KEY_OF));
  assert.equal(new Set(SUBJECT_KEYS).size, SUBJECT_KEYS.length);
  assert.deepEqual(SUBJECT_KEY_OF, { plan: 'subjPlan', build: 'subjBuild', integration: 'subjIntegration', QA: 'subjQa', 'final gate': 'subjFinalGate', report: 'subjReport', 'the task': 'subjTask', 'a card': 'subjCard', 'a step': 'subjStep' });
});

test('F4 subjects: summarize() writes only subjects on the list (engine words) or a card title', () => {
  const m = demo();
  m.manager_stages = [ms('gate:1', 'waiting_human'), ms('report:1', 'waiting_human')];
  m.harness = { waiting: 1 };
  m.events = [
    { ts: NOW, event: 'integrated', node_id: 'integrate:1', state: 'done' },
    { ts: NOW + 1, event: 'daemon_done', node_id: '', state: 'done' },
    { ts: NOW + 2, event: 'dispatch', node_id: 'dispatch:P9:1', state: 'running' },
  ];
  const s = summarize(m, { now: NOW });
  const subjects = [...s.log.map((l) => l.subject), ...s.you.items, ...s.you.cards.map((c) => c.title)];
  for (const x of ['integration', 'the task', 'a card', 'final gate', 'report', 'a step']) assert.ok(subjects.includes(x), x);
  assert.deepEqual(subjects.filter((x) => !(x in SUBJECT_KEY_OF)), []);
  clean(m);
});

test('failed package with null or path-only reason still gets a non-empty reason', () => {
  for (const reason of [null, '/Users/x/wt']) {
    const m = demo();
    m.packages[2] = card('P2', 'module b', 'failed', { dispatch: ms('dispatch:P2:1', 'failed', { reason }) });
    const w = summarize(m, { now: NOW }).work.find((x) => x.title === 'module b');
    assert.equal(w.state, 'failed');
    assert.equal(typeof w.reason, 'string');
    assert.ok(w.reason.length > 0, `empty reason for ${JSON.stringify(reason)}`);
    assert.ok(!w.reason.includes('/Users/'));
    clean(m);
  }
});

test('running: first non-done stage is promoted to the single current stage', () => {
  const m = demo();
  m.manager_stages = [ms('size', 'done'), ms('integrate:1', 'done'), ms('gate:goal:1', 'pending'), ms('report', 'pending')];
  m.packages = [card('PLAN', 'Plan (PRD)', 'done', { phase: 'planning' }), card('P1', 'module a', 'done')];
  m.audit = null;
  const s = summarize(m, { now: NOW });
  const running = s.stages.filter((x) => x.state === 'running');
  assert.equal(running.length, 1);
  assert.equal(running[0].key, s.stages.find((x) => x.state !== 'done').key);
  assert.equal(running[0].key, 'qa');
  clean(m);
});

test('now: a pending defect is next; a running defect is being fixed', () => {
  assert.equal(summarize(demo(), { now: NOW }).now.kind, 'fixnext');
  const m = demo();
  m.packages[3] = card('D1', 'US-2 -> b.txt was never wired', 'running', { reporter: 'audit', origin: 'planning-audit' });
  assert.equal(summarize(m, { now: NOW }).now.kind, 'fix');
});

test('NOW_KINDS: every now.kind summarize emits is listed, and the five non-stage kinds are reached', () => {
  const seen = new Set();
  const kindOf = (m) => seen.add(summarize(m, { now: NOW }).now.kind);
  const defect = (state, extra = {}) => card('D1', 'd', state, { reporter: 'audit', origin: 'planning-audit', ...extra });
  kindOf(demo()); // fixnext
  const fixing = demo(); fixing.packages[3] = defect('running'); kindOf(fixing);
  const waiting = demo(); waiting.packages[3] = defect('pending', { child: { nodes: [ms('qa:1', 'waiting_human')] } }); kindOf(waiting);
  const finished = demo({ state: 'complete' }); finished.manager_stages.forEach((n) => { n.state = 'done'; }); finished.packages[3] = defect('done'); kindOf(finished);
  kindOf(demo({ state: 'cancelled' })); // idle
  for (const k of seen) assert.ok(NOW_KINDS.includes(k), `emitted now.kind not in NOW_KINDS: ${k}`);
  for (const k of ['idle', 'done', 'answer', 'fixnext', 'fix']) assert.ok(seen.has(k), `fixture never reaches ${k}`);
  for (const k of STAGE_KEYS) assert.ok(NOW_KINDS.includes(k), `stage key missing from NOW_KINDS: ${k}`);
});

test('work is in run order: plan, build cards, then defects', () => {
  const m = demo();
  m.packages = [m.packages[3], m.packages[1], m.packages[0], m.packages[2]]; // D1, P1, PLAN, P2
  assert.deepEqual(summarize(m, { now: NOW }).work.map((w) => w.kind), ['plan', 'package', 'package', 'audit', 'defect']);
  assert.deepEqual(summarize(m, { now: NOW }).work.map((w) => w.title).slice(0, 3), ['Plan (PRD)', 'module a', 'module b']);
});

// ---------- a size-S task on the development harness: stages come from model.harness ----------

// What collectTask() puts on a harness_run task: its own stage model (view-collect.mjs), beside the
// frozen size/shape/critique graph a size-S task still carries.
function harnessModel(states = {}, over = {}) {
  return demo({
    state: 'running', packages: [], audit: null, qa: null,
    manager_stages: [ms('size', 'done'), ms('shape', 'skipped'), ms('critique', 'skipped')],
    harness: { slug: 'req', moving: false, driver: { alive: true }, stages: STAGE_KEYS.map((key) => ({ key, state: states[key] || 'pending' })) },
    ...over,
  });
}
const barOf = (s) => s.stages.map((x) => `${x.key}:${x.state}`);

test('harness: stagesOf draws from model.harness - 01-plan.md filled plan, the frozen skipped shape/critique nodes do not hold it back', () => {
  const s = summarize(harnessModel({ plan: 'done' }), { now: NOW });
  assert.deepEqual(barOf(s), ['plan:done', 'build:running', 'integrate:pending', 'qa:pending', 'gate:pending', 'report:pending']);
  clean(harnessModel({ plan: 'done' }));
});

test('harness: the moving flag does not fill a stage - a fresh stream with no stage file leaves nothing done', () => {
  const m = harnessModel({}, { harness: { slug: 'req', moving: true, driver: { alive: true }, stages: STAGE_KEYS.map((key) => ({ key, state: 'pending' })) } });
  const s = summarize(m, { now: NOW });
  assert.ok(s.stages.every((x) => x.state !== 'done'), barOf(s).join(' '));
});

test('harness: a done gate backfills the stages the run never wrote a file for; a failed gate reads failed; complete fills all', () => {
  assert.deepEqual(barOf(summarize(harnessModel({ plan: 'done', gate: 'done' }), { now: NOW })),
    ['plan:done', 'build:done', 'integrate:done', 'qa:done', 'gate:done', 'report:running']);
  assert.equal(summarize(harnessModel({ plan: 'done', gate: 'failed', report: 'done' }, { state: 'partial' }), { now: NOW }).stages.find((x) => x.key === 'gate').state, 'failed');
  assert.ok(summarize(harnessModel({ plan: 'done' }, { state: 'complete' }), { now: NOW }).stages.every((x) => x.state === 'done'));
});

test('harness: skipped areas and areas-critique nodes never read blocked or failed, on the frozen graph or in the harness model', () => {
  const m = harnessModel({ plan: 'done' });
  m.manager_stages.push(ms('areas', 'skipped'), ms('areas-critique', 'skipped'));
  assert.ok(!barOf(summarize(m, { now: NOW })).some((x) => x.endsWith(':failed')));
  const plain = demo();
  plain.manager_stages.push(ms('areas', 'skipped'), ms('areas-critique', 'skipped'));
  assert.ok(!barOf(summarize(plain, { now: NOW })).some((x) => x.endsWith(':failed')));
});

// ---------- a retried manager node leaves its first attempt 'skipped': not work, so it holds nothing back ----------

test('plain: skipped first attempts of shape and critique do not hold Plan at running once Build starts', () => {
  const m = demo({
    state: 'running', packages: [card('P1', 'module a', 'running')], audit: null,
    manager_stages: [ms('size', 'done'), ms('shape', 'skipped'), ms('critique', 'skipped'), ms('shape:2', 'done'), ms('critique:2', 'done')],
  });
  const s = summarize(m, { now: NOW });
  assert.deepEqual(barOf(s), ['plan:done', 'build:running', 'integrate:pending', 'qa:pending', 'gate:pending', 'report:pending']);
  const dash = dashboardModel(s, { now: NOW }); // the Home bar counts the same stages: 1 of 6, not 0 of 6
  assert.equal(dash.tiles.find((t) => t.key === 'progress').sub, '1/6 stages');
  assert.equal(dash.pct, 17);
  clean(m);
});

test('plain: a stage with only skipped attempts and no later stage moved reads pending, not done', () => {
  const m = demo({
    state: 'pending', packages: [], audit: null,
    manager_stages: [ms('shape', 'skipped'), ms('critique', 'skipped')],
  });
  assert.deepEqual(barOf(summarize(m, { now: NOW })), ['plan:pending', 'build:pending', 'integrate:pending', 'qa:pending', 'gate:pending', 'report:pending']);
});

test('stageOfNode lives once, in view-stages.mjs: view-summary.mjs and view-collect.mjs import it', () => {
  assert.deepEqual(['size', 'implement:U1:1', 'integrate:1', 'integrate:2', 'gate:goal:1', 'report', 'areas'].map(stageOfNode),
    ['plan', 'build', 'integrate', 'qa', 'gate', 'report', null]);
  for (const f of ['view-summary.mjs', 'view-collect.mjs']) {
    const src = readFileSync(new URL(`./lib/${f}`, import.meta.url), 'utf8');
    assert.ok(!/function stageOfNode/.test(src), `${f} defines its own stageOfNode`);
    assert.match(src, /from '\.\/view-stages\.mjs'/);
  }
});

// ---- metrics(): the run's numbers, from a model with telemetry (collect fills it; fixtures here) ----

const MIN = 60000;
function withTelemetry(telemetry, over = {}) {
  return demo({
    packages: [
      card('P1', 'module a', 'done', { ticket_key: 'E-3a3a3bb5/P1', attempt: 1 }),
      {
        ...card('P2', 'module b', 'failed', { ticket_key: 'E-3a3a3bb5/P2', attempt: 5 }),
        dispatch: ms('dispatch:P2:3', 'failed'), accept: ms('accept:P2:3', 'failed', { scoped_out: [{ gap: 'export path not exercised', belongs_to: 'P3' }] }),
      },
      { ...card('P3', 'module c', 'pending', { ticket_key: 'E-3a3a3bb5/P3', attempt: 1 }), dispatch: ms('dispatch:P3:1', 'pending'), accept: null },
    ],
    audit: null,
    telemetry: { goal_threshold: 90, max_attempts: 3, stall_minutes: 20, budget_usd: null, spent_usd: 0, ...telemetry },
    ...over,
  });
}
const story = (m, id) => m.stories.find((s) => s.id === id);

test('metrics: attempt n of max, capped at max_retries + 1; a never-run STORY is 0 with no judge', () => {
  const x = metrics(withTelemetry({}), { now: NOW });
  assert.equal(x.max_attempts, 3);
  assert.equal(story(x, 'P1').attempt, 1);
  assert.equal(story(x, 'P2').attempt, 3, 'attempt 5 is capped at 3');
  assert.equal(story(x, 'P3').attempt, 0, 'a pending dispatch has not begun its attempt');
  assert.equal(story(x, 'P3').judge, null);
  assert.ok(!JSON.stringify(x).match(/NaN|undefined/));
});

test('metrics: the last judge score against the threshold, and its reason without node ids or paths', () => {
  const x = metrics(withTelemetry({ judge: { P2: { score: 85, reason: 'accept:P2:3 failed in /tmp/x/y: the footer is not cleared', attempt: 3 } } }), { now: NOW });
  assert.deepEqual(story(x, 'P2').judge, { score: 85, threshold: 90, verdict: null, attempt: 3, reason: 'failed in the footer is not cleared', gap: null });
  assert.equal(x.threshold, 90);
});

test('metrics: a repackaged story counts its attempt from the new shape and its old verdict is stale', () => {
  const repackaged = {
    ...card('P2', 'module b', 'running', { ticket_key: 'E-3a3a3bb5/P2', attempt: 4, round_first_attempt: 4 }),
    dispatch: ms('dispatch:P2:4', 'running', { started_at: NOW - MIN }), accept: ms('accept:P2:4', 'pending'),
  };
  const m = withTelemetry({ judge: { P2: { score: 60, reason: 'old shape', attempt: 3, verdict: 'reject' } } });
  m.packages[1] = repackaged;
  const p2 = story(metrics(m, { now: NOW }), 'P2');
  assert.equal(p2.attempt, 1, 'dispatch :4 after a 3-attempt shape is attempt 1');
  assert.equal(p2.state, 'running');
  assert.equal(p2.judge, null, 'a verdict before round_first_attempt is stale');
  // a verdict of the current shape still shows
  m.telemetry.judge.P2.attempt = 4;
  assert.equal(story(metrics(m, { now: NOW }), 'P2').judge.score, 60);
});

test('metrics: a reject at or above the threshold carries the deciding gap, scrubbed; below it gap is null', () => {
  const m = withTelemetry({ judge: { P2: { score: 90, reason: 'close but not enough', attempt: 3, verdict: 'reject', cause: 'accept:P2:3 export at /tmp/x/y is not cleared' } } });
  assert.equal(story(metrics(m, { now: NOW }), 'P2').judge.gap, 'export at is not cleared');
  m.telemetry.judge.P2.score = 85;
  assert.equal(story(metrics(m, { now: NOW }), 'P2').judge.gap, null);
});

// card 94 rest, the stray `order` line. The pane's line 2 under a STORY is `judge.reason` (or the gap) printed as it
// comes: teams-draw.tsx storyCells `note: j?.gap ? gapWord(..) : j?.reason ? oneLine(j.reason) : ''`, drawn by mod.tsx
// (`r.note === '' ? [] : [...]`). Only a gap carries a label ("own gap: ..."); a reason is bare. view-summary.mjs
// metrics() `reason: scrub(j.reason) || null` lets a one-word reason through, so `order` prints alone and says nothing.
test('order line: a one-word judge reason is no note, so no bare `order` line shows under a STORY; a sentence stays', () => {
  const at = (reason) => story(metrics(withTelemetry({ judge: { P2: { score: 85, reason, attempt: 3, verdict: 'reject' } } }), { now: NOW }), 'P2').judge;
  assert.equal(at('order').reason, null, 'one bare word: the pane would print `order` alone under the STORY');
  assert.equal(at('accept:P2:3 order').reason, null, 'what is left after the node id is scrubbed is one bare word');
  assert.equal(at('the order of the footer rows is not cleared').reason, 'the order of the footer rows is not cleared');
  assert.equal(at('order').score, 85, 'the score still shows');
});

test('card94 own cause: 93 vs 90 reject whose current accept node is a pending retry still shows the judged node\'s gap; below threshold null', () => {
  const retry = {
    ...card('P2', 'module b', 'running', { ticket_key: 'E-3a3a3bb5/P2', attempt: 3 }),
    dispatch: ms('dispatch:P2:3', 'running', { started_at: NOW - MIN }), accept: ms('accept:P2:3', 'pending'), // no gaps on the retry node
  };
  const m = withTelemetry({ judge: { P2: { score: 93, reason: 'close but not enough', attempt: 2, verdict: 'reject', cause: 'accept:P2:2 tenant cap at /tmp/x/y is skipped' } } });
  m.packages[1] = retry;
  const j = story(metrics(m, { now: NOW }), 'P2').judge;
  assert.deepEqual(j, { score: 93, threshold: 90, verdict: 'reject', attempt: 2, reason: 'close but not enough', gap: 'tenant cap at is skipped' });
  m.telemetry.judge.P2.score = 85;
  assert.equal(story(metrics(m, { now: NOW }), 'P2').judge.gap, null);
  m.telemetry.judge.P2.score = 93;
  m.telemetry.judge.P2.verdict = 'accept';
  assert.equal(story(metrics(m, { now: NOW }), 'P2').judge.gap, null, 'only a reject carries a gap');
});

test('card94 storyNow: in-round retry running, repackage third attempt, settled, attempt-less, cancelled', () => {
  const p2 = (dispatchId, dState, acceptId, aState, extra = {}) => ({
    ...card('P2', 'module b', 'failed', { ticket_key: 'E-3a3a3bb5/P2', ...extra }),
    dispatch: ms(dispatchId, dState), accept: ms(acceptId, aState),
  });
  const run = (c, verdict, over = {}) => {
    const m = withTelemetry({ judge: { P2: { score: 93, reason: 'close but not enough', ...verdict } } }, over);
    m.packages[1] = c;
    return { m, home: summarize(m, { now: NOW }).work.find((w) => w.id === 'P2' || w.title === 'module b') };
  };
  // in-round retry: :3 running, reject of attempt 2 -> running, no verdict, score still kept by metrics()
  let r = run(p2('dispatch:P2:3', 'running', 'accept:P2:3', 'pending', { attempt: 3 }), { attempt: 2, verdict: 'reject' });
  assert.equal(r.home.state, 'running');
  let now = storyNow(r.m, r.m.packages[1], { attempt: 2, verdict: 'reject' });
  assert.deepEqual(now, { state: 'running', attempt: 3, verdict: null });
  assert.deepEqual(story(metrics(r.m, { now: NOW }), 'P2').judge, { score: 93, threshold: 90, verdict: 'reject', attempt: 2, reason: 'close but not enough', gap: null }, 'the round-level score stays visible');
  // repackage third attempt: :6 running, round_first_attempt 4, reject of attempt 5
  r = run(p2('dispatch:P2:6', 'running', 'accept:P2:6', 'pending', { attempt: 6, round_first_attempt: 4 }), { attempt: 5, verdict: 'reject' });
  assert.equal(r.home.state, 'running');
  assert.equal(storyNow(r.m, r.m.packages[1], { attempt: 5, verdict: 'reject' }).verdict, null);
  // settled :3 failed, verdict of attempt 3
  r = run(p2('dispatch:P2:3', 'done', 'accept:P2:3', 'failed', { attempt: 3 }), { attempt: 3, verdict: 'reject' });
  assert.equal(storyNow(r.m, r.m.packages[1], { attempt: 3, verdict: 'reject' }).verdict, 'reject');
  // failed :2 holding only an attempt-less verdict
  r = run(p2('dispatch:P2:2', 'done', 'accept:P2:2', 'failed', { attempt: 2 }), { verdict: 'reject' });
  assert.equal(storyNow(r.m, r.m.packages[1], { verdict: 'reject' }).verdict, null);
  // cancelled task: what was running reads as pending
  r = run(p2('dispatch:P2:3', 'running', 'accept:P2:3', 'pending', { attempt: 3 }), { attempt: 2, verdict: 'reject' }, { state: 'cancelled' });
  assert.equal(r.home.state, 'pending');
  assert.equal(storyNow(r.m, r.m.packages[1], null).state, 'pending');
});

test('metrics: cost and wall time per STORY and per stage, with retry spend apart from cost_usd', () => {
  const spend = [
    { story: 'P2', attempt: 1, stage: null, cost_usd: 1, duration_ms: 1000 },
    { story: 'P2', attempt: 2, stage: null, cost_usd: 2, duration_ms: 3000 },
    { story: 'P2', attempt: 2, stage: 'gate', cost_usd: 0.5, duration_ms: 500 },
    { story: null, attempt: 1, stage: 'plan', cost_usd: 0.25, duration_ms: 250 },
  ];
  const x = metrics(withTelemetry({ spend, spent_usd: 3.75 }), { now: NOW });
  const p2 = story(x, 'P2');
  assert.equal(p2.cost_usd, 1);
  assert.equal(p2.retry_cost_usd, 2.5);
  assert.equal(p2.wall_ms, 4500);
  const at = (rows, stage) => rows.find((r) => r.stage === stage);
  assert.deepEqual(at(p2.stages, 'build'), { stage: 'build', cost_usd: 1, retry_cost_usd: 2, wall_ms: 4000 });
  assert.deepEqual(at(p2.stages, 'gate'), { stage: 'gate', cost_usd: 0, retry_cost_usd: 0.5, wall_ms: 500 });
  assert.equal(at(p2.stages, 'plan'), undefined);
  assert.deepEqual(at(x.stages, 'build'), { stage: 'build', cost_usd: 1, retry_cost_usd: 2, wall_ms: 4000 });
  assert.deepEqual(at(x.stages, 'plan'), { stage: 'plan', cost_usd: 0.25, retry_cost_usd: 0, wall_ms: 250 }, 'a manager judge counts to the task, not to a STORY');
  assert.equal(story(x, 'P1').cost_usd, 0);
});

test('metrics: the budget when the task sets one, null when it does not', () => {
  const set = metrics(withTelemetry({ budget_usd: 10, spent_usd: 2.5 }), { now: NOW });
  assert.deepEqual(set.budget, { limit_usd: 10, spent_usd: 2.5 });
  const unset = metrics(withTelemetry({ spent_usd: 2.5 }), { now: NOW });
  assert.equal(unset.budget, null);
});

test('metrics: a stalled driver is one alive with no progress for stall_minutes; stall_minutes 0 turns it off', () => {
  const drivers = [{ story: 'P2', progress_at: NOW - 25 * MIN }, { story: 'P1', progress_at: NOW - 5 * MIN }, { story: null, progress_at: null }];
  const x = metrics(withTelemetry({ drivers }), { now: NOW });
  assert.deepEqual(x.drivers.stalled, [{ id: 'P2', minutes: 25 }]);
  assert.deepEqual(metrics(withTelemetry({ drivers, stall_minutes: 0 }), { now: NOW }).drivers.stalled, []);
});

test('metrics: live drivers against the cap, null when unknown', () => {
  const d = (live) => { const { stalled, ...rest } = metrics(withTelemetry({ live }), { now: NOW }).drivers; return rest; };
  assert.deepEqual(d({ live: 3, cap: 4 }), { live: 3, cap: 4 });
  assert.deepEqual(d({ live: 2, cap: null }), { live: 2, cap: null });
  assert.deepEqual(d(undefined), { live: null, cap: null });
});

test('metrics: tool denials are manager judges plus worker nodes', () => {
  assert.deepEqual(metrics(withTelemetry({ denials: { judges: 2, workers: 1 } }), { now: NOW }).denials, 3);
  assert.equal(metrics(withTelemetry({}), { now: NOW }).denials, 0);
});

test('metrics: out-of-retries STORYs, including one that never ran', () => {
  const x = metrics(withTelemetry({ out_of_retries: ['P2', 'P3'] }), { now: NOW });
  assert.deepEqual(x.out_of_retries, ['P2', 'P3']);
  assert.equal(story(x, 'P2').out_of_retries, true);
  assert.equal(story(x, 'P3').out_of_retries, true);
  assert.equal(story(x, 'P1').out_of_retries, false);
});

test('metrics: defects filed (unique ids) against defects dropped, with the drop reason', () => {
  const x = metrics(withTelemetry({ defects: { filed: ['D1', 'D2', 'D2'], dropped: [{ id: 'D9', title: 'no repro given', reason: 'no repro' }] } }), { now: NOW });
  assert.equal(x.defects.filed, 2);
  assert.equal(x.defects.dropped, 1);
  assert.deepEqual(x.defects.dropped_items, [{ id: 'D9', title: 'no repro given', reason: 'no repro' }]);
  assert.deepEqual(metrics(withTelemetry({}), { now: NOW }).defects, { filed: 0, dropped: 0, dropped_items: [] });
});

test('metrics: scoped_out gaps (the only out-of-scope record, so partial) per STORY and in all', () => {
  const x = metrics(withTelemetry({}), { now: NOW });
  assert.deepEqual(story(x, 'P2').scoped_out, [{ gap: 'export path not exercised', belongs_to: 'P3' }]);
  assert.deepEqual(x.scoped_out, [{ story: 'P2', gap: 'export path not exercised', belongs_to: 'P3' }]);
  assert.deepEqual(story(x, 'P1').scoped_out, []);
});

test('summarize() carries metrics, a model with no telemetry gives empty numbers, and neither touches the fs', () => {
  const s = summarize(withTelemetry({ budget_usd: 4, spent_usd: 1 }), { now: NOW });
  assert.deepEqual(s.metrics.budget, { limit_usd: 4, spent_usd: 1 });
  const bare = summarize(demo(), { now: NOW }).metrics;
  assert.equal(bare.budget, null);
  assert.equal(bare.max_attempts, null);
  assert.deepEqual(bare.drivers.stalled, []);
  clean(withTelemetry({ judge: { P2: { score: 85, reason: 'accept:P2:3 said no', attempt: 3 } } }));
  const src = readFileSync(new URL('./lib/view-summary.mjs', import.meta.url), 'utf8');
  assert.ok(!/node:fs|node:child_process/.test(src));
});

// card 94 rest: the Home kanban lane headers. The label table and the box geometry are node's (view-summary.mjs);
// lanesOf is fed from them (`short` per lane, `laneBoxes` on the model) and the tsx only looks them up, drawing
// `● short count` as it is, so a header never needs a clip. The lane `label` keeps its full text (text board, SVG).
const modelOf = () => dashboardModel(summarize(demo(), { now: NOW }), { now: NOW });
const lanesAt = (count) => modelOf().lanes.map((l) => ({ ...l, count }));
test('lane headers: every short label fits its lane whole at 190, 110 and 78 columns (and a 15-cell lane), none ends in `…`', () => {
  const model = modelOf();
  const lanes = model.lanes;
  assert.deepEqual(lanes.map((l) => l.key), LANE_KEYS);
  assert.deepEqual(lanes.map((l) => l.short), LANE_KEYS.map((k) => LANE_LABEL[k]), 'lanesOf takes `short` from the node table');
  assert.deepEqual(lanes.map((l) => l.label), ['In progress', 'Needs you', 'Up next', 'Done'], '`label` keeps its text (the golden and the SVG read it)');
  assert.equal(model.laneBoxes.length, LANE_BOX_MAX + 1);
  for (let inner = 0; inner <= LANE_BOX_MAX; inner++) {
    const b = laneBox(inner);
    assert.equal(model.laneBoxes[inner], b.fit ? b.width : 0, `laneBoxes[${inner}] agrees with laneBox`);
  }
  for (const cols of [190, 110, 78]) {
    const width = model.laneBoxes[cols - 4];
    assert.ok(width > 0, `${cols} columns draw the boxes`);
    for (const l of lanesAt(88)) {
      const room = laneHeaderRoom(width, l.count);
      assert.ok(l.short.length <= room, `${cols} cols: "${l.short}" (${l.short.length}) must fit ${room} cells in a ${width}-cell lane`);
      assert.ok(!l.short.includes('…'), l.short);
    }
  }
  for (const l of lanesAt(88)) assert.ok(l.short.length <= laneHeaderRoom(15, l.count), `"${l.short}" fits a 15-cell lane with a 2-digit count`);
  assert.ok(Object.values(LANE_LABEL).every((x) => x.length <= LANE_LABEL_MAX));
  assert.equal(new Set(Object.values(LANE_LABEL)).size, 4, 'four labels, none said twice');
});

test('lane headers: a pane narrower than 4 x 18 cells draws no boxes, so no header is clipped there either', () => {
  assert.equal(laneBox(71).fit, false);
  assert.equal(laneBox(72).fit, true);
  assert.equal(modelOf().laneBoxes[71], 0);
  assert.ok(modelOf().laneBoxes[72] > 0);
});

test('status words: a working STORY says `working` and one parked on a person says `needs you`, by default', () => {
  const pkg = (id, dispatch) => ({ id, title: id, dispatch, child: {} });
  const f = floorOf(
    { task_id: 't', state: 'running', ticket: { key: 'E-t' }, packages: [pkg('A', { state: 'running' }), pkg('B', { state: 'waiting_human' })] },
    { stories: { A: { doing: 'editing a.ts', live: true }, B: { doing: 'asks a question', live: false } } },
  );
  const word = Object.fromEntries(f.items.map((i) => [i.key, [i.word, i.word_key]]));
  assert.deepEqual(word.A, ['working', 'acting']);
  assert.deepEqual(word.B, ['needs you', 'you']);
});

// ---------- progress: Build n/m, QA n/m, size-S SG (keys and numbers only) ----------

const pkgs = (n, accepted, over = {}) => Array.from({ length: n }, (_, i) => card(`P${i + 1}`, `pkg ${i + 1}`, i < accepted ? 'done' : 'pending', over));
const qaRound = (id, round, state) => ({ ...card(`${id}:${round}`, id, state), round });
const progOf = (m) => summarize(m, { now: NOW }).progress;

test('progress build (F3-AC-13): 8 packages, 3 accepted; planning cards and defects are not counted', () => {
  const m = demo({ audit: null, packages: [card('PLAN', 'Plan', 'done', { phase: 'planning' }), ...pkgs(8, 3), card('D1', 'defect', 'pending', { origin: 'qa', reporter: 'qa' })] });
  assert.deepEqual(progOf(m), { key: 'build', done: 3, total: 8 });
});

test('progress build (F3-AC-14): a package attempted twice and accepted on the second counts once, accepted', () => {
  const p = card('P1', 'pkg 1', 'done', { dispatch: ms('dispatch:P1:2', 'done', { attempt: 2 }), accept: ms('accept:P1:2', 'done', { attempt: 2 }), attempt: 2 });
  assert.deepEqual(progOf(demo({ audit: null, packages: [p, card('P2', 'pkg 2', 'pending')] })), { key: 'build', done: 1, total: 2 });
  // through the real package model: attempt 1 failed, attempt 2 accepted -> the latest attempt decides, one card
  const n = (id, stage, subgoal_id, attempt, state) => ({ id, node_id: id, stage, subgoal_id, attempt, state, deps: [], after: [] });
  const raw = { task_id: 'E-aaaa1111', state: 'running', request: 'r', created_at: 1, spec: { packages: [{ id: 'P1', title: 'a' }, { id: 'P2', title: 'b' }] }, nodes: [
    n('dispatch:P1:1', 'dispatch', 'P1', 1, 'failed'), n('accept:P1:1', 'accept', 'P1', 1, 'failed'),
    n('dispatch:P1:2', 'dispatch', 'P1', 2, 'done'), n('accept:P1:2', 'accept', 'P1', 2, 'done'),
    n('dispatch:P2:1', 'dispatch', 'P2', 1, 'pending'),
  ] };
  const real = collectFromRaw('/nonexistent-tasks-dir', 'E-aaaa1111', raw);
  assert.ok(!real.error, real.error);
  assert.deepEqual(progOf(real), { key: 'build', done: 1, total: 2 });
});

test('progress build (F3-AC-15): no package card -> no progress key at all', () => {
  const s = summarize(demo({ audit: null, packages: [card('PLAN', 'Plan', 'done', { phase: 'planning' })] }), { now: NOW });
  assert.equal('progress' in s, false);
});

test('progress qa (F3-AC-16): the latest round of a card decides; a second round is not a second card', () => {
  const m = demo({ audit: null, packages: pkgs(2, 2), qa: { id: 'QA-F1, QA-F2', cards: [
    { id: 'QA-F1', rounds: [qaRound('QA-F1', 1, 'failed'), qaRound('QA-F1', 2, 'done')] },
    { id: 'QA-F2', rounds: [qaRound('QA-F2', 1, 'running')] },
  ], rounds: [] } });
  assert.deepEqual(progOf(m), { key: 'qa', done: 1, total: 2 });
});

test('progress qa (F3-AC-17): defects, audit rounds and integrate rounds are neither done nor total', () => {
  const base = { id: 'QA-F1', rounds: [qaRound('QA-F1', 1, 'done')] };
  const extras = {
    // a failed and a done defect, two audit rounds (one failed, one pending), and an integrate-style round filed under qa.rounds
    packages: [...pkgs(1, 1), card('D1', 'defect', 'failed', { origin: 'qa', reporter: 'qa' }), card('D2', 'defect', 'done', { origin: 'qa', reporter: 'qa' })],
    audit: { id: 'AUDIT', rounds: [qaRound('AUDIT', 1, 'failed'), qaRound('AUDIT', 2, 'pending')] },
    qa: { id: 'QA-F1', cards: [base], rounds: [...base.rounds, qaRound('integrate', 3, 'pending')] },
  };
  const bare = demo({ packages: pkgs(1, 1), audit: null, qa: { id: 'QA-F1', cards: [base], rounds: base.rounds } });
  assert.deepEqual(progOf(demo(extras)), { key: 'qa', done: 1, total: 1 });
  assert.deepEqual(progOf(demo(extras)), progOf(bare));
});

test('progress qa (F3-AC-18): no QA card -> no qa entry (build stays)', () => {
  assert.deepEqual(progOf(demo({ audit: null, packages: pkgs(2, 1), qa: null })), { key: 'build', done: 1, total: 2 });
  assert.deepEqual(progOf(demo({ audit: null, packages: pkgs(2, 1), qa: { id: '', cards: [], rounds: [] } })), { key: 'build', done: 1, total: 2 });
});

// a fallback run dir: spec with n subgoals, optional results, now.json stamped at `at`
function runDir({ ids = ['U1', 'U2'], passed = [], at = null, specFile = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'f3-sg-'));
  const old = new Date(NOW - 3600e3);
  const put = (rel, body, when = old) => {
    const p = join(dir, rel); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, body); utimesSync(p, when, when);
  };
  put('manifest.json', '{}');
  if (specFile) put('02-goal-spec.json', JSON.stringify({ subgoals: ids.map((id) => ({ id })) }));
  for (const id of ids) put(`subgoals/${id}/result.json`, JSON.stringify({ passed: passed.includes(id) }));
  if (at !== null) put('now.json', typeof at === 'string' ? at : JSON.stringify({ stage: 'test', at: new Date(at).toISOString() }), new Date(NOW));
  // a directory's mtime moves with its entries: pin it back so only the files decide the newest artifact
  utimesSync(join(dir, 'subgoals'), old, old);
  for (const id of ids) utimesSync(join(dir, 'subgoals', id), old, old);
  return dir;
}
const fb = (dir) => ({ route: 'fallback', run_dir: dir });
const withRun = (opts, fn) => { const d = runDir(opts); try { return fn(d); } finally { rmSync(d, { recursive: true, force: true }); } };
const sgModel = (sg) => harnessModel({ plan: 'done' }, { harness: { slug: 'r', moving: false, driver: { alive: true }, sg, stages: STAGE_KEYS.map((key) => ({ key, state: key === 'plan' ? 'done' : 'pending' })) } });

const stepsModel = (state, steps, over = {}) => harnessModel({ plan: 'done' }, { state, harness: { slug: 'r', moving: false, driver: { alive: true }, sg: null, stages: STAGE_KEYS.map((key) => ({ key, state: 'pending' })), steps: steps.map(([key, s]) => ({ key, state: s })) }, ...over });
const FIVE = (...s) => ['plan', 'implement', 'test', 'gate', 'report'].map((k, i) => [k, s[i]]);
const stepStates = (m) => summarize(m, { now: NOW }).steps.map((x) => `${x.key}:${x.state}`);

test('steps: a harness task carries the five steps; the six-phase stages stay; a non-harness task has none', () => {
  const out = summarize(stepsModel('running', FIVE('done', 'done', 'running', 'pending', 'pending')), { now: NOW });
  assert.deepEqual(out.steps.map((x) => [x.key, x.phase]), [['plan', 1], ['implement', 2], ['test', 2], ['gate', 5], ['report', 6]]);
  assert.deepEqual(out.stages.map((s) => s.key), STAGE_KEYS);
  assert.equal('steps' in summarize(demo(), { now: NOW }), false);
});

test('steps: complete reads all done; cancelled idles the running step; nothing running puts the first not-done step on running', () => {
  const run = FIVE('done', 'done', 'running', 'pending', 'pending');
  assert.deepEqual(stepStates(stepsModel('complete', run)), ['plan:done', 'implement:done', 'test:done', 'gate:done', 'report:done']);
  assert.deepEqual(stepStates(stepsModel('cancelled', run)), ['plan:done', 'implement:done', 'test:pending', 'gate:pending', 'report:pending']);
  assert.deepEqual(stepStates(stepsModel('running', FIVE('done', 'pending', 'pending', 'pending', 'pending'))), ['plan:done', 'implement:running', 'test:pending', 'gate:pending', 'report:pending']);
  assert.deepEqual(stepStates(stepsModel('running', FIVE('done', 'done', 'done', 'failed', 'pending')))[3], 'gate:failed');
});

test('step_head: running step with k/n only when sg exists; complete -> report; cancelled -> last done; fresh -> plan', () => {
  const run = FIVE('done', 'done', 'running', 'pending', 'pending');
  const head = (m) => summarize(m, { now: NOW }).step_head;
  assert.deepEqual(head(stepsModel('running', run)), { key: 'test' });
  assert.deepEqual(head(stepsModel('running', run, { harness: { slug: 'r', moving: false, driver: { alive: true }, sg: { k: 3, n: 5 }, stages: STAGE_KEYS.map((key) => ({ key, state: 'pending' })), steps: run.map(([key, state]) => ({ key, state })) } })), { key: 'test', k: 3, n: 5 });
  assert.deepEqual(head(stepsModel('complete', run)), { key: 'report' });
  assert.deepEqual(head(stepsModel('cancelled', run)), { key: 'implement' });
  assert.deepEqual(head(stepsModel('cancelled', FIVE('pending', 'pending', 'pending', 'pending', 'pending'))), { key: 'plan' });
  assert.equal('step_head' in summarize(demo(), { now: NOW }), false);
});

test('progress sg (F3-AC-19): 2 subgoals, none passed, fresh now.json stage test', () => {
  withRun({ at: NOW }, (d) => {
    assert.deepEqual(fallbackProgress(fb(d)), { k: 1, n: 2, stage_key: 'test' });
    assert.deepEqual(progOf(sgModel(fallbackProgress(fb(d)))), { key: 'sg', k: 1, n: 2, stage_key: 'test' });
  });
});

test('progress sg (F3-AC-20): first subgoal passed -> k 2; every subgoal passed -> k equals n', () => {
  withRun({ passed: ['U1'], at: NOW }, (d) => assert.equal(fallbackProgress(fb(d)).k, 2));
  withRun({ passed: ['U1', 'U2'], at: NOW }, (d) => assert.deepEqual([fallbackProgress(fb(d)).k, fallbackProgress(fb(d)).n], [2, 2]));
  withRun({ ids: ['A', 'B', 'C'], passed: ['B'], at: NOW }, (d) => assert.equal(fallbackProgress(fb(d)).k, 1));
});

test('progress sg (F3-AC-21): no 02-goal-spec.json -> no sg progress and no progress key', () => {
  withRun({ specFile: false, at: NOW }, (d) => {
    assert.equal(fallbackProgress(fb(d)), null);
    assert.equal('progress' in summarize(sgModel(fallbackProgress(fb(d))), { now: NOW }), false);
  });
});

test('progress sg (F3-AC-22): graph-route, s_run and a missing run give no sg', () => {
  assert.equal(fallbackProgress({ route: 'graph', run_id: 'x', cwd: '/nope' }), null);
  assert.equal(fallbackProgress(null), null);
  // a size-S s_run model (no harness.sg, no package or QA card) carries no progress, nodes or not
  const sRun = { nodes: [ms('plan:1', 'done'), ms('implement:1', 'running'), ms('gate:1', 'pending')] };
  assert.equal('progress' in summarize(demo({ audit: null, packages: [], s_run: sRun }), { now: NOW }), false);
  // the route decides: a complete fallback run dir read as a graph or s_run route gives no sg, as a fallback route it does
  withRun({ at: NOW }, (d) => {
    assert.equal(fallbackProgress({ route: 'graph', run_dir: d, run_id: 'x', cwd: '/nope' }), null);
    assert.equal(fallbackProgress({ route: 's_run', run_dir: d }), null);
    assert.notEqual(fallbackProgress(fb(d)), null);
  });
});

// freshness: the copy of fallback-check.mjs's liveNow/artifactMs rule, one case per clause of its contract comment
test('now.json freshness (contract: at not older than the newest artifact) - at equal to the newest artifact is live', () => {
  withRun({ at: NOW - 3600e3 }, (d) => assert.equal(fallbackProgress(fb(d)).stage_key, 'test'));
});
test('now.json freshness - at older than the newest artifact is ignored whole: stage_key omitted, k and n stay', () => {
  withRun({ at: NOW - 7200e3 }, (d) => assert.deepEqual(fallbackProgress(fb(d)), { k: 1, n: 2 }));
});
test('now.json freshness - an entry in subgoals/ newer than at counts (the run moved on)', () => {
  withRun({ at: NOW - 600e3 }, (d) => {
    const t = new Date(NOW);
    utimesSync(join(d, 'subgoals', 'U1'), t, t);
    assert.deepEqual(fallbackProgress(fb(d)), { k: 1, n: 2 });
  });
});
test('now.json freshness - now.json itself and now.json.tmp-* are excluded from the newest artifact', () => {
  withRun({ at: NOW - 600e3 }, (d) => {
    const t = new Date(NOW);
    const tmp = join(d, 'now.json.tmp-1');
    writeFileSync(tmp, '{}');
    utimesSync(tmp, t, t);
    const nowFile = join(d, 'now.json');
    utimesSync(nowFile, t, t);
    assert.equal(fallbackProgress(fb(d)).stage_key, 'test');
  });
});
test('now.json freshness - `at` that does not parse, a non-object now.json, or an unknown stage gives no stage_key', () => {
  withRun({ at: JSON.stringify({ stage: 'test', at: 'garbage' }) }, (d) => assert.deepEqual(fallbackProgress(fb(d)), { k: 1, n: 2 }));
  withRun({ at: '[1,2]' }, (d) => assert.deepEqual(fallbackProgress(fb(d)), { k: 1, n: 2 }));
  withRun({ at: 'null' }, (d) => assert.deepEqual(fallbackProgress(fb(d)), { k: 1, n: 2 }));
  withRun({ at: JSON.stringify({ stage: 'dance', at: new Date(NOW).toISOString() }) }, (d) => assert.deepEqual(fallbackProgress(fb(d)), { k: 1, n: 2 }));
});
test('now.json freshness - stage test stays `test` (harness reads it as implement for its own stage; F3 keeps the key)', () => {
  withRun({ at: NOW }, (d) => assert.equal(fallbackProgress(fb(d)).stage_key, 'test'));
});

test('progress payload holds keys and numbers only (F3-AC-35)', () => {
  const p = progOf(sgModel({ k: 2, n: 3, stage_key: 'gate' }));
  assert.deepEqual(Object.keys(p).sort(), ['k', 'key', 'n', 'stage_key']);
  assert.ok(Object.values(p).every((v) => typeof v === 'number' || ['sg', 'gate'].includes(v)));
});

// ---- card 125 F3-US-8: one spend figure, cost.estimated, cost.post_stop_usd (AC-28 to AC-31) ----

const costTree = ({ stream, ledger = [], task = {} }) => {
  const root = mkdtempSync(join(tmpdir(), 'view-cost-'));
  const id = 'E-c0570001';
  const dir = join(root, id);
  mkdirSync(join(dir, 'drivers'), { recursive: true });
  if (stream) writeFileSync(join(dir, 'drivers', 'S.stream.jsonl'), stream);
  writeFileSync(join(dir, 'ledger.jsonl'), ledger.map((e) => JSON.stringify(e) + '\n').join(''));
  const raw = { run_id: id, kind: 'task', cwd: root, request: 'cost case', created_at: NOW - 60000, nodes: [], ...task };
  writeFileSync(join(dir, 'task.json'), JSON.stringify(raw));
  return { root, id, run: () => summarize(collectTask(root, id), { now: NOW }), model: () => collectTask(root, id) };
};
const asst = (id, model, out) => JSON.stringify({ type: 'assistant', message: { id, model, usage: { output_tokens: out } } });
const noResult = [JSON.stringify({ type: 'system', model: 'claude-opus-5-5' }), asst('m1', 'claude-sonnet-5-5', 100000), asst('m2', 'claude-opus-5-5', 100000)].join('\n') + '\n';
const withResult = (usd) => noResult + JSON.stringify({ type: 'result', total_cost_usd: usd, num_turns: 3, duration_ms: 1 }) + '\n';

test('AC-28: a full stream with a result gives the exact cost.usd and no cost.estimated; a result-less one is estimated', () => {
  const a = costTree({ stream: withResult(21.8422) });
  const b = costTree({ stream: noResult });
  try {
    const exact = a.run().cost;
    assert.equal(exact.usd, 21.8422);
    assert.equal(exact.estimated, undefined);
    assert.equal('post_stop_usd' in exact, false);
    const est = b.run().cost;
    assert.equal(est.estimated, true);
    assert.ok(est.usd > 0);
  } finally { for (const t of [a, b]) rmSync(t.root, { recursive: true, force: true }); }
});

test('AC-29: an exact durable 47.2906 with the worktrees gone beats the live 32.7186; an estimated durable event never raises it', () => {
  const live = withResult(32.7186);
  const exact = costTree({ stream: live, ledger: [{ event: 'cost_recorded', spend: 47.2906, estimated: false }] });
  const est = costTree({ stream: live, ledger: [{ event: 'cost_recorded', spend: 47.2906, estimated: true }] });
  try {
    assert.equal(exact.run().cost.usd, 47.2906);
    assert.equal(est.run().cost.usd, 32.7186);
  } finally { for (const t of [exact, est]) rmSync(t.root, { recursive: true, force: true }); }
});

test('AC-30: post_stop_usd is the figure minus budget_stopped.spend, floored at 0, and absent without a budget_stopped', () => {
  const stopped = costTree({ stream: withResult(28.261), task: { budget_stopped: { at: 1, spend: 25.1771 } } });
  const over = costTree({ stream: withResult(10), task: { budget_stopped: { at: 1, spend: 25 } } });
  const none = costTree({ stream: withResult(10) });
  try {
    assert.equal(stopped.run().cost.post_stop_usd, 3.0839);
    assert.equal(over.run().cost.post_stop_usd, 0);
    assert.equal('post_stop_usd' in none.run().cost, false);
  } finally { for (const t of [stopped, over, none]) rmSync(t.root, { recursive: true, force: true }); }
});

test('AC-31: summarize().cost.usd, taskSpend, budgetStatus.spend and the sum of the row costs are one number, in every case', async () => {
  const { taskSpend, budgetStatus } = await import('../mcp/taskmanager-budget.mjs');
  const cases = [
    costTree({ stream: withResult(32.7186) }),
    costTree({ stream: noResult }),
    costTree({ stream: withResult(32.7186), ledger: [{ event: 'cost_recorded', spend: 47.2906, estimated: false }] }),
    costTree({ stream: null, ledger: [{ event: 'cost_recorded', spend: 12.5, estimated: false }] }),
  ];
  const was = process.env.HARNESS_TASKS_DIR;
  try {
    for (const c of cases) {
      process.env.HARNESS_TASKS_DIR = c.root;
      const m = c.model();
      const task = { run_id: c.id, cwd: c.root, nodes: [], created_at: NOW - 60000, team: { opts: { budget_usd: 1000 } } };
      const usd = summarize(m, { now: NOW }).cost.usd;
      const rows = +m.telemetry.spend.reduce((a, r) => a + r.cost_usd, 0).toFixed(4);
      assert.equal(taskSpend(task), usd, 'taskSpend');
      assert.equal(budgetStatus(task).spend, usd, 'budgetStatus.spend');
      assert.equal(rows, usd, 'sum of row costs');
      assert.equal(m.telemetry.spent_usd, usd, 'telemetry.spent_usd');
    }
  } finally {
    if (was === undefined) delete process.env.HARNESS_TASKS_DIR; else process.env.HARNESS_TASKS_DIR = was;
    for (const c of cases) rmSync(c.root, { recursive: true, force: true });
  }
});

test('F2 records: judge verdict and attempt (rejected and accepted), item progress/agents, card stage', () => {
  const rej = story(metrics(withTelemetry({ judge: { P2: { score: 61, reason: 'no test', attempt: 1, verdict: 'reject' } } }), { now: NOW }), 'P2').judge;
  assert.deepEqual([rej.verdict, rej.attempt, rej.score], ['reject', 1, 61]);
  const acc = story(metrics(withTelemetry({ judge: { P2: { score: 91, attempt: 2, verdict: 'accept' } } }), { now: NOW }), 'P2').judge;
  assert.deepEqual([acc.verdict, acc.attempt, acc.score], ['accept', 2, 91]);

  const m = withTelemetry({});
  m.packages[0] = card('P1', 'module a', 'running', {
    child: { nodes: [ms('plan:1', 'done'), ms('setgoal:1', 'done'), ms('implement:1', 'running'), ms('test:1', 'pending')] },
  });
  const x = metrics(m, { now: NOW });
  assert.deepEqual(story(x, 'P1').progress, { done: 2, total: 4 });
  assert.equal(story(x, 'P1').agents, 1);
  assert.equal(story(x, 'P2').progress, null, 'no child run: unknown, blank');
  assert.equal(story(x, 'P2').agents, null);

  const w = demo();
  w.packages[2] = card('P2', 'module b', 'pending', { child: { nodes: [ms('ask:1', 'waiting_human', { questions: ['which db?'] })] } });
  w.packages[3] = card('D1', 'defect D1', 'pending', { child: { nodes: [ms('qa:1', 'waiting_human')] } });
  const cards = summarize(w, { now: NOW }).you.cards;
  assert.deepEqual(cards.map((c) => c.stage), ['ask', 'qa']);
});

// E-aa89e144 (2026-12-22): a STORY's forwarded tm_ask (ask:story-PLAN-F2:1) sits on the task's own
// graph; its card was keyed to the EPIC and titled "a step", so the pane's ANSWER page found no card
// for PLAN-F2 and showed no question. The card belongs to the asking STORY and carries its question.
test('summarize: a waiting story ask on the task graph is that STORY\'s card, with its question', () => {
  const m = collectFromRaw(tmpdir(), 'aa89e144-0000-0000-0000-000000000000', {
    run_id: 'aa89e144-0000-0000-0000-000000000000', request: 'r', flow: 'develop', size: 'L',
    nodes: [{ node_id: 'ask:story-PLAN-F2:1', stage: 'ask', state: 'waiting_human', waiting_since: NOW,
      story_key: 'E-aa89e144/PLAN-F2', ask_id: 'a1', questions: [{ question: 'Where is the prior F2 PRD?', to: 'requester' }] }],
  });
  const s = summarize(m, { now: NOW });
  assert.deepEqual(s.you.items, ['PLAN-F2']);
  const [c] = s.you.cards;
  assert.equal(c.key, 'E-aa89e144/PLAN-F2');
  assert.equal(c.who, 'PLAN-F2');
  assert.equal(c.title, 'PLAN-F2');
  assert.equal(c.question, 'Where is the prior F2 PRD?');
  assert.equal(c.stage, 'ask');
});
