#!/usr/bin/env node
// Skill-path retrieval evaluation: scores the query skill's retrieval procedures
// against the engine alone on a vault's questions.
//
//   node knowledge/scripts/query-eval.mjs --root <vault> --provider hash|ollama [--model <m>]
//     --arm baseline|rrf|rerank|rrf-rerank|depth|hyde|decompose|rewrite|neighbors [--limit N] [--salt <s>] [--max-total-usd <usd>]
//     --cache <dir> --out <file.json> [--procedures <file>] [--seed-db <index.sqlite>]
//     [--graph-expand off|auto|on] [--weights pinned|store] [--neighbors-gate always|sides]
//
// --weights pinned (default) searches with lexical weight 0.3; store passes no
// weight, so the store's calibration entry or the engine default applies. The
// output's `expansion` counts what graph expansion did in the limit-8 searches.
//   node knowledge/scripts/query-eval.mjs compare <a.json> <b.json>
//
// The model makes two decisions only: the paraphrases (rrf) and the order of the
// candidates (rerank). Search, fusion, id hygiene and scoring are plain code. Every
// model answer is cached under --cache, so a re-run reproduces its numbers exactly.
// Exit codes: 0 done, 1 error, 3 stopped at --max-total-usd (partial result written).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIndex, getDocument, graphNeighbors, searchIndex } from './sqlite-knowledge.mjs';

const ARMS = ['baseline', 'rrf', 'rerank', 'rrf-rerank', 'depth', 'hyde', 'decompose', 'rewrite', 'neighbors'];
const GATES = ['always', 'sides'];
const NEIGHBOR_SEEDS = 2;
const NEIGHBOR_LIMIT = 25;
// Question markers that suggest a multi-note answer (gate sides); the only place the list is defined.
const SIDE_MARKERS = ['차이', '비교', '관계', '순서', '어떤', 'vs', 'versus', 'difference', 'compare', 'between', 'relation', 'before', 'after'];
const SECTIONS = {
  rrf: '## Multi-query RRF',
  rerank: '## Evidence rerank',
  hyde: '## HyDE',
  decompose: '## Decompose',
  rewrite: '## Conversational rewrite',
};
const DEFAULT_PROCEDURES = fileURLToPath(new URL('../skills/query/references/retrieval-procedures.md', import.meta.url));
const FLAGS = {
  '--root': 'root',
  '--provider': 'provider',
  '--model': 'model',
  '--arm': 'arm',
  '--limit': 'limit',
  '--salt': 'salt',
  '--max-total-usd': 'maxTotalUsd',
  '--cache': 'cache',
  '--out': 'out',
  '--procedures': 'procedures',
  '--seed-db': 'seedDb',
  '--graph-expand': 'graphExpand',
  '--neighbors-gate': 'neighborsGate',
  '--weights': 'weights',
};
const EXPANSIONS = ['off', 'auto', 'on'];
const WEIGHTS = ['pinned', 'store'];
const RRF_K = 60; // score = 1 / (60 + rank)
const RRF_SEARCH_LIMIT = 20;
const RRF_TOP = 10;
const RERANK_DEPTH = 10;
const RERANK_SEARCH_LIMIT = 20;
const EVIDENCE_CHARS = 1500;
const CALL_BUDGET_USD = '0.50';
const CLAUDE_MODEL = 'sonnet';
const SCHEMAS = {
  rrf: { type: 'object', properties: { paraphrases: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2 } }, required: ['paraphrases'] },
  rerank: { type: 'object', properties: { order: { type: 'array', items: { type: 'string' } } }, required: ['order'] },
  hyde: { type: 'object', properties: { passage: { type: 'string' } }, required: ['passage'] },
  decompose: { type: 'object', properties: { subquestions: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 } }, required: ['subquestions'] },
  rewrite: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
};

class BudgetStop extends Error {}

// ---- pure helpers -----------------------------------------------------------

// First-occurrence order of distinct notes (a chunk counts for its note).
function distinctNotes(results) {
  const seen = new Set();
  const notes = [];
  for (const result of results) {
    const noteId = result.note_id || (result.kind === 'note' ? result.id : null);
    if (noteId && !seen.has(noteId)) {
      seen.add(noteId);
      notes.push(noteId);
    }
  }
  return notes;
}

