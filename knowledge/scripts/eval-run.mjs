#!/usr/bin/env node
// Shared retrieval evaluation: index a vault in a temporary database, score its
// questions at k=5 and k=8, time the searches, write one JSON file.
//
//   node knowledge/scripts/eval-run.mjs --root <vault> --provider <hash|ollama|openai>
//     [--model <name>] --lexical-weight <0..1> [--embed-chars <n>]
//     [--vector-path auto|vec0|js] [--split all|dev|holdout] [--baseline <file>] --out <file>
//   node knowledge/scripts/eval-run.mjs compare <before.json> <after.json>
//
// A run prints one table: recall@5, recall@8 and MRR@8 per split, one-shot
// latency (a new process per question), resident latency (end_to_end) and index
// size, then recall@5 per question group when the questions have groups.
// `compare` reads two --out files and prints before/after/delta, the conditions
// that differ and, per k, the questions that improved or regressed. It needs no
// vault or provider; another vault or split makes the verdict `incomparable`.
//
// The command line is fixed; ranking switches and thresholds arrive through env
// variables. The large latency vault (about 10,000 windows, outside the repository):
//
//   d=$(mktemp -d) && node -e "import('./knowledge/scripts/eval-run.mjs').then((m) => m.generateLatencyVault(process.argv[1], { windows: 10000, seed: 1 }))" "$d" && echo "$d"
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { loadavg, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ARTIFACT_PATHS } from './knowledge-paths.mjs';
import {
  buildIndex,
  compareToBaseline,
  evalQuestions,
  findKnowledgeRoot,
  searchIndex,
  textWindows,
} from './sqlite-knowledge.mjs';

const ENGINE = new URL('./sqlite-knowledge.mjs', import.meta.url).href;
const KS = [5, 8];
const ONE_SHOT_SAMPLES = 30;
const NEGATIVES = '_knowledge/negatives.jsonl';
const WINDOW_CHARS = 1800;
const MARKER = '_knowledge/eval-generated.json';
const FLAGS = {
  '--root': 'root',
  '--provider': 'provider',
  '--model': 'model',
  '--lexical-weight': 'lexicalWeight',
  '--embed-chars': 'embedChars',
  '--vector-path': 'vectorPath',
  '--split': 'split',
  '--baseline': 'baseline',
  '--out': 'out',
};
const CHOICES = {
  provider: ['hash', 'ollama', 'openai'],
  vectorPath: ['auto', 'vec0', 'js'],
  split: ['all', 'dev', 'holdout'],
};

// Runs in its own process so that no search, cache or open database precedes the
// timed one: each question is embedded and searched exactly once.
const TIMING_CHILD = `
  import { readFileSync } from 'node:fs';
  const { engine, root, questions, options } = JSON.parse(readFileSync(0, 'utf8'));
  const { searchIndex } = await import(engine);
  const times = [];
  for (const { id, question } of questions) {
    const start = performance.now();
    const found = await searchIndex(root, question, options);
    times.push([id, performance.now() - start]);
    if (found.query_embedding?.applied === false) {
      throw new Error('query embedding failed: ' + found.query_embedding.error);
    }
  }
  process.stdout.write(JSON.stringify(times));
`;

function parseArgs(argv) {
  const options = { vectorPath: 'auto', split: 'all' };
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    if (!Object.hasOwn(FLAGS, flag)) throw new Error(`Unknown argument: ${flag}`);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`${flag} requires a value`);
    options[FLAGS[flag]] = value;
  }
  for (const flag of ['--root', '--provider', '--lexical-weight', '--out']) {
    if (options[FLAGS[flag]] === undefined) throw new Error(`${flag} is required`);
  }
  for (const [name, allowed] of Object.entries(CHOICES)) {
    if (!allowed.includes(options[name])) {
      const flag = Object.keys(FLAGS).find((key) => FLAGS[key] === name);
      throw new Error(`${flag} must be one of ${allowed.join(', ')}`);
    }
  }
  options.lexicalWeight = Number(options.lexicalWeight);
  if (!(options.lexicalWeight >= 0 && options.lexicalWeight <= 1)) {
    throw new Error('--lexical-weight must be a ratio from 0 to 1');
  }
  if (options.embedChars !== undefined) {
    options.embedChars = Number(options.embedChars);
    if (!Number.isInteger(options.embedChars) || options.embedChars < 128 || options.embedChars > 32768) {
      throw new Error('--embed-chars must be an integer from 128 to 32768');
    }
  }
  return options;
}

