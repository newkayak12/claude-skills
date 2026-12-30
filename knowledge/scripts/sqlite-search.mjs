// Hybrid search: semantic and lexical fusion, grouping, reranking, and promotion
// through declared relation notes, forward and reverse.
import { cachedQueryEmbedding } from './knowledge-cache.mjs';
import {
  graphExpandSetting, loadEmbedConfig, loadOntologyConfig, recencyEnabled, searchSettings,
} from './knowledge-config.mjs';
import { beginRead, hasGraphColumns, heldIndex } from './sqlite-db.mjs';
import { readDedupGroups } from './sqlite-dedup.mjs';
import { embeddingKey, embeddingQuality, queryEmbedding } from './sqlite-embed.mjs';
import {
  expandGraph, noteEvidence, noteIdOf as graphNoteId, placeSurvivors, readGraph, replacersOf, rerankSurvivors,
} from './sqlite-graph-expand.mjs';
import { judgeEvidence } from './sqlite-evidence.mjs';
import { activeFilters, requireFilterColumns } from './sqlite-filter.mjs';
import { RELATION_PARTICIPANT_FLOOR, asStrings } from './sqlite-index.mjs';
import {
  RRF_K,
  documentFilter,
  ftsRanks,
  ftsTokens,
  fuseLexicalRanks,
  snippet,
  trigramTokens,
} from './sqlite-lexical.mjs';
import { matchConcepts, occursIn, phraseTokens, words } from './sqlite-ontology.mjs';
import { chunkSpans, spanScorer } from './sqlite-span.mjs';
import { bufferVector, cosine, jsScores, openVector, vectorScores } from './sqlite-vector.mjs';

// Weighted like the curated-vocabulary column: enough to lift a relation note
// past a participant it already ranks beside, never enough to invent a top hit
// out of a note the query barely reached. Promotion only ever adds score, so a
// relation note that matched the query lexically cannot be demoted by it.
const RELATION_RRF_WEIGHT = 0.35;

// The same size for a note whose title or curated terms name a concept the
// question named by another word.
const CONCEPT_RRF_WEIGHT = 0.35;
const CONCEPT_COLUMNS = ['title', 'terms'];

// A promoted side is appended to the end of the result window, not inserted
// behind the relation note that vouched for it. Being retrievable is the whole
// requirement — a comparison needs its sides inside the top k, not ranked
// second — and scoring them near the top spends the best slots of every other
// query on notes that matched nothing. Measured on a real vault, promoting into
// the top slots traded four comparison answers for three non-relational ones:
// recall rose, MRR fell, and five previously-answered questions broke.

// Promotion may never take more than this share of the window. A relation note
// with five declared sides would otherwise decide the entire result on the
// strength of a single match.
const RELATION_PARTICIPANT_WINDOW_SHARE = 0.5;

// Only a relation note the query actually reached may pull its participants up.
// The rank that decides this is the fused one, not the lexical one: a contrast
// note is often reached *through* its participants — forward promotion puts it
// first while its own lexical rank stays in the tail — and reading lexical rank
// here would disqualify exactly the notes that earned their place.
const RELATION_SOURCE_RANK_LIMIT = 8;

function rrfScore(rank) {
  return rank === undefined || rank === null || !Number.isFinite(rank) ? 0 : 1 / (RRF_K + rank + 1);
}

// Each document at the better of its two ranks, so adding a concept's label to
// the query never moves a note that matched the original words down.
function bestRanks(original, expanded) {
  const ranks = new Map(original);
  for (const [rowid, rank] of expanded) ranks.set(rowid, Math.min(rank, ranks.get(rowid) ?? Infinity));
  return ranks;
}

// Those of `rowids` whose record, or for a chunk whose parent note's record,
// lists one of `terms` among its aliases or user terms. A title, summary or tag
// that merely uses the word is not a curated name.
function aliasOwners(db, rowids, terms) {
  const own = db.prepare('SELECT kind, note_id, metadata_json FROM documents WHERE rowid = ?');
  const parent = db.prepare("SELECT metadata_json FROM documents WHERE kind = 'note' AND document_id = ?");
  const listed = (row) => {
    if (!row) return false;
    const record = JSON.parse(row.metadata_json);
    // A chunk record may keep its fields under `metadata`, as the index reads it.
    const { aliases, user_terms: userTerms } = { ...record.metadata, ...record };
    return [...asStrings(aliases), ...asStrings(userTerms)]
      .some((name) => terms.some((term) => occursIn(words(name), term)));
  };
  return new Set([...rowids].filter((rowid) => {
    const row = own.get(rowid);
    return listed(row) || (row.kind === 'chunk' && listed(parent.get(row.note_id)));
  }));
}

// Documents already holding the word the question used come before those that
// hold only the concept's label.
function conceptRanking(db, concepts, filter) {
  const rank = (texts) => ftsRanks(db, 'documents_fts', phraseTokens(texts), filter, CONCEPT_COLUMNS);
  const terms = concepts.map((item) => item.term);
  const used = rank(terms);
  const labelled = rank(concepts.flatMap((item) => item.labels));
  const ranks = new Map([...new Set([...used.keys(), ...labelled.keys()])].map((rowid, index) => [rowid, index]));
  return { ranks, owners: aliasOwners(db, used.keys(), terms) };
}

