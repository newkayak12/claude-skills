// taskmanager-fanout.mjs - tm_open with several items and no size: the parent record, its roll-up for tm_board/tm_status.
// Split out of taskmanager-handlers.mjs (1,500-line cap). Handler functions come in as arguments (no import back into handlers).
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadRunAt } from './graph.mjs';
import { taskFigure } from './drivercost.mjs';
import { docPaths, epicKey, epicPhase, epicTicketState } from './tickets.mjs';
import { fanoutPath, taskDir, taskPath } from './taskstate.mjs';
import { readTeamConfig, resolveTeamOptions } from './teamconfig.mjs';
import { taskName } from './names.mjs';
import { writeAtomic } from './store.mjs';
import { requestBesideRequests, requestText } from './taskmanager-stages.mjs';
import { managerState, taskState } from './taskmanager-drivers.mjs';

// A fan-out parent's state from its children: running until every child is terminal, then complete
// only when each completed and merged; any partial/failed/cancelled child or unmerged branch is partial.
function fanoutState(children) {
  if (children.some((c) => !['complete', 'partial', 'failed', 'cancelled'].includes(c.state))) return 'running';
  return children.every((c) => c.state === 'complete' && !(c.merge && c.merge.ok === false)) ? 'complete' : 'partial';
}

function fanoutSums(children) {
  const sum = (k) => children.reduce((n, c) => n + ((c.cost && c.cost[k]) || 0), 0);
  return { usd: +sum('usd').toFixed(4), turns: sum('turns'), sessions: sum('sessions') };
}

function fanoutConflicts(children) {
  return children.filter((c) => c.merge && c.merge.ok === false)
    .map((c) => ({ task_id: c.task_id, key: c.key, files: c.merge.conflicts || [], reason: c.merge.reason || null }));
}

// One child's row in a parent roll-up; `state` is read by the caller (tm_status services the child first).
function fanoutChildRow(id, state, extra = {}) {
  const t = loadRunAt(taskPath(id));
  if (!t) return { task_id: id, key: epicKey(id), state: 'missing', cost: null, report_path: null, merge: null };
  const figure = taskFigure(taskDir(id), t);
  const report = docPaths(t).report;
  return {
    task_id: id, key: epicKey(id), name: taskName(t), state: state || taskState(t).state,
    cost: { usd: figure.spend, turns: figure.live.turns, sessions: figure.live.sessions },
    report_path: report, report_exists: existsSync(report),
    merge: (t.harness_run && t.harness_run.merge) || null,
    hold: t.hold || null,
    ...extra,
  };
}

export function fanoutBoard(f) {
  const children = f.children.map((id) => {
    const t = loadRunAt(taskPath(id));
    return { ...fanoutChildRow(id), ...(t ? { ticket_state: epicTicketState(t), phase: epicPhase(t) } : {}) };
  });
  return { key: epicKey(f.parent_id), kind: 'fanout', parent_id: f.parent_id, title: String(f.request_title || '').slice(0, 80), state: fanoutState(children), cost: fanoutSums(children), children, conflicts: fanoutConflicts(children) };
}

// statusOf(task_id) is the handlers' toolStatus.
export function fanoutStatus(f, statusOf) {
  const children = f.children.map((id) => {
    let s = null;
    try { s = statusOf({ task_id: id }); } catch { /* a cleaned child reads as missing */ }
    return fanoutChildRow(id, s && s.state, s && s.partial_reasons ? { partial_reasons: s.partial_reasons } : {});
  });
  return { parent_id: f.parent_id, key: epicKey(f.parent_id), kind: 'fanout', cwd: f.cwd, state: fanoutState(children), counts: children.reduce((c, x) => ({ ...c, [x.state]: (c[x.state] || 0) + 1 }), {}), cost: fanoutSums(children), children, conflicts: fanoutConflicts(children) };
}

// tm_open with several items and no size: one size-S task per item, each with its own worktree,
// branch, driver and daemon, grouped under a parent record (fanout.json; no task.json, so no
// daemon, ledger or push hold of its own). The parent budget is split evenly across the items that
// do not carry their own budget_usd; every other argument passes to each child unchanged.
// openOne(args, event, parentId) is the handlers' openTaskAndMaybePin.
export async function openFanOut(a, openOne) {
  const items = a.requests;
  const texts = items.map(requestText);
  if (texts.some((t) => String(t).trim() === '')) throw new Error('tm_open requests: every item needs a non-empty request');
  const title = a.request != null && String(a.request).trim() !== '' ? requestBesideRequests(a.request, items).title : null;
  const T = resolveTeamOptions(a, readTeamConfig(resolve(String(a.cwd))).config).opts;
  const parentUsd = T.budget_usd != null ? T.budget_usd : null;
  const split = items.map((it) => (it && typeof it === 'object' && typeof it.budget_usd === 'number' ? it.budget_usd : (parentUsd != null ? parentUsd / items.length : null)));
  const parentId = randomUUID();
  const { requests: _r, request: _q, size: _s, budget_usd: _b, name: _n, parent_id: _p, ...shared } = a;
  const opened = [];
  const writeParent = () => writeAtomic(fanoutPath(parentId), { parent_id: parentId, kind: 'fanout', cwd: resolve(String(a.cwd)), created_at: Date.now(), request_title: title || texts[0].split('\n')[0].slice(0, 120), children: opened.map((c) => c.task_id), budget_usd: parentUsd, budget_split: split });
  let first = null;
  for (let i = 0; i < items.length; i++) {
    try {
      const { task, delegated } = await openOne({ ...shared, request: texts[i], ...(split[i] != null ? { budget_usd: split[i] } : {}) }, 'tm_open', parentId);
      first = first || task;
      opened.push({ task_id: task.run_id, key: epicKey(task.run_id), docs_dir: docPaths(task).dir, state: delegated && delegated.state ? delegated.state : managerState(task).state, budget_usd: split[i], worktree: task.harness_run ? task.harness_run.cwd : null, branch: task.harness_run ? task.harness_run.branch || null : null });
    } catch (e) {
      if (opened.length) { writeParent(); e.message = `${e.message} (fan-out item ${i + 1} of ${items.length} failed; already open: ${opened.map((c) => c.task_id).join(', ')})`; }
      throw e;
    }
  }
  writeParent();
  return {
    parent_id: parentId,
    parent_key: epicKey(parentId),
    task_ids: opened.map((c) => c.task_id),
    children: opened,
    budget: { parent_usd: parentUsd, split },
    ...(first.context_from_unresolved ? { context_from_unresolved: first.context_from_unresolved } : {}),
    ...(first.carryover_candidates ? { carryover_candidates: first.carryover_candidates } : {}),
    ...(first.team && first.team.notes && first.team.notes.length ? { notes: first.team.notes } : {}),
  };
}
