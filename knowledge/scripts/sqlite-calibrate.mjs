// Picks the search settings for one embedding model from the store's own notes.
// Up to three sentences are held out of a temporary copy of a note, the copy is
// indexed, and each sentence is a query whose answer is that note; the
// graph_expand stage joins sentences of two linked notes into a query with two
// answers. No evaluation set is read.
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { setImmediate as yieldToSignals } from 'node:timers/promises';
import { backendName } from './knowledge-backend.mjs';
import { calibrationKey, loadEmbedConfig, resolveSettings } from './knowledge-config.mjs';
import { ARTIFACT_PATHS, CONFIG_PATH, findKnowledgeRoot, inside, readStoreConfig } from './knowledge-paths.mjs';
import { buildIndex, searchIndex } from './sqlite-backend.mjs';
import { openIndex, readMetadata, releaseIndex, resolveDbPath } from './sqlite-db.mjs';
import { readGraph } from './sqlite-graph-expand.mjs';
import {
  DEFAULT_DIMENSIONS,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_OLLAMA_URL,
  embeddingContextChars,
  embeddingPrompt,
  modelContextTokens,
} from './sqlite-embed.mjs';
import { artifactPath, collectKnowledge, readJsonl } from './sqlite-index.mjs';
import { tokenize } from './sqlite-lexical.mjs';

const MAX_QUERY_NOTES = 200;
const MAX_CORPUS_NOTES = 400;
const MAX_CORPUS_NODES = 400;
const MIN_QUERY_NOTES = 40;
const SENTENCES_PER_NOTE = 4;
// Fewer than a note needs, so every query note keeps one of them.
const HELD_PER_NOTE = 3;
const SENTENCE_WORDS = [8, 40];
const K = 8;
const T_CRITICAL = 1.645;
// Characters per context token that stay below the window in any script.
const WINDOW_PER_TOKEN = 0.88;
const MIN_WINDOW = 128;
const NEAR = 0.05;

const DEFAULT_TRIGRAM_SHARE = 0.3;
const SPAN_OFF = { chars: 0, neighbors: 1, weight: 0 };

const STAGES = ['embed_chars', 'lexical_weight', 'trigram_share', 'span', 'graph_expand'];
const MIN_PAIRS = 20;
const MAX_PAIRS = 400;

const hashOf = (text) => createHash('sha256').update(String(text)).digest('hex');
const byHash = (idOf) => (left, right) => hashOf(idOf(left)).localeCompare(hashOf(idOf(right)));
const words = (text) => tokenize(text).filter((token) => !token.startsWith('~'));
const defaultLexicalWeight = (provider) => (provider === 'hash' ? 1 : 0.3);

// --- held-out queries and the temporary vault --------------------------------

// The sentences of a note body that can stand as a query, as written.
function sentencesOf(body) {
  const lines = body.replace(/^---\r?\n[\s\S]*?\r?\n---(\r?\n|$)/, '').split(/\r?\n/);
  const sentences = [];
  let fence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    else if (!fence && !/^\s*(#|\||=+\s*$|-+\s*$)/.test(line)) {
      const prose = line.replace(/^\s*(>\s*)*([-*+]|\d+[.)])?\s+/, '');
      for (const [match] of prose.matchAll(/[^.!?。！？]+[.!?。！？]*/g)) {
        const sentence = match.trim();
        const count = words(sentence).length;
        if (count >= SENTENCE_WORDS[0] && count <= SENTENCE_WORDS[1]) sentences.push(sentence);
      }
    }
  }
  return sentences;
}

const wordLine = (text) => ` ${words(text).join(' ')} `;

// Removes a sentence from every string of a record, however its spaces fall.
function without(value, sentences) {
  if (typeof value === 'string') {
    return sentences.reduce((text, sentence) => text.replace(new RegExp(
      sentence.split(/\s+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'g'), ''), value);
  }
  if (Array.isArray(value)) return value.map((item) => without(item, sentences));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, without(item, sentences)]));
  }
  return value;
}

// Every second word of the sentence that the rest of the note still holds is dropped.
function lowOverlap(sentence, rest) {
  const remaining = new Set(words(rest));
  let seen = 0;
  return words(sentence).filter((word) => !remaining.has(word) || (seen += 1) % 2 === 1).join(' ');
}

const chunkNote = (record) => String(record.note_id ?? record.metadata?.note_id ?? '');
const nodeId = (record) => String(record.id || record.node_id || record.canonical_name || record.name || record.title);
const stringsOf = (value) => (typeof value === 'string' ? [value]
  : value && typeof value === 'object' ? Object.values(value).flatMap(stringsOf) : []);