// An owner lists the word the question used as a curated name. Nothing ranked below one without
// the expansion (`base`) may score past it: the rank-sized concept term alone
// cannot outweigh a semantic lead plus another note's gain on the label.
function holdOwners(ranked, owners) {
  let ceiling = Infinity;
  [...ranked]
    .sort((left, right) => (right.base - left.base) || ((right.semantic ?? -1) - (left.semantic ?? -1)))
    .forEach((item, position) => {
      item.position = position;
      item.unheld = item.score;
      item.score = Math.min(item.score, ceiling);
      if (owners.has(item.rowid)) ceiling = item.score;
    });
  return ranked.sort((left, right) => (right.score - left.score)
    || (owners.has(right.rowid) - owners.has(left.rowid))
    || (owners.has(left.rowid) ? left.position - right.position : right.unheld - left.unheld));
}

function noteIdOf(row) {
  return row?.note_id || (row?.kind === 'note' ? row.document_id : null);
}

// Rank relation notes by how many of their declared participants the lexical
// pass already matched. Only declared `participants` count: co-occurrence and
// shared anchors are candidate signals, not evidence of a relation.
function relationRanks(db, lexicalRanks, rowsById) {
  const matchedNoteIds = new Set();
  for (const rowid of lexicalRanks.keys()) {
    const noteId = noteIdOf(rowsById.get(rowid));
    if (noteId) matchedNoteIds.add(noteId);
  }
  if (matchedNoteIds.size < RELATION_PARTICIPANT_FLOOR) return new Map();
  const rows = db.prepare(`
    SELECT document_rowid AS rowid, count(*) AS matched
    FROM document_relations
    WHERE participant_note_id IN (${[...matchedNoteIds].map(() => '?').join(', ')})
    GROUP BY document_rowid
    HAVING matched >= ${RELATION_PARTICIPANT_FLOOR}
  `).all(...matchedNoteIds);
  const promoted = rows
    .map((row) => ({ rowid: Number(row.rowid), matched: Number(row.matched) }))
    // A kind filter narrows rowsById, and a relation note outside it is not a candidate.
    .filter((item) => rowsById.has(item.rowid))
    .sort((left, right) => (right.matched - left.matched)
      || ((lexicalRanks.get(left.rowid) ?? Infinity) - (lexicalRanks.get(right.rowid) ?? Infinity))
      || (left.rowid - right.rowid));
  return new Map(promoted.map((item, index) => [item.rowid, {
    rank: index,
    matched: item.matched,
    direction: 'participants-matched',
  }]));
}

// The reverse of relationRanks. A comparison question is usually phrased in the
// language of the contrast, not of its sides: the relation note matches and its
// participants — the notes holding the per-side evidence the answer needs — do
// not appear at all. Their declared membership in a matched relation is the same
// evidence that justifies forward promotion, read the other way.
function relationParticipantRanks(db, provisional, relationPromotions, rowsById, limit, standIn) {
  // A zero score means the query never reached the note — in a small vault it
  // sits in the top eight by tie order alone — and it has nothing to vouch with.
  const sourceRowids = provisional
    .slice(0, RELATION_SOURCE_RANK_LIMIT)
    .filter((item) => item.score > 0)
    .map((item) => item.rowid)
    .filter((rowid) => rowsById.has(rowid));
  if (!sourceRowids.length) return new Map();
  const provisionalScores = new Map(provisional.map((item) => [item.rowid, item.score]));
  const provisionalRanks = new Map(provisional.map((item, index) => [item.rowid, index]));

  const rowidByNoteId = new Map();
  for (const [rowid, row] of rowsById) {
    if (row.kind !== 'note') continue;
    const noteId = noteIdOf(row);
    if (noteId && !rowidByNoteId.has(noteId)) rowidByNoteId.set(noteId, rowid);
  }

  const rows = db.prepare(`
    SELECT document_rowid AS rowid, participant_note_id AS note_id
    FROM document_relations
    WHERE document_rowid IN (${sourceRowids.map(() => '?').join(', ')})
  `).all(...sourceRowids);

  const nominations = new Map();
  const nominees = rows
    .map((row) => ({
      nominated: rowidByNoteId.get(String(row.note_id)),
      sourceRank: provisionalRanks.get(Number(row.rowid)),
    }))
    // A note already promoted forward is the relation, not one of its sides.
    .filter(({ nominated }) => nominated !== undefined && !relationPromotions.has(nominated))
    // Best source first: of two unshown duplicates, the first one stands for both.
    .sort((left, right) => (left.sourceRank - right.sourceRank) || (left.nominated - right.nominated));
  for (const { nominated, sourceRank } of nominees) {
    const rowid = standIn(nominated);
    const existing = nominations.get(rowid) ?? { rowid, matched: 0, bestSourceRank: Infinity };
    existing.matched += 1;
    existing.bestSourceRank = Math.min(existing.bestSourceRank, sourceRank);
    nominations.set(rowid, existing);
  }

  // Having matched the query is not the same as being retrievable: a
  // sentence-shaped Korean query yields hundreds of candidates, and a side
  // sitting at rank 22 of 353 is as absent from the top k as one that never
  // matched at all. A zero score is the same story — where a note sits among the
  // other zeroes is tie order, not retrieval.
  //
  // Promoted sides take the last slots of the window, which moves the boundary
  // they are judged against: a side at rank 9 of 10 is retrievable until two of
  // its siblings are appended, and then it is not. Solving for that boundary
  // rather than reading it once is what keeps a promotion from evicting the very
  // sibling it was meant to join.
  const needsHelp = (item, window) => {
    const score = provisionalScores.get(item.rowid) ?? 0;
    return !(score > 0 && (provisionalRanks.get(item.rowid) ?? Infinity) < window);
  };
  const sides = [...nominations.values()];
  let promotedCount = 0;
  for (let pass = 0; pass <= sides.length; pass += 1) {
    const next = sides.filter((item) => needsHelp(item, limit - promotedCount)).length;
    if (next === promotedCount) break;
    promotedCount = next;
  }
  for (const item of sides) {
    if (!needsHelp(item, limit - promotedCount)) nominations.delete(item.rowid);
  }

  const ordered = [...nominations.values()]
    .sort((left, right) => (left.bestSourceRank - right.bestSourceRank)
      || (right.matched - left.matched)
      || (left.rowid - right.rowid));
  return new Map(ordered.map((item, index) => [item.rowid, {
    rank: index,
    matched: item.matched,
    source_rank: item.bestSourceRank,
    direction: 'relation-matched',
  }]));
}