const readLines = (path) => readFileSync(path, 'utf8').split(/\r?\n/).filter((line) => line.trim())
  .map((line) => JSON.parse(line));

// Nearest-rank percentiles, in milliseconds.
function percentiles(times) {
  const sorted = [...times].sort((left, right) => left - right);
  const at = (share) => (sorted.length ? Number(sorted[Math.ceil(share * sorted.length) - 1].toFixed(3)) : null);
  return { p50: at(0.5), p95: at(0.95) };
}

function timeFresh(payload) {
  const child = spawnSync(process.execPath, [...process.execArgv, '--input-type=module', '-e', TIMING_CHILD], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    // A cold pass must embed its queries, not read them from the query cache.
    env: { ...process.env, KNOWLEDGE_CACHE: 'off' },
  });
  if (child.status !== 0) {
    throw new Error(`timing process failed: ${child.stderr || child.error?.message || child.signal}`);
  }
  return new Map(JSON.parse(child.stdout));
}

// Identifies the engine: every sqlite-*.mjs beside the entry but the tests, framed as hashVault frames files.
function hashEngine() {
  const directory = dirname(fileURLToPath(ENGINE));
  const hash = createHash('sha256');
  for (const name of readdirSync(directory).filter((file) => /^sqlite-.*(?<!\.test)\.mjs$/.test(file)).sort()) {
    const content = readFileSync(join(directory, name));
    hash.update(`${name}\0${content.length}\0`).update(content);
  }
  return hash.digest('hex');
}

// Identifies the vault by the files as written, so two engines that assemble
// documents differently still agree on which vault they measured.
function hashVault(root) {
  const artifacts = Object.values(ARTIFACT_PATHS)
    .map((candidates) => candidates.find((path) => existsSync(join(root, path))));
  const catalog = join(root, ARTIFACT_PATHS.catalog[0]);
  const notes = existsSync(catalog) ? readLines(catalog).map((record) => record.path) : [];
  const hash = createHash('sha256');
  for (const path of [...artifacts, NEGATIVES, ...notes.sort()]) {
    if (!path || !existsSync(join(root, path))) continue;
    const content = readFileSync(join(root, path));
    hash.update(`${path}\0${content.length}\0`).update(content);
  }
  return hash.digest('hex');
}