// Writes the allow-listed files of a store into `target`, sentences held out of
// each query note. Returns one query per note. Nothing else of the store is opened.
function buildTempVault(root, target) {
  const read = (kind) => readJsonl(artifactPath(root, kind));
  const artifactDirs = ['_knowledge', '_rag', '_graph', 'rag', 'graph'].map((dir) => join(root, dir));
  const bodyOf = (record) => {
    const path = record.path && resolve(root, record.path);
    if (!path || !inside(root, path) || artifactDirs.some((dir) => inside(dir, path)) || !existsSync(path)) return null;
    return readFileSync(path, 'utf8');
  };
  const notes = read('catalog')
    // An absolute or climbing path could point at the live note from inside the
    // copy, so every path is rewritten as seen from the store.
    .map((record) => ({ id: String(record.id || '').trim(), record: record.path
      ? { ...record, path: relative(root, resolve(root, record.path)) } : record }))
    .filter((note) => note.id)
    .sort(byHash((note) => note.id))
    .slice(0, MAX_CORPUS_NOTES)
    .map((note) => ({ ...note, body: bodyOf(note.record) }));

  const shared = new Map();
  for (const note of notes) {
    note.sentences = note.body === null ? [] : sentencesOf(note.body);
    for (const key of new Set(note.sentences.map(wordLine))) shared.set(key, (shared.get(key) ?? 0) + 1);
  }

  const ids = new Set(notes.map((note) => note.id));
  const chunks = read('chunks').filter((record) => ids.has(chunkNote(record)));
  const queries = [];
  const heldOut = [];
  for (const note of notes) {
    note.chunks = chunks.filter((record) => chunkNote(record) === note.id);
    const eligible = note.sentences.filter((sentence) => shared.get(wordLine(sentence)) === 1);
    if (queries.length >= MAX_QUERY_NOTES || eligible.length < SENTENCES_PER_NOTE) continue;
    const first = parseInt(hashOf(note.id).slice(8, 16), 16);
    const step = Math.floor(eligible.length / HELD_PER_NOTE);
    // Longest first, so a sentence inside another does not leave its rest behind.
    const picked = Array.from({ length: HELD_PER_NOTE }, (_, i) => eligible[(first + i * step) % eligible.length])
      .sort((left, right) => right.length - left.length);
    const strip = (sentences) => ({
      body: without(note.body, sentences),
      record: without(note.record, sentences),
      chunks: without(note.chunks, sentences),
    });
    // A copy that survives in another form would answer the query with itself.
    const survives = (copy, sentence) => [copy.body, ...stringsOf(copy.record), ...stringsOf(copy.chunks)]
      .some((text) => wordLine(text).includes(wordLine(sentence)));
    const all = strip(picked);
    const sentences = picked.filter((sentence) => !survives(all, sentence));
    if (!sentences.length) continue;
    Object.assign(note, sentences.length === picked.length ? all : strip(sentences));
    heldOut.push(...sentences);
    queries.push({
      id: note.id,
      half: parseInt(hashOf(`half:${note.id}`).slice(0, 2), 16) % 2 ? 'B' : 'A',
      sentences: sentences.map((full) => ({ full, low: lowOverlap(full, note.body) })),
      title: String(note.record.title || note.id),
    });
  }

  const write = (path, text) => {
    const file = join(target, path);
    if (!inside(target, file)) throw new Error(`calibrate will not write outside its temporary copy: ${path}`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const writeJsonl = (kind, records) => {
    if (existsSync(artifactPath(root, kind))) {
      write(ARTIFACT_PATHS[kind][0], records.map((record) => `${JSON.stringify(record)}\n`).join(''));
    }
  };
  for (const note of notes) {
    // bodyOf gives a body only for a path inside the store.
    if (note.body !== null) write(note.record.path, note.body);
  }
  writeJsonl('catalog', notes.map((note) => note.record));
  writeJsonl('chunks', notes.flatMap((note) => note.chunks)
    .filter((record) => String(record.text ?? record.content ?? '').trim()));

  const allNodes = read('nodes');
  let nodes = [...allNodes].sort(byHash(nodeId));
  if (nodes.length > MAX_CORPUS_NODES) {
    // The nodes of the sampled notes first, mapped as the index maps them.
    const paths = new Set(notes.map((note) => note.record.path).filter(Boolean));
    const ofNote = (record) => ids.has(nodeId(record)) || paths.has(record.note_path ?? record.path);
    nodes = [...nodes.filter(ofNote), ...nodes.filter((record) => !ofNote(record))].slice(0, MAX_CORPUS_NODES);
  }
  writeJsonl('nodes', without(nodes, heldOut));
  let edges = read('edges');
  if (nodes.length < allNodes.length) {
    const kept = new Set(nodes.map(nodeId));
    edges = edges.filter((record) => ['source', 'target'].every((end) => (
      kept.has(String(record[`${end}_node_id`] ?? record[`${end}_id`] ?? record[end === 'source' ? 'from' : 'to'] ?? record[end])))));
  }
  writeJsonl('edges', without(edges, heldOut));
  return queries;
}

// --- the grid ----------------------------------------------------------------

// Window candidates below the cap. One that nearly repeats the default or an
// earlier one, or windows no document differently, builds no index.
function windowCandidates(defaultChars, contextTokens, longest) {
  if (!contextTokens) return [];
  const cap = Math.min(Math.floor(WINDOW_PER_TOKEN * contextTokens), longest);
  const reach = (chars) => Math.min(chars || Infinity, longest);
  const kept = [];
  for (const chars of [cap, Math.floor(cap / 2), Math.floor(cap / 4)]) {
    const repeats = [defaultChars, ...kept].some((other) => other > 0 && Math.abs(chars - other) / other <= NEAR);
    if (chars >= MIN_WINDOW && !repeats && reach(chars) !== reach(defaultChars)) kept.push(chars);
  }
  return kept;
}

function stagesFor(provider) {
  const lexical = provider === 'hash' ? [0.3, 0.5, 0.7, 0.85, 1] : [0.1, 0.2, 0.3, 0.4, 0.5, 0.7];
  const spans = [200, 300, 450].flatMap((chars) => [1, 2].flatMap((neighbors) => (
    [0.1, 0.2, 0.4, 0.8].map((weight) => ({ chars, neighbors, weight })))));
  return [
    { name: 'lexical_weight', values: lexical },
    { name: 'trigram_share', values: [0, 0.15, 0.5, 0.7] },
    { name: 'span', values: spans },
  ];
}

// --- the selection rule ------------------------------------------------------

const reciprocal = (rank) => (rank ? 1 / rank : 0);
const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);
// The ranks of one note's queries in the given views, one per query.
const ranksOf = (rank, views) => views.flatMap((view) => rank[view]);

// found@5/@8 and MRR@8 of one candidate's per-note ranks, per view and combined.
function metrics(ranks) {
  const of = (views) => {
    const all = ranks.flatMap((rank) => ranksOf(rank, views));
    return {
      found5: all.filter((rank) => rank && rank <= 5).length,
      found8: all.filter((rank) => rank && rank <= K).length,
      mrr: Number(mean(all.map(reciprocal)).toFixed(4)),
    };
  };
  return { combined: of(['full', 'low']), full: of(['full']), low: of(['low']), title: of(['title']) };
}

const meanReciprocal = (rank) => mean(ranksOf(rank, ['full', 'low']).map(reciprocal));

function keepsFound(incumbent, ranks) {
  const now = metrics(incumbent);
  const next = metrics(ranks);
  return next.combined.found5 >= now.combined.found5 && next.combined.found8 >= now.combined.found8
    && next.title.found8 >= now.title.found8;
}

// Ranks are per note, `{full: [], low: [], title}`, a rank from 1 or null, one
// per held-out sentence. A note's score is the mean over its queries, so the t
// test counts notes: sentences of one note are not independent. The candidate
// with the best mean score difference (`score`, by default the MRR) replaces the
// incumbent only when differences picked on one half and scored on the other give
// t >= 1.645, both halves gain or hold, and `hold(index)` accepts it (by default:
// no found count drops). There is no second choice; with `screen`, candidates
// that `hold` refuses are out before the choice instead.
function selectCandidate({
  halves, incumbent, candidates, score = meanReciprocal, screen = false,
  hold = (index) => keepsFound(incumbent, candidates[index]),
}) {
  const diffs = candidates.map((ranks) => ranks.map((rank, note) => score(rank) - score(incumbent[note])));
  const inHalf = (values, half) => values.filter((_, note) => halves[note] === half);
  const eligible = [...diffs.keys()].filter((index) => !screen || hold(index));
  // -1 is the incumbent, which keeps a tie; then the earlier candidate.
  const best = (of) => eligible.reduce((top, index) => (
    mean(of(diffs[index])) > top.mean + 1e-12 ? { index, mean: mean(of(diffs[index])) } : top), { index: -1, mean: 0 }).index;
  const picks = { A: best((values) => inHalf(values, 'B')), B: best((values) => inHalf(values, 'A')) };
  const unseen = halves.map((half, note) => diffs[picks[half]]?.[note] ?? 0);
  const average = mean(unseen);
  const variance = unseen.reduce((sum, value) => sum + (value - average) ** 2, 0) / Math.max(1, unseen.length - 1);
  let t = 0;
  if (variance > 1e-18) t = average / Math.sqrt(variance / unseen.length);
  else if (average > 0) t = Infinity;

  const leader = best((values) => values);
  const means = diffs.map((values) => ({ A: mean(inHalf(values, 'A')), B: mean(inHalf(values, 'B')), all: mean(values) }));
  const passes = leader >= 0 && t >= T_CRITICAL && means[leader].A >= 0 && means[leader].B >= 0 && hold(leader);
  return { chosen: passes ? leader : null, t, means };
}

// --- the graph stage ---------------------------------------------------------

// Single-answer queries may not lose anything: MRR@8 (unrounded), found@5,
// found@8 and title found@8.
function keepsSingles(incumbent, ranks) {
  const mrr = (all) => mean(all.flatMap((rank) => ranksOf(rank, ['full', 'low']).map(reciprocal)));
  return keepsFound(incumbent, ranks) && mrr(ranks) >= mrr(incumbent) - 1e-12;
}

// `{singles, pairs}`: per-note ranks and one recall score per pair. The choice is
// on pair recall, among the candidates that keep every single-answer number.
function selectGraphCandidate({ halves, incumbent, candidates }) {
  return selectCandidate({
    halves,
    incumbent: incumbent.pairs,
    candidates: candidates.map((candidate) => candidate.pairs),
    score: (recall) => recall,
    screen: true,
    hold: (index) => keepsSingles(incumbent.singles, candidates[index].singles),
  });
}

// The note pairs a walked edge joins, as the temporary index stores them.
function linkedNotes(vault, dbPath) {
  const { db } = openIndex(vault, dbPath);
  try {
    const graph = readGraph(db);
    return graph.edges.map(({ source, target }) => [source, target].map((id) => graph.nodes.get(id)?.note_id));
  } finally {
    db.close();
  }
}

// Queries with two answers: a held-out sentence of one linked note followed by
// the low-overlap form of the other's next one, in both directions.
function pairQueries(queries, linked) {
  const byId = new Map(queries.map((query) => [query.id, query]));
  const keys = new Set(linked
    .filter(([a, b]) => a !== b && byId.has(a) && byId.has(b))
    .map((pair) => JSON.stringify([...pair].sort())));
  return [...keys].sort(byHash((key) => key)).slice(0, MAX_PAIRS).map((key) => {
    const answers = JSON.parse(key);
    return {
      answers,
      half: parseInt(hashOf(`half:${key}`).slice(0, 2), 16) % 2 ? 'B' : 'A',
      texts: [answers, [...answers].reverse()].flatMap(([from, to]) => {
        const other = byId.get(to).sentences;
        return byId.get(from).sentences.map((sentence, i) => `${sentence.full} ${other[(i + 1) % other.length].low}`);
      }),
    };
  });
}

// The fixed candidate list. `best` holds the best cosine of each held-out query.
// Highest min_cos first, so a tie goes to the stricter judge.
function graphCandidates(best, trained) {
  const sorted = [...best].sort((left, right) => left - right);
  const at = (q) => Math.max(-1, Math.min(1, Number(sorted[Math.floor(q * (sorted.length - 1))].toFixed(6))));
  return [[0.25, 0.1, 1], [0.1, 0.1, 1], [0, 0.1, 1], [0.1, 0.05, 1], [0.1, 0.1, 2]]
    .flatMap(([q, gap, hops]) => (trained ? ['beat', 'slots'] : ['slots'])
      .map((merge) => ({ mode: 'auto', gap, min_cos: at(q), merge, hops })))
    .sort((left, right) => right.min_cos - left.min_cos);
}

function stageList(stages) {
  if (stages === undefined || stages === null) return null;
  const names = [stages].flat().flatMap((item) => String(item).split(',')).map((name) => name.trim());
  const unknown = names.find((name) => !STAGES.includes(name));
  if (unknown !== undefined || !names.length) {
    throw new Error(`unknown calibrate stage "${unknown ?? ''}": name one or more of ${STAGES.join(', ')}`);
  }
  return names;
}

// No full calibration yet: no entry, only a hand-written dedup_cos, or what a
// partial run wrote into such an entry.
function needsCalibration(stored) {
  return stored === undefined || String(Object.keys(stored ?? {})) === 'dedup_cos' || stored?.partial?.uncalibrated === true;
}

// --- the run -----------------------------------------------------------------

function readConfig(path) {
  if (!existsSync(path)) return {};
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`${path}: ${error.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${path}: not a JSON object`);
  return parsed;
}