// The same pool at every limit, so a newer note just past the window can enter it.
const RECENCY_POOL = 50;

const DEFAULT_RERANK_DEPTH = 50;
const RERANK_DOCUMENT_CHARS = 1200;

// A cross-encoder reads the query and one candidate together, so it can settle
// what bi-encoder similarity and lexical rank can only approximate — but it
// costs a forward pass per candidate, which is why it reorders a shortlist
// instead of the corpus. Same contract as the embedding provider: nothing is
// installed, nothing is required, and an absent endpoint is not an error. The
// wire format is the Cohere/Jina shape that llama.cpp `/v1/rerank` and
// text-embeddings-inference both speak.
async function rerankCandidates(query, candidates, options) {
  const endpoint = new URL('/v1/rerank', options.rerankerUrl).toString();
  const documents = candidates.map((item) => [
    item.row.title,
    item.row.section,
    String(item.row.text || '').slice(0, RERANK_DOCUMENT_CHARS),
  ].filter(Boolean).join('\n'));
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: options.rerankerModel || undefined,
      query,
      documents,
      top_n: documents.length,
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    throw new Error(`rerank failed (${response.status}): ${(await response.text()).slice(0, 200)}`);
  }
  const payload = await response.json();
  const results = Array.isArray(payload.results) ? payload.results : null;
  if (!results) throw new Error('rerank returned no results array');
  const scored = results
    .map((entry) => ({
      candidate: candidates[Number(entry.index)],
      score: Number(entry.relevance_score ?? entry.score),
    }))
    .filter((entry) => entry.candidate && Number.isFinite(entry.score));
  if (scored.length !== candidates.length) {
    throw new Error(`rerank returned ${scored.length} usable scores for ${candidates.length} candidates`);
  }
  scored.sort((left, right) => right.score - left.score);
  return scored.map((entry) => ({ ...entry.candidate, rerank_score: entry.score }));
}

const DEFAULT_MMR = 'off';
const MMR_DEFAULT_LAMBDA = 0.9;
const MMR_MAX_POOL = 50;

// One value from an option or from KNOWLEDGE_MMR: a ratio from 0 to 1 is the
// lambda, 'off' is no diversification. MCP clients send numbers as strings, so
// a numeric string counts; anything else is an error naming where it came from
// rather than a silent fallback that would change what an eval measures.
function parseMmr(value, source) {
  if (value === 'off') return { applied: false, lambda: null };
  const lambda = typeof value === 'number' ? value
    : (typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN);
  if (!Number.isFinite(lambda) || lambda < 0 || lambda > 1) {
    throw new Error(`${source} must be off or a ratio from 0 to 1`);
  }
  return { applied: true, lambda };
}

// Precedence: option > env > DEFAULT_MMR. A null/undefined option, and an
// unset or empty env, fall through to the next source.
function mmrSetting(options = {}, env = process.env) {
  const option = options?.mmr;
  if (option !== undefined && option !== null) return parseMmr(option, 'mmr');
  const fromEnv = env?.KNOWLEDGE_MMR;
  if (fromEnv !== undefined && fromEnv !== '') return parseMmr(fromEnv, 'KNOWLEDGE_MMR');
  return parseMmr(DEFAULT_MMR, 'DEFAULT_MMR');
}

// Maximal marginal relevance over the head of a ranked list. The first `pool`
// items are re-picked greedily by lambda * relevance - (1 - lambda) * the
// highest cosine to anything already picked; the rest keep their order after
// them. Relevance is the rerank score when the whole pool has one, else the
// fused score, min-max normalised inside the pool so lambda means the same on
// every scale. The top item is never demoted, ties keep input order, and an
// item with no usable vector (missing, zero, other dimension) has similarity 0,
// so it is never penalised. No threshold depends on the embedding model.
function diversify(items, vectorsByRowid, lambda, pool) {
  const size = Math.min(items.length, Math.max(0, Math.floor(pool)));
  if (size < 2) return [...items];
  const head = items.slice(0, size);
  const useRerank = head.every((item) => item.rerank_score !== undefined);
  const relevance = head.map((item) => (useRerank ? item.rerank_score : item.score));
  const low = Math.min(...relevance);
  const span = Math.max(...relevance) - low;
  const normalised = relevance.map((value) => (span > 0 ? (value - low) / span : 0));
  const similarity = (left, right) => {
    const a = vectorsByRowid.get(left.rowid);
    const b = vectorsByRowid.get(right.rowid);
    if (!a || !b) return 0;
    return Math.max(0, cosine(a, b) ?? 0);
  };
  const remaining = head.map((item, index) => ({ item, rel: normalised[index] }));
  const picked = [remaining.shift()];
  const nearest = remaining.map((entry) => similarity(entry.item, picked[0].item));
  while (remaining.length) {
    let best = 0;
    let bestScore = -Infinity;
    remaining.forEach((entry, index) => {
      const score = (lambda * entry.rel) - ((1 - lambda) * nearest[index]);
      if (score > bestScore) {
        best = index;
        bestScore = score;
      }
    });
    const [chosen] = remaining.splice(best, 1);
    nearest.splice(best, 1);
    picked.push(chosen);
    remaining.forEach((entry, index) => {
      nearest[index] = Math.max(nearest[index], similarity(entry.item, chosen.item));
    });
  }
  return [...picked.map((entry) => entry.item), ...items.slice(size)];
}