// lists: arrays of note ids, best first. Returns the top notes by sum of 1/(60 + rank).
function rrfFuse(lists, top = RRF_TOP) {
  const scores = new Map();
  for (const list of lists) {
    list.forEach((id, index) => scores.set(id, (scores.get(id) || 0) + 1 / (RRF_K + index + 1)));
  }
  const order = new Map([...scores.keys()].map((id, index) => [id, index]));
  return [...scores.keys()]
    .sort((left, right) => scores.get(right) - scores.get(left) || order.get(left) - order.get(right))
    .slice(0, top);
}

// The question first, then each sub-question that is not the question itself.
const decomposeQueries = (question, subquestions) => [question, ...subquestions.filter((sub) => sub !== question)];

// Only given ids, each once; missing ids appended in input order, unknown ids dropped.
function applyOrder(given, order) {
  const allowed = new Set(given);
  const out = [];
  for (const id of Array.isArray(order) ? order : []) {
    if (allowed.has(id) && !out.includes(id)) out.push(id);
  }
  return [...out, ...given.filter((id) => !out.includes(id))];
}

const rankOf = (list, id, within) => {
  const index = list.indexOf(id);
  return index >= 0 && index < within ? index + 1 : null;
};
const rankedRequired = (list, required, within) => required.map((id) => rankOf(list, id, within));

function computeMetrics(questions) {
  const n = questions.length;
  const share = (count) => (n ? count / n : 0);
  const required = questions.reduce((sum, question) => sum + question.ranks.length, 0);
  const at = (question, k) => (k === 5 ? question.ranks5 : question.ranks);
  const count = (k) => questions.reduce((sum, question) => sum + at(question, k).filter((rank) => rank !== null).length, 0);
  const some = (k) => questions.filter((question) => at(question, k).some((rank) => rank !== null)).length;
  const all = (k) => questions.filter((question) => at(question, k).length && at(question, k).every((rank) => rank !== null)).length;
  const reciprocal = questions.reduce((sum, question) => sum + (question.first_rank ? 1 / question.first_rank : 0), 0);
  return {
    found_at_5: share(some(5)),
    found_at_8: share(some(8)),
    all_at_5: share(all(5)),
    all_at_8: share(all(8)),
    recall_at_5: required ? count(5) / required : 0,
    recall_at_8: required ? count(8) / required : 0,
    mrr_at_8: share(reciprocal),
  };
}

const SIDE_PATTERN = new RegExp(SIDE_MARKERS.map((marker) => (/^[a-z]+$/.test(marker) ? `\\b${marker}\\b` : marker)).join('|'), 'i');
const gateOpen = (gate, question) => gate === 'always' || SIDE_PATTERN.test(question);

// Neighbour notes take the last slots of the window, at most half of it; ones already in the kept head are skipped.
function appendNeighbors(list, neighbors, window) {
  const head = list.slice(0, window);
  const fresh = [...new Set(neighbors)].filter((id) => !head.includes(id));
  const count = Math.min(fresh.length, Math.floor(window / 2));
  const kept = head.slice(0, window - count);
  return [...kept, ...fresh.filter((id) => !kept.includes(id)).slice(0, count)];
}

// Graph node ids are 'note:<id>' (or the bare id); seeds and results here are bare note ids.
const bare = (id) => String(id).replace(/^note:/, '');
const graphOf = (graph, seed) => {
  const found = graph(`note:${bare(seed)}`);
  return found.node ? found : graph(bare(seed));
};
const otherEnds = (result, seed) => result.edges
  .map((edge) => [edge.source?.id, edge.target?.id].find((id) => id && id !== result.node?.id && bare(id) !== seed))
  .filter(Boolean);
// Notes one edge from the top seeds, plus notes behind a concept node (one bridge hop), as bare note ids.
function collectNeighbors(seeds, graph, isNote) {
  const out = [];
  const add = (id) => { if (!out.includes(id) && isNote(id)) out.push(id); };
  for (const seed of seeds.slice(0, NEIGHBOR_SEEDS).map(bare)) {
    for (const id of otherEnds(graphOf(graph, seed), seed)) {
      if (isNote(bare(id))) add(bare(id));
      else for (const far of otherEnds(graph(id), seed)) add(bare(far));
    }
  }
  return out;
}

const splitMetrics = (questions) => {
  const part = (items) => ({ n: items.length, ...computeMetrics(items) });
  return {
    single: part(questions.filter((question) => question.required_count <= 1)),
    multi: part(questions.filter((question) => question.required_count > 1)),
  };
};

