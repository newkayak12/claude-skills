// Text to tokens, lexical ranking over the FTS tables, and document filters.
import { activeFilters, columnClauses } from './sqlite-filter.mjs';

// The one Korean particle list: capture links across it, the index tokenizer strips it.
const KOREAN_PARTICLES = ['에서는', '에서', '으로', '에게', '까지', '부터', '와', '과', '을', '를', '이', '가', '은', '는', '의', '에', '로', '도', '만'];

const RRF_K = 60;

function tokenize(text) {
  const normalized = String(text || '').normalize('NFKC').toLocaleLowerCase();
  const tokens = [];
  try {
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
    for (const segment of segmenter.segment(normalized)) {
      if (segment.isWordLike) tokens.push(segment.segment);
    }
  } catch {
    tokens.push(...normalized.match(/[\p{L}\p{N}_-]+/gu) || []);
  }
  const compact = normalized.replace(/\s+/g, ' ');
  for (let index = 0; index <= compact.length - 3; index += 1) {
    const gram = compact.slice(index, index + 3);
    if (/\s{2}/.test(gram)) continue;
    tokens.push(`~${gram}`);
  }
  return tokens;
}

// Korean attaches particles to the noun, and the commonest nouns — 재고, 출고,
// 결제 — are two syllables: too short for the trigram index, and cut off from
// their inflected forms by exact tokens. A Hangul query word is matched as a
// prefix ("재고" reaches "재고가"), and a trailing particle is stripped into a
// second prefix ("재고를" reaches "재고"). Particles are ambiguous — 재시도 ends
// in 도 — so the stem is added beside the word, never instead of it: an
// over-strip widens recall, and the unstripped word still ranks the true match.
const PARTICLES_LONGEST_FIRST = [...KOREAN_PARTICLES]
  .sort((left, right) => right.length - left.length);
const HANGUL_WORD = /^\p{Script=Hangul}+$/u;
const MAX_QUERY_TOKENS = 24;

function koreanForms(token) {
  if (!HANGUL_WORD.test(token)) return [token];
  const particle = PARTICLES_LONGEST_FIRST.find((item) => token.endsWith(item) && [...token].length - [...item].length >= 2);
  return particle ? [token, token.slice(0, -particle.length)] : [token];
}

function queryWords(text) {
  return [...new Set(tokenize(text).filter((token) => !token.startsWith('~')))];
}

// A token ending in `*` is an FTS5 prefix query; every other token is exact.
function ftsTokens(text) {
  return [...new Set(queryWords(text).flatMap((token) => (HANGUL_WORD.test(token)
    ? koreanForms(token).filter((form) => [...form].length >= 2).map((form) => `${form}*`)
    : [token])))].slice(0, MAX_QUERY_TOKENS);
}

// The trigram tokenizer cannot match terms shorter than three characters.
function trigramTokens(text) {
  return [...new Set(queryWords(text).flatMap(koreanForms))]
    .filter((token) => [...token].length >= 3)
    .slice(0, MAX_QUERY_TOKENS);
}

function columnMatch(column, tokens) {
  return tokens.map((token) => {
    const prefix = token.endsWith('*');
    const text = prefix ? token.slice(0, -1) : token;
    return `${column}:"${text.replaceAll('"', '""')}"${prefix ? '*' : ''}`;
  }).join(' OR ');
}

function snippet(text, query, maxLength = 700) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) return normalized;
  const terms = tokenize(query).filter((token) => !token.startsWith('~'));
  const lower = normalized.toLocaleLowerCase();
  const position = terms.map((term) => lower.indexOf(term)).filter((index) => index >= 0).sort((a, b) => a - b)[0] || 0;
  const start = Math.max(0, position - Math.floor(maxLength / 3));
  const end = Math.min(normalized.length, start + maxLength);
  return `${start ? '…' : ''}${normalized.slice(start, end)}${end < normalized.length ? '…' : ''}`;
}