function noteKey(row) {
  return row.note_id || `${row.kind}:${row.document_id}`;
}

// A document and its chunks of about `chars`; a graph node has none.
function spanDocument(row, chars) {
  return { text: row.text, spans: row.kind === 'node' ? [] : chunkSpans(row.text, row.body, chars) };
}

// Adds `weight` x span score, on the RRF scale, to every row of the first
// `candidates` distinct notes, re-sorts, and returns the scorer those rows set.
function boostBySpan(db, ranked, rowsById, config, terms) {
  const notes = new Set();
  for (const item of ranked) {
    if (notes.size >= config.candidates) break;
    if (item.row.kind !== 'node') notes.add(noteKey(item.row));
  }
  const examined = ranked.filter((item) => notes.has(noteKey(item.row)));
  const rowids = examined.map((item) => item.rowid);
  // A reranker has already read every row in full.
  const rows = rowsById.get(rowids[0])?.text === undefined
    ? db.prepare(`SELECT rowid, kind, text, body FROM documents WHERE rowid IN (${rowids.map(() => '?').join(', ')})`).all(...rowids)
    : rowids.map((rowid) => rowsById.get(rowid));
  const documents = new Map(rows.map((row) => [Number(row.rowid), spanDocument(row, config.chars)]));
  const best = spanScorer([...documents.values()], terms);
  for (const item of examined) {
    item.span = best(documents.get(item.rowid));
    const boost = config.weight * (item.span?.score ?? 0) / (RRF_K + 1);
    item.score += boost;
    if (item.base !== undefined) item.base += boost;
  }
  ranked.sort(byScore);
  return best;
}

function byScore(left, right) {
  return (right.score - left.score) || ((right.semantic ?? -1) - (left.semantic ?? -1));
}

// The duplicate groups of an index, and the note key of every grouped note document.
function readDuplicates(db, metadata) {
  const groups = readDedupGroups(metadata);
  const notes = groups.size ? db.prepare(`
    SELECT rowid, kind, document_id, note_id FROM documents
    WHERE kind = 'note' AND rowid IN (SELECT value FROM json_each(?))
  `).all(JSON.stringify([...groups.keys()])) : [];
  return {
    groups,
    noteKeys: new Map(notes.map((row) => [Number(row.rowid), noteKey(row)])),
    noteRowids: new Map(notes.map((row) => [noteKey(row), Number(row.rowid)])),
  };
}

// Which documents of one ranked list are shown, and what each shown one stands
// for. Grouped by note, a shown document also hides its note's duplicate notes.
function createFolding({ groups, noteKeys, noteRowids }, rowsById, byNote) {
  const shown = new Map(); // shown rowid -> Map(alias key -> { rowid, match })
  const folded = new Map(); // duplicate document rowid -> shown rowid
  const seen = new Map(); // note key -> its first shown rowid
  const covered = new Map(); // duplicate note key -> shown rowid

  function emit(rowid) {
    const own = noteKey(rowsById.get(rowid));
    const aliases = new Map();
    shown.set(rowid, aliases);
    if (byNote && !seen.has(own)) seen.set(own, rowid);
    const name = (member, group, self) => {
      const key = byNote ? noteKey(rowsById.get(member)) : member;
      if ((byNote && key === own) || aliases.has(key)) return;
      aliases.set(key, { rowid: member, match: group.get(member) === group.get(self) ? 'exact' : 'near' });
    };
    const group = groups.get(rowid);
    for (const member of group?.keys() ?? []) {
      if (member === rowid || !rowsById.has(member)) continue;
      folded.set(member, rowid);
      name(member, group, rowid);
    }
    if (!byNote) return;
    const noteRowid = noteRowids.get(own);
    const noteGroup = groups.get(noteRowid);
    for (const member of noteGroup?.keys() ?? []) {
      const key = noteKeys.get(member);
      if (key === own) continue;
      if (rowsById.has(member)) name(member, noteGroup, noteRowid);
      // A duplicate note named by neither document stays visible.
      if (aliases.has(key)) covered.set(key, rowid);
    }
  }

  // False when the document takes no slot of its own.
  function take(rowid) {
    if (folded.has(rowid)) return false;
    const key = noteKey(rowsById.get(rowid));
    if (byNote && (seen.has(key) || covered.has(key))) return false;
    emit(rowid);
    return true;
  }

  // The result that stands for a nominated note document; the document itself,
  // claimed for its duplicates, when nothing shown does.
  function standIn(rowid) {
    if (shown.has(rowid)) return rowid;
    const key = noteKey(rowsById.get(rowid));
    const stands = folded.get(rowid) ?? covered.get(key) ?? (groups.has(rowid) ? seen.get(key) : undefined);
    if (stands !== undefined) return stands;
    emit(rowid);
    return rowid;
  }

  const aliasesOf = (rowid) => [...(shown.get(rowid)?.values() ?? [])]
    .sort((left, right) => left.rowid - right.rowid);

  return { take, standIn, aliasesOf };
}