// Read again at the end, so a key added during the run survives, the entry's
// hand-written dedup_cos included; `entryOf` builds the entry from that one. The
// file may hold an API key: the draft is never wider than it, and a link stays a
// link.
function saveEntry(path, key, entryOf) {
  const config = readConfig(path);
  mkdirSync(dirname(path), { recursive: true });
  const exists = existsSync(path);
  const file = exists ? realpathSync(path) : path;
  const mode = exists ? statSync(file).mode & 0o777 : null;
  const draft = `${file}.${process.pid}.tmp`;
  const previous = config.calibration?.[key];
  const entry = entryOf(previous);
  const dedupCos = previous?.dedup_cos;
  const saved = dedupCos === undefined ? entry : { ...entry, dedup_cos: dedupCos };
  rmSync(draft, { force: true });
  try {
    writeFileSync(draft, `${JSON.stringify({ ...config, calibration: { ...config.calibration, [key]: saved } }, null, 2)}\n`,
      { flag: 'wx', mode: mode ?? 0o666 });
    // The umask may have narrowed it.
    if (mode !== null) chmodSync(draft, mode);
    renameSync(draft, file);
  } finally {
    rmSync(draft, { force: true });
  }
}

function liveMetadata(root, dbPath) {
  try {
    const { db } = openIndex(root, dbPath);
    try {
      return readMetadata(db);
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

// The length of the longest text a document is embedded from, prompt included.
function longestDocument(root, provider, model) {
  const prompt = embeddingPrompt(provider, model);
  return collectKnowledge(root).documents.reduce((longest, { title, section, text }) => Math.max(longest, prompt
    ? prompt.document(title, [section, text].filter(Boolean).join('\n')).length
    : [title, section, text].filter(Boolean).join('\n').length), 0);
}

// The model an index of this store is built with.
function embeddingModel(root, options) {
  const embed = loadEmbedConfig(root, options);
  const { provider } = embed;
  const dimensions = options.dimensions || DEFAULT_DIMENSIONS;
  if (provider === 'openai' && !embed.model) {
    throw new Error('openai embedding provider needs a model (KNOWLEDGE_EMBED_MODEL or embed.model)');
  }
  const model = provider === 'hash' ? `local-hash-v1:${dimensions}` : (embed.model || DEFAULT_OLLAMA_MODEL);
  return { embed, provider, model, dimensions, key: calibrationKey(provider, model) };
}

async function calibrate(inputRoot, options = {}) {
  const started = Date.now();
  const root = findKnowledgeRoot(inputRoot);
  const backend = backendName(root, options);
  if (backend !== 'sqlite') {
    throw new Error(`calibrate measures the sqlite backend only; this store is configured for ${backend}`);
  }
  const configPath = join(root, CONFIG_PATH);
  readConfig(configPath);
  // Named stages only: the others keep their stored values, which form the first pass.
  const only = stageList(options.stages);
  const runs = (name) => !only || only.includes(name);
  const { embed, provider, model, dimensions, key } = embeddingModel(root, options);
  const ollamaUrl = options.ollamaUrl || DEFAULT_OLLAMA_URL;
  const connection = {
    backend: 'sqlite',
    calibration: false,
    provider,
    model: provider === 'hash' ? null : model,
    dimensions,
    ollamaUrl,
    embedUrl: embed.url,
    embedApiKey: embed.apiKey,
  };
  const defaults = {
    embed_chars: embeddingContextChars(provider, model) ?? 0,
    lexical_weight: defaultLexicalWeight(provider),
    trigram_share: DEFAULT_TRIGRAM_SHARE,
    span: SPAN_OFF,
    graph_expand: 'off',
  };
  const first = { ...defaults };
  if (only) {
    const stored = resolveSettings({}, {}, readConfig(configPath).calibration?.[key]);
    for (const name of STAGES) first[name] = stored[name] ?? defaults[name];
    // Measured only by its own stage, against no expansion.
    first.graph_expand = 'off';
  }

  let temp;
  // For a process that owns its signals: remove the copy, then die of the signal.
  const stop = (signal) => {
    rmSync(temp, { recursive: true, force: true });
    process.kill(process.pid, signal);
  };
  const signals = options.trapSignals ? ['SIGINT', 'SIGTERM'] : [];
  for (const signal of signals) process.once(signal, stop);
  temp = mkdtempSync(join(tmpdir(), 'knowledge-calibrate-'));
  const databases = [];
  const stages = {};
  const rows = [];
  try {
    const vault = join(temp, 'vault');
    mkdirSync(vault);
    const queries = buildTempVault(root, vault);
    const sentences = queries.reduce((sum, query) => sum + query.sentences.length, 0);
    const result = { root, provider, model, key, queries: queries.length, sentences, default: defaults };
    if (queries.length < MIN_QUERY_NOTES) {
      return {
        ...result,
        saved: false,
        reason: `${queries.length} notes can give a held-out query and ${MIN_QUERY_NOTES} are needed (a note needs ${SENTENCES_PER_NOTE} sentences of ${SENTENCE_WORDS.join('-')} words found in no other note); the defaults stay and nothing was written`,
        chosen: {},
        rows,
        reindex_needed: false,
        elapsed_ms: { total: Date.now() - started, stages },
      };
    }

    const indexes = new Map();
    const build = async (embedChars) => {
      const db = join(temp, `index-${embedChars}.sqlite`);
      // The default index carries over the vectors a narrower window leaves alone.
      if (databases.length) copyFileSync(databases[0], db);
      databases.push(db);
      indexes.set(embedChars, db);
      await buildIndex(vault, { ...connection, db, embedChars });
    };
    const embeddingCache = new Map();
    // The result window of each text under these settings.
    const searcher = (settings) => {
      const pinned = {
        ...connection,
        db: indexes.get(settings.embed_chars),
        limit: K,
        embeddingCache,
        lexicalWeight: settings.lexical_weight,
        trigramShare: settings.trigram_share,
        spanChars: settings.span.chars,
        spanNeighbors: settings.span.neighbors,
        spanWeight: settings.span.weight,
        spanCandidates: 20,
        graphExpand: settings.graph_expand,
      };
      return async (text) => {
        // A hash search never leaves the microtask queue, where no signal arrives.
        if (signals.length) await yieldToSignals();
        const found = await searchIndex(vault, text, pinned);
        if (!found.query_embedding.applied) throw new Error(`query embedding failed: ${found.query_embedding.error}`);
        return found.results;
      };
    };
    // Per-note ranks; `best` is the best cosine of each sentence query.
    const measure = async (settings) => {
      const search = searcher(settings);
      const ranks = [];
      for (const query of queries) {
        const rank = { full: [], low: [], title: null, best: [] };
        const rankOf = async (text, best) => {
          const results = await search(text);
          const cosines = results.map((item) => item.semantic_score).filter(Number.isFinite);
          if (best && cosines.length) best.push(Math.max(...cosines));
          const at = results.findIndex((item) => item.note_id === query.id);
          return at < 0 ? null : at + 1;
        };
        rank.title = await rankOf(query.title);
        for (const { full, low } of query.sentences) {
          rank.full.push(await rankOf(full, rank.best));
          rank.low.push(await rankOf(low, rank.best));
        }
        ranks.push(rank);
      }
      return ranks;
    };
    // Per pair, the mean share of its two notes in the window over its queries.
    const measurePairs = async (settings, pairs) => {
      const search = searcher(settings);
      const scores = [];
      for (const { answers, texts } of pairs) {
        const recall = [];
        for (const text of texts) {
          const found = new Set((await search(text)).map((item) => item.note_id));
          recall.push(answers.filter((id) => found.has(id)).length / answers.length);
        }
        scores.push(mean(recall));
      }
      return scores;
    };

    let clock = Date.now();
    const lap = (name) => {
      stages[name] = Date.now() - clock;
      clock = Date.now();
    };
    await build(first.embed_chars);
    let settings = { ...first };
    let incumbent = await measure(settings);
    const before = metrics(incumbent).combined;
    lap('prepare');

    const halves = queries.map((query) => query.half);
    const addRows = (name, values, ranks, { chosen, t, means }, extra = () => ({})) => {
      const row = (value, index, mean_d) => ({
        stage: name,
        candidate: value,
        ...metrics(index < 0 ? incumbent : ranks[index]),
        ...extra(index),
        mean_d,
        t: Number.isFinite(t) ? Number(t.toFixed(3)) : 'inf',
        default: index < 0,
        chosen: index < 0 ? chosen === null : chosen === index,
      });
      rows.push(row(settings[name], -1, { A: 0, B: 0, all: 0 }));
      values.forEach((value, index) => rows.push(row(value, index,
        Object.fromEntries(Object.entries(means[index]).map(([half, d]) => [half, Number(d.toFixed(4))])))));
    };
    const stage = async (name, values) => {
      const candidates = [];
      for (const value of values) candidates.push(await measure({ ...settings, [name]: value }));
      const selected = selectCandidate({ halves, incumbent, candidates });
      addRows(name, values, candidates, selected);
      if (selected.chosen !== null) {
        settings = { ...settings, [name]: values[selected.chosen] };
        incumbent = candidates[selected.chosen];
      }
      lap(name);
    };

    let graph;
    const graphStage = async () => {
      const pairs = pairQueries(queries, linkedNotes(vault, indexes.get(settings.embed_chars)));
      const best = incumbent.flatMap((rank) => rank.best);
      graph = { pairs: pairs.length };
      if (pairs.length < MIN_PAIRS || !best.length) {
        graph.reason = `${pairs.length} linked pairs of query notes and ${MIN_PAIRS} are needed; expansion stays off`;
        return;
      }
      const values = graphCandidates(best, provider !== 'hash');
      const now = { singles: incumbent, pairs: await measurePairs(settings, pairs) };
      const candidates = [];
      for (const value of values) {
        const tried = { ...settings, graph_expand: value };
        candidates.push({ singles: await measure(tried), pairs: await measurePairs(tried, pairs) });
      }
      const selected = selectGraphCandidate({ halves: pairs.map((pair) => pair.half), incumbent: now, candidates });
      addRows('graph_expand', values, candidates.map((candidate) => candidate.singles), selected,
        (index) => ({ pair_recall: Number(mean((index < 0 ? now : candidates[index]).pairs).toFixed(4)) }));
      if (selected.chosen !== null) {
        settings = { ...settings, graph_expand: values[selected.chosen] };
        incumbent = candidates[selected.chosen].singles;
      }
      lap('graph_expand');
    };

    if (runs('embed_chars')) {
      const tokens = await modelContextTokens(provider, model, { ollamaUrl });
      const windows = windowCandidates(defaults.embed_chars, tokens, longestDocument(root, provider, model))
        .filter((chars) => chars !== settings.embed_chars);
      if (windows.length) {
        for (const chars of windows) await build(chars);
        await stage('embed_chars', windows);
      }
    }
    for (const { name, values } of stagesFor(provider)) {
      if (runs(name)) await stage(name, values.filter((value) => value !== settings[name]));
    }
    if (runs('graph_expand')) await graphStage();

    const chosen = Object.fromEntries(Object.entries(settings)
      .filter(([name, value]) => runs(name) && value !== defaults[name]));
    const measured = {
      at: new Date().toISOString(),
      queries: queries.length,
      sentences,
      default: before,
      chosen: metrics(incumbent).combined,
    };
    // A stored graph_expand was measured on the first pass it was saved beside.
    const moved = only && !runs('graph_expand') && only.some((name) => settings[name] !== first[name]);
    saveEntry(configPath, key, (previous) => {
      if (!only) return { ...chosen, measured };
      // A run stage replaces its key or drops it; `measured` stays the full run's.
      const stale = moved && previous?.graph_expand !== undefined;
      if (stale) graph = { reason: 'the first pass changed, so the stored setting was removed; run --stages graph_expand' };
      const kept = Object.fromEntries(Object.entries(previous ?? {})
        .filter(([name]) => !only.includes(name) && !(stale && name === 'graph_expand')));
      return { ...kept, ...chosen, partial: { ...measured, stages: only, uncalibrated: needsCalibration(previous) } };
    });

    const live = liveMetadata(root, options.db);
    const window = String(settings.embed_chars || 'unbounded');
    const reindex = !live || calibrationKey(live.embedding_provider, live.embedding_model) !== key
      || live.embedding_context_chars !== window;
    return {
      ...result,
      saved: true,
      config: configPath,
      chosen,
      rows,
      ...(graph ? { graph_expand: graph } : {}),
      reindex_needed: reindex,
      ...(reindex ? {
        reindex_command: `node "${join(import.meta.dirname, 'sqlite-knowledge.mjs')}" index --root "${root}" --provider ${provider}`
          + `${provider === 'hash' ? '' : ` --model ${model}`}`
          + `${dimensions === DEFAULT_DIMENSIONS ? '' : ` --dimensions ${dimensions}`}`
          + `${provider === 'ollama' && ollamaUrl !== DEFAULT_OLLAMA_URL ? ` --ollama-url "${ollamaUrl}"` : ''}`
          + `${options.db ? ` --db "${resolveDbPath(root, options.db)}"` : ''}`,
        reindex_note: 'until the index is rebuilt with this window, search keeps the defaults',
      } : {}),
      elapsed_ms: { total: Date.now() - started, stages },
    };
  } finally {
    for (const db of databases) releaseIndex(db);
    rmSync(temp, { recursive: true, force: true });
    for (const signal of signals) process.off(signal, stop);
  }
}

// Calibrates a store that has no full calibration for its model; an entry that
// kept every default counts (see needsCalibration). A failure is reported and
// leaves the index to go ahead.
async function calibrateIfMissing(inputRoot, options) {
  if (process.env.KNOWLEDGE_CALIBRATE === 'off') return null;
  try {
    const root = findKnowledgeRoot(inputRoot);
    if (backendName(root, options) !== 'sqlite') return null;
    const { key } = embeddingModel(root, options);
    const stored = readStoreConfig(root).calibration?.[key];
    if (!needsCalibration(stored)) return null;
    process.stderr.write(`knowledge: no calibration for ${key}, calibrating before indexing (can take minutes; KNOWLEDGE_CALIBRATE=off skips)\n`);
    const { saved, reason } = await calibrate(root, options);
    return { key, saved, ...(reason ? { reason } : {}) };
  } catch (error) {
    process.stderr.write(`knowledge: calibrate skipped (${error.message.replace(/\s+/g, ' ')})\n`);
    return { saved: false, error: error.message };
  }
}

// What `index` and knowledge_index run.
async function calibrateAndIndex(root, options = {}) {
  const calibration = await calibrateIfMissing(root, options);
  const built = await buildIndex(root, options);
  return calibration ? { ...built, auto_calibration: calibration } : built;
}

function label(value) {
  if (typeof value !== 'object') return String(value);
  if (value.merge) return `${value.merge} cos>=${value.min_cos} gap ${value.gap} hops ${value.hops}`;
  return `${value.chars || 'off'}${value.chars ? `x${value.neighbors}x${value.weight}` : ''}`;
}

function formatTable(result) {
  const cell = ({ found5, found8, mrr }) => `${found5}/${found8}/${mrr.toFixed(3)}`;
  const header = ['stage', 'candidate', 'both @5/@8/MRR', 'full', 'low', 'title', 'd A', 'd B', 't', 'mark'];
  const lines = [header, ...result.rows.map((row) => [
    row.stage, label(row.candidate), cell(row.combined), cell(row.full), cell(row.low), cell(row.title),
    row.mean_d.A.toFixed(4), row.mean_d.B.toFixed(4), String(row.t),
    [row.default && 'default', row.chosen && 'chosen',
      row.pair_recall !== undefined && `pairs ${row.pair_recall.toFixed(4)}`].filter(Boolean).join(' '),
  ])];
  const graph = result.graph_expand;
  const widths = header.map((_, column) => Math.max(...lines.map((line) => line[column].length)));
  return [
    `${result.key}: ${result.queries} query notes, ${result.sentences} held-out sentences, ${(result.elapsed_ms.total / 1000).toFixed(1)} s`,
    ...(result.rows.length ? lines.map((line) => line.map((text, column) => text.padEnd(widths[column])).join('  ').trimEnd()) : []),
    ...(graph ? [`graph_expand: ${graph.reason ?? `${graph.pairs} pairs of linked notes`}`] : []),
    ...(result.reason ? [result.reason] : [`saved to ${result.config}: ${JSON.stringify(result.chosen)}`]),
    ...(result.reindex_needed ? [`reindex needed (${result.reindex_note}):`, result.reindex_command] : []),
    `ms per stage: ${JSON.stringify(result.elapsed_ms.stages)}`,
  ].join('\n');
}

export {
  buildTempVault, calibrate, calibrateAndIndex, formatTable, selectCandidate, selectGraphCandidate, stagesFor, windowCandidates,
};
