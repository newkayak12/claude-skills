#!/usr/bin/env node
// answer.mjs - the engine side of the teams pane's answer mode (the pane runs it through $.process.run and
// writes no task file). It reads the cards waiting on a person and answers one through toolAnswer, the code the
// tm_answer tool runs, so an answer from the pane, tm_answer and tm_submit are the same write.
//
//   node answer.mjs --card --task <id> [--story <Pn> | --key <card key>] [--tasks-dir <dir>]
//       prints { ok: true, task_id, cards: [{ key, node_id, title, story_key, ask_id, since,
//         questions: [{ question, question_lines, why, options, default }] }] }
//       the waiting ASK cards only (an ask card's own key is what tm_submit needs; `you.cards[].key` is the STORY's);
//       question is verbatim (decisions[] sends it back), question_lines is it split for display, options are
//       labels, default is the question's own or the first option or null, why is text or null, story_key is
//       E-x/<Pn> or null for a manager card;
//       { ok: false, reason } when none matches
//   node answer.mjs --answer --task <id> --key <ask card key> --decisions '<[{question, chose}]>' [--tasks-dir <dir>]
//       prints { ok: true, key, node_id, state } once the engine accepted it, or { ok: false, reason } with the
//       engine's own refusal text; the card stays as it was on a refusal
//
// One JSON line on stdout, exit 0 for either answer (the pane reads `ok`); exit 2 only for a usage error.
// toolAnswer is imported from mcp/storyanswer.mjs: loading it opens no server and starts no daemon.

function arg(argv, name) { const i = argv.indexOf(name); return i < 0 ? undefined : argv[i + 1]; }

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const storyOfKey = (k) => (k ? String(k).split('/')[1] : undefined);

async function hasNodes(taskId) {
  const { taskPath } = await import('../mcp/taskstate.mjs');
  const { readFile } = await import('node:fs/promises');
  try { return JSON.parse(await readFile(taskPath(taskId), 'utf8')); } catch { return null; }
}

// A stage's option is a string or {option, consequence}; '' when it has no label.
function labelOf(o) {
  const v = o && typeof o === 'object' ? o.option : o;
  return v !== null && typeof v !== 'object' && v !== undefined && String(v).trim() ? String(v) : '';
}

// For display only: the question's own default, else the first option.
function defaultOf(d, options) {
  if (d && typeof d === 'object' && d.option !== undefined) return labelOf(d) || options[0] || null;
  if (d === undefined || d === null || (typeof d === 'string' && !d.trim())) return options[0] || null;
  return typeof d === 'string' ? d : JSON.stringify(d);
}

// The question as display lines: its own newlines, plus a break before each inline "1. ", "2. " item
// when they count up from 1 and there are at least two (so "version 2. 3 retries" stays whole).
function linesOf(text) {
  const starts = [];
  for (const m of text.matchAll(/(?<!\S)(\d+)\.[ \t]+(?=\S)/g)) if (Number(m[1]) === starts.length + 1) starts.push(m.index);
  const cuts = starts.length > 1 ? [0, ...starts, text.length] : [0, text.length];
  const lines = cuts.slice(1).flatMap((end, i) => text.slice(cuts[i], end).split(/\r?\n/)).map((l) => l.trim()).filter(Boolean);
  return lines.length ? lines : [text];
}

function questionView(q) {
  const question = String((q && (q.question || q.unknown)) || '');
  const options = Array.isArray(q && q.options) ? q.options.map(labelOf).filter(Boolean) : [];
  const why = q && typeof q.why === 'string' ? q.why.trim() : '';
  return { question, question_lines: linesOf(question), why: why || null, options, default: defaultOf(q && q.default, options) };
}

// The STORY that goes on once the card is answered; null for a manager (TASK) card, whose answer may
// stop the stage instead.
function storyKeyOf(c) {
  if (c.story_key) return c.story_key;
  const [epic, pid] = String(c.key).split('/');
  return pid === 'TASK' ? null : `${epic}/${pid}`;
}

// One waiting ask card as the pane draws it: its own key, and per question everything a person decides from.
function cardView(c) {
  return {
    key: c.key, node_id: c.node_id, title: c.title || '', story_key: storyKeyOf(c), ask_id: c.ask_id || null, since: c.since || null,
    questions: (c.questions || []).map(questionView).filter((q) => q.question),
  };
}

async function main(argv) {
  const tasksDir = arg(argv, '--tasks-dir');
  if (tasksDir) process.env.HARNESS_TASKS_DIR = tasksDir;
  const task = arg(argv, '--task');
  const key = arg(argv, '--key');
  if (!task || (!argv.includes('--card') && !argv.includes('--answer'))) {
    process.stderr.write('usage: node answer.mjs --card --task <id> [--story <Pn> | --key <card key>] | --answer --task <id> --key <card key> --decisions <json>\n');
    process.exitCode = 2;
    return;
  }

  if (argv.includes('--card')) {
    const raw = await hasNodes(task);
    if (raw && !Array.isArray(raw.nodes)) return out({ ok: false, reason: `${task} has no nodes yet: nothing to answer` });
    const { toolInbox } = await import('../mcp/taskmanager-handlers.mjs');
    const story = arg(argv, '--story');
    let cards = [];
    try { cards = toolInbox({ task_id: task }).cards.filter((c) => c.stage === 'ask'); } catch (e) { return out({ ok: false, reason: String((e && e.message) || e) }); }
    const mine = cards.filter((c) => (key ? c.key === key : story ? (storyOfKey(c.key) === story || storyOfKey(c.story_key) === story) : true));
    if (!mine.length) return out({ ok: false, reason: `no ask card waiting${key ? ` as ${key}` : story ? ` for ${story}` : ''} in ${task}` });
    return out({ ok: true, task_id: task, cards: mine.map(cardView) });
  }

  if (!key) { process.stderr.write('usage: --answer needs --key <ask card key>\n'); process.exitCode = 2; return; }
  let decisions;
  const raw = arg(argv, '--decisions');
  if (raw !== undefined) {
    try { decisions = JSON.parse(raw); } catch { return out({ ok: false, reason: '--decisions is not valid JSON' }); }
  }
  const { toolAnswer } = await import('../mcp/storyanswer.mjs');
  out(toolAnswer({ task_id: task, key, decisions }));
}

main(process.argv.slice(2)).catch((e) => { out({ ok: false, reason: String((e && e.message) || e) }); });