// The hash provider is a lexical feature hash, not a trained embedding: its
// nearest neighbours are noise on short queries, and a long note's vector is
// diluted enough that it loses to any short note repeating the term. Giving it
// no weight leaves lexical evidence to decide the order whenever there is any;
// with no lexical match every score is zero and the secondary sort on
// semantic_score still orders the vector-only fallback.
// The semantic split is a starting point, not a measured constant. A trained
// embedding wins the paraphrased questions lexical search cannot reach, and
// loses the ones that quote an exact screen label back at the index — meaning
// similarity dilutes an exact term match. Sweep `--lexical-weight` against a
// saved eval run before treating either number as settled.
function fusionWeights(provider, lexicalWeight = null) {
  if (lexicalWeight !== null && Number.isFinite(lexicalWeight)) {
    return { semantic: Number((1 - lexicalWeight).toFixed(4)), lexical: Number(lexicalWeight.toFixed(4)) };
  }
  return provider === 'hash'
    ? { semantic: 0, lexical: 1 }
    : { semantic: 0.7, lexical: 0.3 };
}

function retrievalMode(lexicalReturned, total) {
  if (!total) return 'empty';
  if (!lexicalReturned) return 'vector';
  return lexicalReturned === total ? 'fts' : 'hybrid-fts-vector';
}