// records: {required, graph}, `graph` the search reply's graph_expand. Reached
// notes are the kept and the dropped ones; a right answer is a required note,
// counted as dropped whatever the reason. A precision of nothing is null.
function expansionStats(records) {
  const stats = {
    opened: 0, reached: 0, kept: 0, kept_right: 0, precision: null,
    placed: 0, placed_right: 0, placed_precision: null, dropped_right: 0, kept_not_placed_right: 0,
  };
  for (const { required, graph } of records) {
    if (!graph) continue;
    const right = (ids) => ids.filter((id) => required.includes(id)).length;
    const dropped = graph.dropped.map((item) => item.id);
    stats.opened += graph.gate.open ? 1 : 0;
    stats.reached += graph.kept_ids.length + dropped.length;
    stats.kept += graph.kept_ids.length;
    stats.kept_right += right(graph.kept_ids);
    stats.placed += graph.placed_ids.length;
    stats.placed_right += right(graph.placed_ids);
    stats.dropped_right += right(dropped);
    stats.kept_not_placed_right += right(graph.kept_ids.filter((id) => !graph.placed_ids.includes(id)));
  }
  if (stats.kept) stats.precision = stats.kept_right / stats.kept;
  if (stats.placed) stats.placed_precision = stats.placed_right / stats.placed;
  return stats;
}

const firstRankOf = (ranks) => {
  const hit = ranks.filter((rank) => rank !== null);
  return hit.length ? Math.min(...hit) : null;
};

// ---- model calls ------------------------------------------------------------

function readSection(file, arm) {
  const heading = SECTIONS[arm];
  const lines = (existsSync(file) ? readFileSync(file, 'utf8') : '').split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start < 0) throw new Error(`Missing section "${heading}" in ${file}`);
  let end = lines.findIndex((line, index) => index > start && /^## /.test(line));
  if (end < 0) end = lines.length;
  return lines.slice(start, end).join('\n').trim();
}