// A hit in the title is the strongest evidence that a document is *about* the
// query; a hit in the controlled vocabulary (summary, tags, aliases, user terms,
// symbols, entities) is deliberate curation; a hit in the body may be a single
// passing mention.
const COLUMN_RRF_WEIGHTS = { title: 0.5, terms: 0.35, body: 0.15 };

// Rank each column separately and fuse the rank lists. Scalar bm25() column
// weights cannot separate those tiers: BM25 normalises by the document's total
// length across all columns, so a long note whose title matches loses to a short
// note that merely mentions the term. Rank position carries no such scale.
// Filters read the document row plus the JSON metadata the indexer already
// stores, so scoped lookups do not require dropping into raw SQL.
const FILTERABLE_METADATA = { docType: 'doc_type', section: 'section' };

function documentFilter(options = {}, alias = 'd') {
  const clauses = [];
  const params = [];
  if (options.kind) { clauses.push(`${alias}.kind = ?`); params.push(options.kind); }
  if (options.domain) {
    // A chunk without a domain of its own is in its note's.
    clauses.push(`(${alias}.domain = ? OR (${alias}.kind = 'chunk' AND ${alias}.domain IS NULL AND EXISTS (
      SELECT 1 FROM documents p WHERE p.kind = 'note' AND p.document_id = ${alias}.note_id AND p.domain = ?)))`);
    params.push(options.domain, options.domain);
  }
  if (options.pathPrefix) { clauses.push(`${alias}.path LIKE ?`); params.push(`${options.pathPrefix}%`); }
  for (const [option, key] of Object.entries(FILTERABLE_METADATA)) {
    if (!options[option]) continue;
    clauses.push(`(json_extract(${alias}.metadata_json, '$.${key}') = ? OR json_extract(${alias}.metadata_json, '$.metadata.${key}') = ?)`);
    params.push(options[option], options[option]);
  }
  const columns = columnClauses(activeFilters(options), alias);
  clauses.push(...columns.clauses);
  params.push(...columns.params);
  return { sql: clauses.length ? ` AND ${clauses.join(' AND ')}` : '', params };
}

function ftsRanks(db, table, tokens, filter = { sql: '', params: [] }, columns = null) {
  const scores = new Map();
  for (const [column, weight] of Object.entries(COLUMN_RRF_WEIGHTS)) {
    if (columns && !columns.includes(column)) continue;
    const match = columnMatch(column, tokens);
    if (!match) continue;
    const rows = db.prepare(`
      SELECT d.rowid
      FROM ${table} f
      JOIN documents d ON d.rowid = f.rowid
      WHERE ${table} MATCH ?${filter.sql}
      ORDER BY bm25(${table})
      LIMIT 200
    `).all(match, ...filter.params);
    rows.forEach((row, index) => {
      const rowid = Number(row.rowid);
      scores.set(rowid, (scores.get(rowid) || 0) + weight / (RRF_K + index + 1));
    });
  }
  return new Map([...scores.entries()]
    .sort((left, right) => right[1] - left[1])
    .map(([rowid], index) => [rowid, index]));
}

// Collapse the word and substring rankings into one lexical ordering so the
// provider weights below still compare exactly two signals.
function fuseLexicalRanks(wordRanks, trigramRanks, trigramShare = 0.3) {
  const wordShare = 1 - trigramShare;
  const scored = [...new Set([...wordRanks.keys(), ...trigramRanks.keys()])].map((rowid) => {
    const word = wordRanks.get(rowid);
    const trigram = trigramRanks.get(rowid);
    return {
      rowid,
      score: (word === undefined ? 0 : wordShare / (RRF_K + word + 1))
        + (trigram === undefined ? 0 : trigramShare / (RRF_K + trigram + 1)),
    };
  }).sort((left, right) => right.score - left.score);
  return new Map(scored.map((item, index) => [item.rowid, index]));
}

export {
  FILTERABLE_METADATA,
  KOREAN_PARTICLES,
  RRF_K,
  documentFilter,
  ftsRanks,
  ftsTokens,
  fuseLexicalRanks,
  koreanForms,
  queryWords,
  snippet,
  tokenize,
  trigramTokens,
};