async function sqliteSearch(inputRoot, query, options = {}) {
  if (!String(query || '').trim()) throw new Error('query is required');
  const limit = Math.min(50, Math.max(1, Number(options.limit) || 8));
  const mmrState = mmrSetting(options);
  const vectorPath = options.vectorPath || 'auto';
  const applied = activeFilters(options);
  const { root, database, entry: before } = heldIndex(inputRoot, options.db);
  let { metadata } = before;
  let queryVector;
  let embeddingError;
  let index;
  const recencyOrder = recencyEnabled(root, options)
    ? (await import('./sqlite-recency.mjs')).recencyOrder
    : null;
  // The index may be rebuilt while the query is embedded; a new model embeds again.
  for (;;) {
    // A weight sweep re-scores the same questions several times over. The query
    // vector does not depend on the fusion weights, and with a real provider it
    // is the one part of a search that costs an HTTP round trip, so the caller
    // may hand in a cache to pay for it once.
    const cache = options.embeddingCache instanceof Map ? options.embeddingCache : null;
    const cacheKey = `${metadata.embedding_model}\u0000${query}`;
    queryVector = cache?.get(cacheKey);
    embeddingError = null;
    if (!queryVector) {
      const embed = metadata.embedding_provider === 'openai' ? loadEmbedConfig(root, options) : null;
      try {
        queryVector = await cachedQueryEmbedding(database, metadata, query, () => queryEmbedding(query, metadata, embed
          ? { ...options, embedUrl: embed.url, embedApiKey: embed.apiKey }
          : options));
        cache?.set(cacheKey, queryVector);
      } catch (error) {
        // An embedding server that is down (a nightly-only TEI, a stopped
        // ollama) leaves search lexical, not broken; the reply says so.
        embeddingError = error.message;
        queryVector = null;
      }
    }
    index = beginRead(inputRoot, options.db);
    if (embeddingKey(index.metadata) === embeddingKey(metadata)) break;
    index.db.exec('COMMIT');
    metadata = index.metadata;
  }
  let { db } = index;
  let reading = true;
  try {
    const settings = searchSettings(root, index.metadata, options);
    const weights = embeddingError
      ? { semantic: 0, lexical: 1 }
      : fusionWeights(index.metadata.embedding_provider, settings.lexical_weight);
    const spanConfig = settings.span;
    const vector = vectorPath === 'js' ? null : (index.vector ??= openVector(db, index.metadata));
    if (vectorPath === 'vec0' && !vector.ready) {
      throw new Error(`vector path vec0 needs sqlite-vector: ${vector.reason}`);
    }
    let vectorError = vector?.error;
    requireFilterColumns(db, applied);
    const filter = documentFilter(options);
    // How many notes and chunks a date filter left out only for having no date.
    let undated;
    if (applied.dateFrom || applied.dateTo) {
      const rest = documentFilter({ ...options, dateFrom: null, dateTo: null });
      undated = Number(db.prepare(`SELECT count(*) AS count FROM documents d
        WHERE d.kind IN ('note', 'chunk') AND d.filter_date IS NULL${rest.sql}`).get(...rest.params).count);
    }
    // Ranking needs only the ids; a reranker reads the text too, and rows read now
    // cannot change under it.
    const columns = options.rerankerUrl ? '*' : 'rowid, kind, document_id, note_id';
    const allRows = db.prepare(`SELECT ${columns} FROM documents d WHERE 1 = 1${filter.sql}`).all(...filter.params);
    const rowsById = new Map(allRows.map((row) => [Number(row.rowid), row]));

    // Documents with no indexed body cannot be matched on meaning; scoring them
    // semantically lets short metadata-only records crowd out real notes.
    let scored = null;
    if (vector?.ready && queryVector) {
      try {
        scored = vectorScores(db, queryVector, rowsById, vector.bodyless);
      } catch (error) {
        if (vectorPath === 'vec0') throw new Error(`sqlite-vector scan failed: ${error.message}`);
        vectorError = error.message;
      }
    }
    const usedVector = Boolean(vector?.ready) && !vectorError;
    scored ??= queryVector ? jsScores(db, queryVector, filter) : [];
    const semanticRanks = new Map();
    scored.forEach((item, rank) => semanticRanks.set(item.rowid, { rank, score: item.score }));

    // Word matching is exact, so inflected forms ("재시도한" vs "재시도") miss it.
    // The trigram index recovers those substring hits before fusion.
    const terms = { words: ftsTokens(query), trigrams: trigramTokens(query), neighbors: spanConfig?.neighbors };
    let wordRanks = ftsRanks(db, 'documents_fts', terms.words, filter);
    let trigramRanks = ftsRanks(db, 'documents_trgm', terms.trigrams, filter);
    const fuse = () => fuseLexicalRanks(wordRanks, trigramRanks, settings.trigram_share ?? undefined);
    let lexicalRanks = fuse();
    // Only an index built with an ontology carries the key, and the feature can
    // be switched off after the build.
    const concepts = index.metadata.ontology && loadOntologyConfig(root)
      ? matchConcepts(db, index.metadata, query)
      : [];
    let conceptRanks = new Map();
    let owners = new Set();
    const originalRanks = lexicalRanks;
    if (concepts.length) {
      // The labels follow the question's own tokens, which keep their full budget.
      const labels = concepts.flatMap((item) => item.labels).join(' ');
      const expand = (tokens) => [...new Set([...tokens(query), ...tokens(labels)])];
      wordRanks = ftsRanks(db, 'documents_fts', expand(ftsTokens), filter);
      trigramRanks = ftsRanks(db, 'documents_trgm', expand(trigramTokens), filter);
      lexicalRanks = bestRanks(lexicalRanks, fuse());
      ({ ranks: conceptRanks, owners } = conceptRanking(db, concepts, filter));
    }
    const relationPromotions = relationRanks(db, lexicalRanks, rowsById);
    const originalPromotions = owners.size ? relationRanks(db, originalRanks, rowsById) : null;

    // Fuse over the union of both candidate sets. Ranking only the semantic list
    // would cap how far a lexical match can climb, no matter how exact it is.
    const candidates = new Set([
      ...semanticRanks.keys(),
      ...lexicalRanks.keys(),
      ...relationPromotions.keys(),
      ...conceptRanks.keys(),
    ]);
    const ranked = [...candidates].map((rowid) => {
      const semanticHit = semanticRanks.get(rowid);
      const lexicalRank = lexicalRanks.get(rowid);
      const promotion = relationPromotions.get(rowid);
      const semanticRrf = semanticHit ? 1 / (RRF_K + semanticHit.rank + 1) : 0;
      const lexicalRrf = lexicalRank === undefined ? 0 : 1 / (RRF_K + lexicalRank + 1);
      const relationRrf = promotion ? 1 / (RRF_K + promotion.rank + 1) : 0;
      const conceptRrf = rrfScore(conceptRanks.get(rowid));
      return {
        rowid,
        row: rowsById.get(rowid),
        semantic: semanticHit ? semanticHit.score : null,
        lexicalRank,
        promotion,
        // Promotion is lexical evidence read through declared membership, so it
        // scales with the lexical weight. A fixed bonus stays below a top lexical
        // hit only while lexical weight is 1; at 0.7 / 0.3 it outranked one.
        score: (weights.semantic * semanticRrf) + (weights.lexical * lexicalRrf)
          + (weights.lexical * RELATION_RRF_WEIGHT * relationRrf)
          + (weights.lexical * CONCEPT_RRF_WEIGHT * conceptRrf),
        // The score this search gives with no concept matched.
        ...(originalPromotions ? {
          base: (weights.semantic * semanticRrf) + (weights.lexical * rrfScore(originalRanks.get(rowid)))
            + (weights.lexical * RELATION_RRF_WEIGHT * rrfScore(originalPromotions.get(rowid)?.rank)),
        } : {}),
      };
    }).sort(byScore);

    // Opt-in graph expansion, applied to the finished window below.
    const graphSetting = graphExpandSetting(root, index.metadata, options);
    const graphColumns = Boolean(graphSetting) && hasGraphColumns(db);
    let graph = null;

    let bestSpan = spanConfig?.weight > 0 ? boostBySpan(db, ranked, rowsById, spanConfig, terms) : null;
    // After the span boost, which the owners' ceiling has to include.
    if (owners.size) holdOwners(ranked, owners);

    // A note split into chunks would otherwise fill the top slots with itself
    // and leave no room for the sibling notes a multi-note question needs.
    // Duplicates fold in the same pass, so a dropped chunk hides nothing.
    index.duplicates ??= readDuplicates(db, index.metadata);
    const folding = createFolding(index.duplicates, rowsById, options.group !== 'none');
    const grouped = ranked.filter((item) => folding.take(item.rowid));

    // Reranking runs before the window is built, so promotion still decides
    // retrievability on the order a reader would actually see. A shortlist is
    // reordered and spliced back; the tail keeps its fused order.
    let reranked = grouped;
    let rerankState = { applied: false, error: null, depth: 0 };
    if (options.rerankerUrl) {
      const depth = Math.min(
        Math.max(limit, Number(options.rerankDepth) || DEFAULT_RERANK_DEPTH),
        grouped.length,
      );
      const shortlist = grouped.slice(0, depth);
      // The held connection is shared, so no transaction stays open across the request.
      // The graph is read before it, from the same build as the candidates.
      if (graphColumns) graph = readGraph(db);
      db.exec('COMMIT');
      reading = false;
      try {
        reranked = [...await rerankCandidates(query, shortlist, options), ...grouped.slice(depth)];
        rerankState = { applied: true, error: null, depth };
      } catch (error) {
        // Falling back to the fused order keeps search working, but a silent
        // fallback would quietly turn a benchmark into a different experiment,
        // so the failure is reported rather than swallowed.
        rerankState = { applied: false, error: error.message, depth };
      }
      // A rebuild during the request may have replaced the connection.
      db = heldIndex(inputRoot, options.db).entry.db;
    }

    // Diversifying runs on the final candidate order and before the window is
    // built, for the same reason as reranking: promotion should judge
    // retrievability on the order a reader would see. The pool is twice the
    // window (at most MMR_MAX_POOL), so at most `limit` items can enter from below it.
    let diversified = reranked;
    let mmrOutput = null;
    if (mmrState.applied) {
      // When reranked, the pool stops at the rerank shortlist so every pool item
      // carries a rerank score and MMR never mixes it with the fused order.
      const pool = Math.min(
        reranked.length, 2 * limit, MMR_MAX_POOL, rerankState.applied ? rerankState.depth : Infinity,
      );
      const head = reranked.slice(0, pool);
      const vectors = new Map();
      if (head.length) {
        const marks = head.map(() => '?').join(', ');
        for (const { rowid, embedding } of db.prepare(
          `SELECT rowid, embedding FROM documents WHERE rowid IN (${marks})`,
        ).all(...head.map((item) => item.rowid))) {
          if (embedding) vectors.set(Number(rowid), bufferVector(embedding));
        }
      }
      diversified = diversify(reranked, vectors, mmrState.lambda, pool);
      mmrOutput = {
        lambda: mmrState.lambda,
        pool,
        moved: head.filter((item, index) => diversified[index].rowid !== item.rowid).length,
      };
    }

    // Recency runs after diversifying, so MMR cannot lift a note back above its
    // replacement, and before promotion, which reads this order.
    const movedIds = new Set();
    const byRecency = (items) => {
      const ordered = recencyOrder(db, items);
      ordered.forEach((item, index) => {
        if (item !== items[index]) movedIds.add(item.row.document_id);
      });
      return ordered;
    };
    if (recencyOrder) {
      diversified = [...byRecency(diversified.slice(0, RECENCY_POOL)), ...diversified.slice(RECENCY_POOL)];
    }

    // Participants are nominated off the fused order — a contrast note usually
    // arrives at the top through forward promotion rather than its own keywords,
    // so reading lexical rank here would disqualify exactly the notes that
    // earned their place — and then take the last slots of the window instead of
    // the best ones.
    const participantPromotions = relationParticipantRanks(
      db, diversified, relationPromotions, rowsById, limit, folding.standIn,
    );
    const promotedRowids = new Set(participantPromotions.keys());
    const promoted = [...participantPromotions.entries()]
      .sort(([, left], [, right]) => left.rank - right.rank)
      .slice(0, Math.max(1, Math.floor(limit * RELATION_PARTICIPANT_WINDOW_SHARE)))
      .map(([rowid, promotion]) => ({
        ...(diversified.find((item) => item.rowid === rowid)
          ?? { rowid, row: rowsById.get(rowid), semantic: null, lexicalRank: undefined, score: 0 }),
        promotion,
      }))
      .filter((item) => item.row);
    let results = promoted.length
      ? [
        ...diversified.filter((item) => !promotedRowids.has(item.rowid)).slice(0, limit - promoted.length),
        ...promoted,
      ]
      : diversified.slice(0, limit);
    // Appended sides ignore the order above. Ordering them with the rest of the
    // pool fills a linked group's slots best first, so an old note is returned
    // only if its replacement is too.
    if (recencyOrder && promoted.length) {
      const kept = new Set(results.map((item) => item.rowid));
      const rest = diversified.slice(0, RECENCY_POOL).filter((item) => !kept.has(item.rowid));
      results = byRecency([...results, ...rest]).slice(0, results.length);
    }
    // Promotion appends to the window, so somebody leaves it. Naming who turns
    // "a sibling note dropped out" from a guess into a measurement.
    // Signal off keeps the earlier rule: a nominated side is never listed.
    const returned = recencyOrder ? new Set(results.map((item) => item.rowid)) : promotedRowids;
    const evicted = promoted.length
      ? diversified.slice(Math.max(0, limit - promoted.length), limit)
        .filter((item) => !returned.has(item.rowid))
      : [];

    // Last, so that results 1-5 are the ones the search gives without the graph.
    let graphOutput = null;
    if (graphSetting) {
      const byRank = index.metadata.embedding_provider === 'hash';
      const evidence = noteEvidence({ db, rowsById, ranked, queryVector });
      let expansion = expandGraph({
        results,
        limit,
        setting: graphSetting,
        query,
        queryVector,
        columns: graphColumns,
        loadGraph: () => graph ?? readGraph(db),
        evidence,
        aliasNotes: results.flatMap((item) => folding.aliasesOf(item.rowid))
          .map(({ rowid }) => graphNoteId(rowsById.get(rowid))),
        byRank,
      });
      // Only after a rerank, when no transaction is open across the request.
      if (rerankState.applied && expansion.survivors.length && results.length) {
        expansion = await rerankSurvivors(expansion, results.at(-1),
          (candidates) => rerankCandidates(query, candidates, options));
        // A rebuild during this request may have replaced the connection too.
        db = heldIndex(inputRoot, options.db).entry.db;
      }
      const merged = placeSurvivors(results, expansion.survivors, {
        limit,
        merge: graphSetting.merge,
        byRank,
        evidence,
        replacers: recencyOrder && expansion.survivors.length
          ? replacersOf(db, expansion.survivors.map((item) => item.id))
          : undefined,
      });
      results = merged.results;
      graphOutput = {
        ...expansion.diagnostics,
        placed_ids: merged.placed.map((item) => item.id),
        evicted_ids: merged.evicted.map((item) => item.row.document_id),
      };
    }

    const lexicalReturned = results.filter((item) => item.lexicalRank !== undefined).length;
    const fullRow = db.prepare('SELECT * FROM documents WHERE rowid = ?');
    const rows = results.map((item) => (options.rerankerUrl ? item.row : fullRow.get(item.rowid)));
    const documents = spanConfig && rows.map((row) => spanDocument(row, spanConfig.chars));
    if (documents) bestSpan ??= spanScorer(documents, terms);
    // After a rerank request the index may be another build, with other rowids.
    const readRow = (rowid) => (options.rerankerUrl ? rowsById.get(rowid) : fullRow.get(rowid));
    const aliasFields = (rowid) => {
      const aliases = folding.aliasesOf(rowid).map(({ rowid: member, match }) => {
        const row = readRow(member);
        return { id: row.document_id, note_id: row.note_id, title: row.title, path: row.path, match };
      });
      return aliases.length ? { aliases_of: aliases } : {};
    };
    return {
      query,
      root,
      database,
      ...(Object.keys(applied).length
        ? { filter: { ...applied, documents: rowsById.size, ...(undated === undefined ? {} : { undated }) } }
        : {}),
      vector_path: usedVector ? 'sqlite-vector' : 'js',
      ...(vectorError ? { vector_error: vectorError } : {}),
      retrieval: retrievalMode(lexicalReturned, results.length),
      lexical_candidates: lexicalRanks.size,
      lexical_word_matches: wordRanks.size,
      lexical_trigram_matches: trigramRanks.size,
      lexical_matches_returned: lexicalReturned,
      group: options.group === 'none' ? 'none' : 'note',
      ...(spanConfig ? { span_options: spanConfig } : {}),
      ...(settings.trigram_share === null ? {} : { trigram_share: settings.trigram_share }),
      ...(settings.calibration ? { calibration: settings.calibration } : {}),
      distinct_notes: new Set(results.map((item) => noteKey(item.row))).size,
      candidates_before_grouping: ranked.length,
      relation_promotions: relationPromotions.size,
      relation_promoted_ids: [...relationPromotions.keys()].map((rowid) => rowsById.get(rowid).document_id),
      relation_participant_promotions: participantPromotions.size,
      relation_participant_promoted_ids: [...participantPromotions.keys()]
        .map((rowid) => rowsById.get(rowid).document_id),
      relation_participant_evicted_ids: evicted.map((item) => item.row.document_id),
      fusion_weights: weights,
      query_embedding: embeddingError ? { applied: false, error: embeddingError } : { applied: true, error: null },
      ...(concepts.length ? { concept_matches: concepts } : {}),
      embedding_quality: embeddingQuality(metadata.embedding_provider),
      embedding_provider: metadata.embedding_provider,
      embedding_model: metadata.embedding_model,
      embedding_prompt: metadata.embedding_prompt || 'none',
      reranked: rerankState.applied,
      rerank_model: rerankState.applied ? (options.rerankerModel || null) : null,
      rerank_depth: rerankState.depth || null,
      rerank_error: rerankState.error,
      ...(mmrOutput ? { mmr: mmrOutput } : {}),
      ...(recencyOrder ? { recency: { applied: true, moved_ids: [...movedIds] } } : {}),
      ...(graphOutput ? { graph_expand: graphOutput } : {}),
      evidence: judgeEvidence({
        db, query, options, filter, metadata: index.metadata,
        topCos: scored[0]?.score ?? null, total: rowsById.size, returned: results.length,
      }),
      results: results.map(({
        rowid, semantic, lexicalRank, promotion, score, rerank_score: rerankScore, span, graphExpanded,
      }, position) => {
        const row = rows[position];
        // Past the rescored depth the ranking score is int8; report the float one.
        const semanticScore = semantic === null ? null : cosine(queryVector, bufferVector(row.embedding));
        return {
          kind: row.kind,
          id: row.document_id,
          note_id: row.note_id,
          title: row.title,
          section: row.section,
          path: row.path,
          source_ref: row.source_ref,
          domain: row.domain,
          score: Number(score.toFixed(8)),
          semantic_score: semanticScore === null ? null : Number(semanticScore.toFixed(6)),
          rerank_score: rerankScore === undefined ? null : Number(rerankScore.toFixed(6)),
          ...(spanConfig ? { span: span !== undefined ? span : bestSpan(documents[position]) } : {}),
          lexical_match: lexicalRank !== undefined,
          relation_promoted: promotion ? promotion.matched : 0,
          relation_promotion: promotion ? promotion.direction : null,
          text: snippet(row.text, query),
          ...(graphExpanded ? { graph_expanded: graphExpanded } : {}),
          ...aliasFields(rowid),
        };
      }),
    };
  } finally {
    if (reading) db.exec('COMMIT');
  }
}

export {
  DEFAULT_MMR, DEFAULT_RERANK_DEPTH, MMR_DEFAULT_LAMBDA, diversify, mmrSetting, rerankCandidates, sqliteSearch,
};