function createModel({ cache, salt, maxTotalUsd }) {
  mkdirSync(cache, { recursive: true });
  const cwd = mkdtempSync(join(tmpdir(), 'query-eval-cwd-'));
  const state = { calls: 0, hits: 0, cost: 0, cwd };
  state.ask = (kind, section, question, ids, prompt) => {
    const key = createHash('sha256')
      .update([CLAUDE_MODEL, salt, section, question, ids.join(',')].join('\u0000'))
      .digest('hex');
    const file = join(cache, `${key}.json`);
    if (existsSync(file)) {
      state.hits += 1;
      return JSON.parse(readFileSync(file, 'utf8')).answer;
    }
    if (maxTotalUsd !== null && state.cost >= maxTotalUsd) throw new BudgetStop();
    const args = [
      '-p', prompt,
      '--model', CLAUDE_MODEL,
      '--output-format', 'json',
      '--json-schema', JSON.stringify(SCHEMAS[kind]),
      '--tools', '',
      '--no-session-persistence',
      '--setting-sources', '',
      '--strict-mcp-config',
      '--max-budget-usd', CALL_BUDGET_USD,
    ];
    const child = spawnSync(process.env.QUERY_EVAL_CLAUDE || 'claude', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    state.calls += 1;
    if (child.error || child.status !== 0) {
      throw new Error(`claude call failed: ${child.error?.message || child.stderr || `exit ${child.status}`}`);
    }
    const reply = JSON.parse(child.stdout);
    const cost = Number(reply.total_cost_usd) || 0;
    state.cost += cost;
    let answer = reply.structured_output;
    if (answer === undefined) answer = typeof reply.result === 'string' ? JSON.parse(reply.result) : reply.result;
    writeFileSync(file, JSON.stringify({ answer, cost_usd: cost }));
    if (maxTotalUsd !== null && state.cost > maxTotalUsd) throw new BudgetStop();
    return answer;
  };
  return state;
}

const paraphrasePrompt = (section, question) => `${section}\n\nQuestion: ${question}\n\nReturn JSON {"paraphrases": [string, string]}.`;
const rerankPrompt = (section, question, candidates) => `${section}\n\nQuestion: ${question}\n\nCandidates:\n${candidates
  .map(({ id, text }) => `### ${id}\n${text}`).join('\n\n')}\n\nReturn JSON {"order": [note ids]}.`;
const hydePrompt = (section, question) => `${section}\n\nQuestion: ${question}\n\nReturn JSON {"passage": string}.`;
const decomposePrompt = (section, question) => `${section}\n\nQuestion: ${question}\n\nReturn JSON {"subquestions": [string]}.`;
const rewritePrompt = (section, question, prior) => `${section}\n\nPrevious turn: ${prior ?? '(none)'}\n\nCurrent question: ${question}\n\nReturn JSON {"query": string}.`;

// ---- run --------------------------------------------------------------------

async function run(options) {
  const root = resolve(options.root);
  const ollamaUrl = process.env.OLLAMA_HOST || undefined;
  const work = mkdtempSync(join(tmpdir(), 'query-eval-'));
  const model = ['baseline', 'depth', 'neighbors'].includes(options.arm) ? null : createModel({ cache: resolve(options.cache), salt: options.salt, maxTotalUsd: options.maxTotalUsd });
  const sections = {};
  if (['hyde', 'decompose', 'rewrite'].includes(options.arm)) {
    sections[options.arm] = readSection(options.procedures, options.arm);
  } else if (options.arm !== 'baseline' && options.arm !== 'depth' && options.arm !== 'neighbors') {
    if (options.arm !== 'rerank') sections.rrf = readSection(options.procedures, 'rrf');
    if (options.arm !== 'rrf') sections.rerank = readSection(options.procedures, 'rerank');
  }
  const started = performance.now();
  const questions = [];
  let partial = false;
  const expansions = [];
  let fusionWeights = null;
  try {
    const db = join(work, 'index.sqlite');
    if (options.seedDb) {
      for (const suffix of ['', '-wal', '-shm']) {
        if (suffix === '' || existsSync(resolve(options.seedDb) + suffix)) copyFileSync(resolve(options.seedDb) + suffix, db + suffix);
      }
    }
    await buildIndex(root, { db, backend: 'sqlite', provider: options.provider, model: options.model, embedChars: null, ollamaUrl });
    const searchReply = async (query, limit) => {
      const found = await searchIndex(root, query, { db, backend: 'sqlite', ...(options.weights === 'pinned' ? { lexicalWeight: 0.3 } : {}), vectorPath: 'auto', ollamaUrl, limit, ...(options.graphExpand ? { graphExpand: options.graphExpand } : {}) });
      if (found.query_embedding?.applied === false) {
        throw new Error(`query embedding failed: ${found.query_embedding.error}`);
      }
      fusionWeights = found.fusion_weights;
      return found;
    };
    const search = async (query, limit) => (await searchReply(query, limit)).results;
    // The window of 8 that is scored, with what the graph step did there.
    const window8 = async (question, required) => {
      const found = await searchReply(question, 8);
      expansions.push({ required, graph: found.graph_expand });
      return distinctNotes(found.results);
    };
    const evidence = (id) => {
      const doc = getDocument(root, id, { db, backend: 'sqlite', kind: 'note' });
      return String(doc.results?.[0]?.text ?? '').slice(0, EVIDENCE_CHARS);
    };
    const isNote = (id) => Boolean(getDocument(root, id, { db, backend: 'sqlite', kind: 'note' }).results?.length);
    const neighborNotes = (seeds) => collectNeighbors(seeds, (id) => graphNeighbors(root, id, { db, backend: 'sqlite', limit: NEIGHBOR_LIMIT }), isNote);
    const records = readFileSync(join(root, '_knowledge/questions.jsonl'), 'utf8').split(/\r?\n/)
      .filter((line) => line.trim()).map((line) => JSON.parse(line));
    const selected = records.slice(0, options.limit ?? records.length);
    for (const [position, record] of selected.entries()) {
      const question = String(record.question).trim();
      const prior = position > 0 ? String(selected[position - 1].question).trim() : null;
      const required = record.required_note_ids || [];
      try {
        let list;
        let ranks5 = null;
        if (options.arm === 'baseline') {
          ranks5 = rankedRequired(distinctNotes(await search(question, 5)), required, 5);
          list = await window8(question, required);
        } else if (options.arm === 'neighbors') {
          const top5 = distinctNotes(await search(question, 5));
          list = await window8(question, required);
          const open = gateOpen(options.neighborsGate, question);
          const extra = open ? neighborNotes(list) : [];
          ranks5 = rankedRequired(open ? appendNeighbors(top5, extra, 5) : top5, required, 5);
          if (open) list = appendNeighbors(list, extra, 8);
        } else if (options.arm === 'depth') {
          list = distinctNotes(await search(question, RRF_SEARCH_LIMIT)).slice(0, RRF_TOP);
        } else if (options.arm === 'hyde') {
          const { passage } = model.ask('hyde', sections.hyde, question, [], hydePrompt(sections.hyde, question));
          list = distinctNotes(await search(passage, RRF_SEARCH_LIMIT)).slice(0, RRF_TOP);
        } else if (options.arm === 'decompose') {
          const { subquestions } = model.ask('decompose', sections.decompose, question, [], decomposePrompt(sections.decompose, question));
          const lists = [];
          for (const query of decomposeQueries(question, subquestions)) lists.push(distinctNotes(await search(query, RRF_SEARCH_LIMIT)));
          list = rrfFuse(lists);
        } else if (options.arm === 'rewrite') {
          const { query } = model.ask('rewrite', sections.rewrite, question, [`prior:${prior ?? ''}`], rewritePrompt(sections.rewrite, question, prior));
          list = distinctNotes(await search(query, RRF_SEARCH_LIMIT)).slice(0, RRF_TOP);
        } else {
          if (options.arm === 'rrf' || options.arm === 'rrf-rerank') {
            const { paraphrases } = model.ask('rrf', sections.rrf, question, [], paraphrasePrompt(sections.rrf, question));
            const lists = [];
            for (const query of [question, ...paraphrases.slice(0, 2)]) lists.push(distinctNotes(await search(query, RRF_SEARCH_LIMIT)));
            list = rrfFuse(lists);
          } else {
            list = distinctNotes(await search(question, RERANK_SEARCH_LIMIT)).slice(0, RERANK_DEPTH);
          }
          if (options.arm !== 'rrf') {
            const given = list.slice(0, RERANK_DEPTH);
            const candidates = given.map((id) => ({ id, text: evidence(id) }));
            const { order } = model.ask('rerank', sections.rerank, question, given, rerankPrompt(sections.rerank, question, candidates));
            list = applyOrder(given, order);
          }
        }
        const ranks = rankedRequired(list, required, 8);
        questions.push({
          id: record.id,
          required_count: required.length,
          first_rank: firstRankOf(ranks),
          ranks,
          ranks5: ranks5 ?? rankedRequired(list, required, 5),
        });
      } catch (error) {
        if (error instanceof BudgetStop) {
          partial = true;
          break;
        }
        throw error;
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
    if (model) rmSync(model.cwd, { recursive: true, force: true });
  }
  const metrics = computeMetrics(questions);
  return {
    provider: options.provider,
    model: options.model ?? null,
    arm: options.arm,
    salt: options.salt,
    vault: root,
    n: questions.length,
    partial,
    graph_expand: options.graphExpand ?? null,
    neighbors_gate: options.arm === 'neighbors' ? options.neighborsGate : null,
    weights: options.weights,
    fusion_weights: fusionWeights,
    expansion: expansionStats(expansions),
    metrics,
    metrics_by_size: splitMetrics(questions),
    questions: questions.map(({ id, required_count, first_rank, ranks, ranks5 }) => ({ id, required_count, first_rank, ranks, ranks5 })),
    model_calls: model?.calls ?? 0,
    cache_hits: model?.hits ?? 0,
    cost_usd: Number((model?.cost ?? 0).toFixed(6)),
    latency_ms: Math.round(performance.now() - started),
  };
}

// ---- output -----------------------------------------------------------------

const f3 = (value) => Number(value).toFixed(3);
const label = (result) => (result.provider === 'ollama' ? result.model || 'ollama' : result.provider);

function tableRows(result) {
  const m = result.metrics;
  return `| ${label(result)} | ${result.arm} | ${f3(m.found_at_5)} | ${f3(m.found_at_8)} | ${f3(m.mrr_at_8)} | ${f3(m.all_at_8)} | ${f3(m.recall_at_8)} | - | - | - | ${result.model_calls} | ${result.latency_ms} |`;
}

function compare(aFile, bFile) {
  const a = JSON.parse(readFileSync(aFile, 'utf8'));
  const b = JSON.parse(readFileSync(bFile, 'utf8'));
  for (const key of ['provider', 'model', 'vault']) {
    if (a[key] !== b[key]) throw new Error(`Cannot compare: ${key} differs (${a[key]} vs ${b[key]})`);
  }
  const rank = (value) => (value === null || value === undefined ? 9 : value);
  const second = new Map(b.questions.map((question) => [question.id, question]));
  let wins = 0;
  let losses = 0;
  let ties = 0;
  for (const question of a.questions) {
    const other = second.get(question.id);
    if (!other) continue;
    const before = rank(question.first_rank);
    const after = rank(other.first_rank);
    if (after < before) wins += 1;
    else if (after > before) losses += 1;
    else ties += 1;
  }
  const lines = ['| metric | a | b | delta |', '|---|---|---|---|'];
  for (const key of ['found_at_5', 'found_at_8', 'all_at_8', 'mrr_at_8', 'recall_at_5', 'recall_at_8']) {
    lines.push(`| ${key} | ${f3(a.metrics[key])} | ${f3(b.metrics[key])} | ${f3(b.metrics[key] - a.metrics[key])} |`);
  }
  lines.push('', `${a.arm} -> ${b.arm}: wins ${wins}, losses ${losses}, ties ${ties}`);
  return lines.join('\n');
}

function parseArgs(argv) {
  const options = { salt: '', maxTotalUsd: null, limit: null, procedures: DEFAULT_PROCEDURES };
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    if (!Object.hasOwn(FLAGS, flag)) throw new Error(`Unknown argument: ${flag}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} requires a value`);
    options[FLAGS[flag]] = value;
  }
  for (const flag of ['--root', '--provider', '--arm', '--cache', '--out']) {
    if (options[FLAGS[flag]] === undefined) throw new Error(`${flag} is required`);
  }
  if (!['hash', 'ollama'].includes(options.provider)) throw new Error('--provider must be one of hash, ollama');
  if (!ARMS.includes(options.arm)) throw new Error(`--arm must be one of ${ARMS.join(', ')}`);
  if (options.neighborsGate !== undefined && options.arm !== 'neighbors') throw new Error('--neighbors-gate needs --arm neighbors');
  options.neighborsGate ??= 'always';
  if (!GATES.includes(options.neighborsGate)) throw new Error(`--neighbors-gate must be one of ${GATES.join(', ')}`);
  if (options.graphExpand !== undefined && !EXPANSIONS.includes(options.graphExpand)) throw new Error(`--graph-expand must be one of ${EXPANSIONS.join(', ')}`);
  options.weights ??= 'pinned';
  if (!WEIGHTS.includes(options.weights)) throw new Error(`--weights must be one of ${WEIGHTS.join(', ')}`);
  if (options.seedDb !== undefined && !existsSync(options.seedDb)) throw new Error(`--seed-db not found: ${options.seedDb}`);
  if (options.limit !== null) options.limit = Number(options.limit);
  if (options.limit !== null && !(Number.isInteger(options.limit) && options.limit > 0)) throw new Error('--limit must be a positive integer');
  if (options.maxTotalUsd !== null) options.maxTotalUsd = Number(options.maxTotalUsd);
  if (options.maxTotalUsd !== null && !(options.maxTotalUsd >= 0)) throw new Error('--max-total-usd must be a number');
  return options;
}

async function main(argv) {
  if (argv[0] === 'compare') {
    if (argv.length !== 3) throw new Error('usage: compare <a.json> <b.json>');
    console.log(compare(argv[1], argv[2]));
    return 0;
  }
  const options = parseArgs(argv);
  const result = await run(options);
  mkdirSync(dirname(resolve(options.out)), { recursive: true });
  writeFileSync(options.out, `${JSON.stringify(result, null, 2)}\n`);
  console.log('| provider | arm | found@5 | found@8 | MRR@8 | all@8 | recall@8 | d_found@5 | d_found@8 | d_MRR@8 | model calls | latency_ms |');
  console.log('|---|---|---|---|---|---|---|---|---|---|---|---|');
  console.log(tableRows(result));
  if (result.partial) console.log(`partial: stopped at --max-total-usd after ${result.n} questions`);
  return result.partial ? 3 : 0;
}

export {
  appendNeighbors, collectNeighbors, applyOrder, computeMetrics, expansionStats, gateOpen, splitMetrics, decomposeQueries,
  distinctNotes, readSection, rrfFuse,
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (error) => {
    console.error(error.message);
    process.exit(1);
  });
}