async function run(options) {
  const load = Number(loadavg()[0].toFixed(2));
  const root = findKnowledgeRoot(resolve(options.root));
  const prior = options.baseline ? JSON.parse(readFileSync(options.baseline, 'utf8')) : null;
  if (prior && !KS.every((k) => prior.runs?.[k]?.questions)) {
    throw new Error(`--baseline must be an --out file holding runs for k=${KS.join(' and k=')}`);
  }
  const work = mkdtempSync(join(tmpdir(), 'eval-run-'));
  try {
    const db = join(work, 'index.sqlite');
    // Unset leaves the engine's default, for the build and the queries alike.
    const ollamaUrl = process.env.OLLAMA_HOST || undefined;
    const built = await buildIndex(root, {
      db,
      backend: 'sqlite',
      provider: options.provider,
      model: options.model,
      embedChars: options.embedChars ?? null,
      // Unset means the engine default here, whatever the store was calibrated to.
      calibration: false,
      ollamaUrl,
    });
    const index = {
      bytes: [db, `${db}-wal`].filter(existsSync).reduce((sum, path) => sum + statSync(path).size, 0),
      documents: built.documents,
    };
    const search = {
      db,
      backend: 'sqlite',
      lexicalWeight: options.lexicalWeight,
      vectorPath: options.vectorPath,
      calibration: false,
      ollamaUrl,
    };
    const questions = readLines(join(root, '_knowledge/questions.jsonl'));

    // End to end first: the copies are taken before anything has searched.
    const copies = KS.map((k) => {
      const copy = join(work, `k${k}.sqlite`);
      for (const suffix of ['', '-wal']) {
        if (existsSync(db + suffix)) copyFileSync(db + suffix, copy + suffix);
      }
      return copy;
    });
    const cold = KS.map((k, index) => timeFresh({
      engine: ENGINE,
      root,
      questions: questions.map(({ id, question }) => ({ id: String(id), question })),
      options: { ...search, db: copies[index], limit: k },
    }));

    // A failed query embedding only shows on a direct search result, and
    // evalQuestions would score it as lexical. Every vector it needs is cached
    // here, so it makes no embedding call of its own.
    const embeddingCache = new Map();
    let direct = null;
    for (const { question } of questions) {
      direct = await searchIndex(root, question, { ...search, embeddingCache });
      if (direct.query_embedding?.applied === false) {
        throw new Error(`query embedding failed: ${direct.query_embedding.error}`);
      }
    }

    const runs = {};
    const byK = {};
    for (const [index, k] of KS.entries()) {
      let baseline = null;
      if (prior) {
        baseline = join(work, `baseline-k${k}.json`);
        writeFileSync(baseline, JSON.stringify(prior.runs[k]));
      }
      const { root: _root, database: _database, questions_path: _path, ...result } = await evalQuestions(root, {
        ...search, k, split: options.split, embeddingCache, baseline,
      });
      if (result.baseline) result.baseline.path = basename(options.baseline);
      runs[k] = result;

      const warm = [];
      for (const { question } of result.questions) {
        const start = performance.now();
        await searchIndex(root, question, { ...search, limit: k, embeddingCache });
        warm.push(performance.now() - start);
      }
      byK[k] = {
        search: percentiles(warm),
        end_to_end: percentiles(result.questions.map((item) => cold[index].get(item.question_id))),
      };
    }

    // One-shot: what one question costs when nothing is already running.
    const asked = runs[8].questions;
    const samples = Math.min(ONE_SHOT_SAMPLES, asked.length);
    const oneShot = Array.from({ length: samples }, (_, position) => {
      const { question_id: id, question } = asked[Math.floor((position * asked.length) / samples)];
      const start = performance.now();
      timeFresh({ engine: ENGINE, root, questions: [{ id, question }], options: { ...search, limit: 8 } });
      return performance.now() - start;
    });

    const negatives = existsSync(join(root, NEGATIVES)) ? readLines(join(root, NEGATIVES)) : [];
    const weakIds = [];
    for (const { id, question } of negatives) {
      const found = await searchIndex(root, question, { ...search, limit: 8, embeddingCache });
      if (found.query_embedding?.applied === false) {
        throw new Error(`query embedding failed: ${found.query_embedding.error}`);
      }
      if (found.evidence.weak) weakIds.push(String(id));
    }

    return {
      conditions: {
        provider: built.embedding_provider,
        model: built.embedding_model,
        prompt: built.embedding_prompt,
        fusion_weights: runs[8].fusion_weights,
        embed_chars: built.embedding_context_chars,
        vector_path: direct?.vector_path ?? 'js',
        ...(direct?.recency ? { recency: true } : {}),
        split: options.split,
        vault: existsSync(join(root, MARKER)) ? 'generated' : 'fixture',
        node: process.version,
        platform: process.platform,
        vault_hash: hashVault(root),
        engine_hash: hashEngine(),
        load_average: load,
      },
      runs,
      latency_ms: { ...byK[8], by_k: byK, one_shot: { ...percentiles(oneShot), samples } },
      negatives: { total: negatives.length, weak: weakIds.length, weak_ids: weakIds },
      index,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// Per question group of one saved run: how many questions, the share of their
// required notes found, and the mean reciprocal first rank.
export function groupMetrics(savedRun, questions) {
  const groupOf = new Map(questions.map((item) => [String(item.id), item.group]));
  const sums = {};
  for (const item of savedRun.questions) {
    const group = groupOf.get(item.question_id);
    const sum = sums[group] ??= { questions: 0, required: 0, found: 0, reciprocal: 0 };
    sum.questions += 1;
    sum.required += item.required_notes.length;
    sum.found += item.required_notes.filter((note) => note.rank !== null).length;
    sum.reciprocal += item.first_rank ? 1 / item.first_rank : 0;
  }
  return Object.fromEntries(Object.entries(sums).map(([group, sum]) => [group, {
    questions: sum.questions,
    recall_at_k: sum.required ? Number((sum.found / sum.required).toFixed(6)) : 0,
    mrr: Number((sum.reciprocal / sum.questions).toFixed(6)),
  }]));
}

// mulberry32: the same seed gives the same vault on every machine.
function randomFrom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const SYLLABLES = ['ba', 'cor', 'del', 'fen', 'gal', 'hul', 'ith', 'jor', 'kel', 'lum', 'mar', 'nev', 'os', 'pry', 'quil', 'ras', 'sol', 'tov', 'um', 'vex', 'wyn', 'yar', 'zem'];
const GENERATED_QUESTIONS = 40;

// Writes a synthetic vault of at least `windows` 1800-character windows, with its
// own questions file and the marker that labels its runs `generated`.
export function generateLatencyVault(dir, { windows, seed } = {}) {
  if (!Number.isInteger(windows) || windows < 1) throw new Error('windows must be a positive integer');
  if (!Number.isInteger(seed)) throw new Error('seed must be an integer');
  const random = randomFrom(seed);
  const below = (count) => Math.floor(random() * count);
  const word = () => Array.from({ length: 2 + below(2) }, () => SYLLABLES[below(SYLLABLES.length)]).join('');
  const lexicon = Array.from({ length: 1200 }, word);
  const sentence = () => `${Array.from({ length: 8 + below(9) }, () => lexicon[below(lexicon.length)]).join(' ')}.`;

  mkdirSync(join(dir, 'notes'), { recursive: true });
  mkdirSync(join(dir, '_knowledge'), { recursive: true });
  const catalog = [];
  const facts = [];
  let written = 0;
  while (written < windows) {
    const id = `gen-note-${String(catalog.length + 1).padStart(5, '0')}`;
    const title = `${word()} ${word()} ${catalog.length + 1}`;
    const summary = sentence();
    const subject = `${word()} ${word()}`;
    const code = `${word()}-${below(10000)}`;
    // 1 to 8 windows: a window adds about 1530 new characters.
    const target = 600 + below(8) * 1530;
    let body = `# ${title}\n`;
    while (body.length < target) body += `\n${sentence()} ${sentence()} ${sentence()}\n`;
    body += `\nThe setting code for ${subject} is ${code}.\n`;
    writeFileSync(join(dir, 'notes', `${id}.md`), body);
    catalog.push({ id, path: `notes/${id}.md`, title, summary });
    facts.push({ id, subject });
    // The text the indexer assembles for a note: title, vocabulary, body.
    written += textWindows(`${title}\n${`${summary}\n\n${body}`.trim()}`, WINDOW_CHARS).length;
  }

  const count = Math.min(GENERATED_QUESTIONS, facts.length);
  const questions = Array.from({ length: count }, (_, index) => {
    const fact = facts[Math.floor((index * facts.length) / count)];
    return {
      id: `gen-${String(index + 1).padStart(2, '0')}`,
      question: `What is the setting code for ${fact.subject}?`,
      required_note_ids: [fact.id],
    };
  });
  const jsonl = (records) => `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;
  writeFileSync(join(dir, '_knowledge/catalog.jsonl'), jsonl(catalog));
  writeFileSync(join(dir, '_knowledge/questions.jsonl'), jsonl(questions));
  writeFileSync(join(dir, MARKER), `${JSON.stringify({ seed, windows: written })}\n`);
  return { seed, windows: written, notes: catalog.length, questions: questions.length };
}

// Recall and MRR of a saved result, per split. `all` exists only when every
// question was run.
function splitMetrics(saved, k) {
  const { questions } = saved.runs[k];
  const by = (name) => groupMetrics(saved.runs[k],
    questions.map((item) => ({ id: item.question_id, group: name(item) })));
  return { ...(saved.conditions.split === 'all' ? by(() => 'all') : {}), ...by((item) => item.split) };
}

const SPLITS = ['all', 'dev', 'holdout'];
const tableRow = (cells) => `| ${cells.join(' | ')} |`;
const table = (header, rows) => [header, header.map(() => '---'), ...rows].map(tableRow).join('\n');

function resultTable(result, questions) {
  const [five, eight] = KS.map((k) => splitMetrics(result, k));
  const pair = ({ p50, p95 }) => `${p50.toFixed(1)}/${p95.toFixed(1)}`;
  const { one_shot: oneShot, end_to_end: resident } = result.latency_ms;
  // Latency and index size are measured once per run, so only one row has them.
  const perRun = [pair(oneShot), pair(resident), `${(result.index.bytes / 1048576).toFixed(2)} MiB`];
  const rows = SPLITS.filter((split) => five[split]).map((split, position) => [
    split,
    five[split].questions,
    five[split].recall_at_k.toFixed(3),
    eight[split].recall_at_k.toFixed(3),
    eight[split].mrr.toFixed(3),
    ...(position ? ['', '', ''] : perRun),
  ]);
  const lines = [
    table(['split', 'questions', 'recall@5', 'recall@8', 'MRR@8',
      'one-shot p50/p95 ms', 'resident p50/p95 ms', 'index size'], rows),
    `one-shot samples: ${oneShot.samples}`,
  ];
  const grouped = new Set(questions.filter((item) => item.group).map((item) => String(item.id)));
  const run = { questions: result.runs[5].questions.filter((item) => grouped.has(item.question_id)) };
  if (run.questions.length) {
    lines.push('', 'recall@5 by group', ...Object.entries(groupMetrics(run, questions))
      .map(([group, sum]) => `  ${group}: ${sum.recall_at_k.toFixed(3)} (${sum.questions} questions)`));
  }
  return `${lines.join('\n')}\n`;
}

function readResult(path) {
  let saved;
  try {
    saved = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`${path}: ${error.message}`);
  }
  if (!saved?.conditions || !KS.every((k) => Array.isArray(saved.runs?.[k]?.questions))) {
    throw new Error(`${path}: not an --out file holding runs for k=${KS.join(' and k=')}`);
  }
  return saved;
}

function metricRows(before, after) {
  const row = (name, values, digits) => {
    const show = (value) => (Number.isFinite(value) ? value.toFixed(digits) : 'n/a');
    const delta = values[1] - values[0];
    const signed = Number.isFinite(delta) ? `${delta < 0 ? '-' : '+'}${Math.abs(delta).toFixed(digits)}` : 'n/a';
    return [name, ...values.map(show), signed];
  };
  const sides = [before, after];
  const rows = [['recall@5', 5, 'recall_at_k'], ['recall@8', 8, 'recall_at_k'], ['MRR@8', 8, 'mrr']]
    .flatMap(([name, k, key]) => {
      const metrics = sides.map((saved) => splitMetrics(saved, k));
      return SPLITS.map((split) => row(`${name} ${split}`, metrics.map((side) => side[split]?.[key]), 3));
    });
  for (const [name, measure] of [['one-shot', 'one_shot'], ['resident', 'end_to_end']]) {
    for (const point of ['p50', 'p95']) {
      rows.push(row(`${name} ${point} ms`, sides.map((saved) => saved.latency_ms?.[measure]?.[point]), 1));
    }
  }
  rows.push(row('index bytes', sides.map((saved) => saved.index?.bytes), 0));
  return rows;
}

function compare(paths) {
  if (paths.length !== 2) throw new Error('compare needs two result files: compare <before.json> <after.json>');
  const [before, after] = paths.map(readResult);
  const show = (value) => (value === undefined ? 'n/a' : JSON.stringify(value));
  const fields = new Set([before, after].flatMap((saved) => Object.keys(saved.conditions)));
  const lines = [table(['metric', 'before', 'after', 'delta'], metricRows(before, after)), ''];
  for (const field of fields) {
    const [left, right] = [before.conditions[field], after.conditions[field]];
    if (show(left) !== show(right)) lines.push(`differs: ${field}: ${show(left)} -> ${show(right)}`);
  }

  const hashes = [before.conditions.vault_hash, after.conditions.vault_hash];
  const vault = !hashes.every(Boolean) ? ['vault_hash missing']
    : hashes[0] !== hashes[1] ? ['vault_hash differs'] : [];
  const work = mkdtempSync(join(tmpdir(), 'eval-compare-'));
  try {
    for (const k of KS) {
      const prior = join(work, `before-k${k}.json`);
      writeFileSync(prior, JSON.stringify(before.runs[k]));
      const found = compareToBaseline(after.runs[k].questions, prior, after.runs[k]);
      const reasons = [...vault, ...found.mismatches.map((item) => `${item.field} differs`)];
      lines.push(`k=${k} verdict: ${reasons.length ? 'incomparable' : found.verdict}`);
      if (reasons.length) {
        lines.push(`  reason: ${reasons.join(', ')}`);
        continue;
      }
      for (const [name, moves] of [['improved', found.improvements], ['regressed', found.regressions]]) {
        lines.push(`  ${name}: ${moves.map((move) => move.question_id).join(', ') || 'none'}`);
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return `${lines.join('\n')}\n`;
}

async function main(argv = process.argv.slice(2)) {
  if (argv[0] === 'compare') {
    process.stdout.write(compare(argv.slice(1)));
    return;
  }
  const options = parseArgs(argv);
  const result = await run(options);
  mkdirSync(dirname(resolve(options.out)), { recursive: true });
  writeFileSync(options.out, `${JSON.stringify(result, null, 2)}\n`);
  const root = findKnowledgeRoot(resolve(options.root));
  process.stdout.write(resultTable(result, readLines(join(root, ARTIFACT_PATHS.questions[0]))));
  const asked = result.runs[8].questions;
  process.stdout.write(`weak evidence: business ${asked.filter((item) => item.evidence_weak).length}/${asked.length}, `
    + `negatives ${result.negatives.weak}/${result.negatives.total}\n`);
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
