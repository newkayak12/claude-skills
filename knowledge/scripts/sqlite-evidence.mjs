// Whether a search found evidence at all. The cosine floor comes from the index's
// own vectors at build time and the lexical thresholds are shares of the query and
// of the corpus, so nothing here depends on which embedding model built the index.
// The judgement is reported beside the results and never reorders them.
import { mkdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { cachedQueryEmbedding } from './knowledge-cache.mjs';
import { queryEmbedding } from './sqlite-embed.mjs';
import { ftsTokens, tokenize } from './sqlite-lexical.mjs';
import { cosine } from './sqlite-vector.mjs';

// Everyday questions no particular vault is about. Their best cosine is what an
// unrelated question scores here. Changing one moves every floor.
const PROBES = {
  other: [
    'Who painted the ceiling of the Sistine Chapel?',
    'How do vaccines train the immune system?',
    'What is the capital of Mongolia?',
    'How is espresso different from filter coffee?',
    'When did the Roman Empire fall?',
    'Why do cats purr?',
    'How does a jet engine work?',
    'Which novel begins with the words call me Ishmael?',
    'How many players are on a volleyball team?',
    'What makes a volcano erupt?',
    'How do I teach a toddler to share toys?',
    'Who invented the printing press?',
    'What is the difference between a viola and a cello?',
    'Which language is spoken in Brazil?',
    'How do black holes form?',
    'What should I wear to a job interview?',
  ],
  hangul: [
    '세종대왕은 언제 한글을 만들었나요?',
    '비행기는 어떻게 하늘을 나나요?',
    '고양이는 왜 상자를 좋아하나요?',
    '브라질에서는 어떤 언어를 쓰나요?',
    '화산은 왜 폭발하나요?',
    '마라톤을 처음 준비하려면 어떻게 하나요?',
    '피아노 건반은 모두 몇 개인가요?',
    '감기에 걸리면 왜 열이 나나요?',
    '에스프레소와 드립 커피는 무엇이 다른가요?',
    '로마 제국은 언제 멸망했나요?',
    '블랙홀은 어떻게 생기나요?',
    '배구는 한 팀에 몇 명이 뛰나요?',
    '면접에는 어떤 옷을 입어야 하나요?',
    '인쇄술은 누가 발명했나요?',
    '아이에게 양보를 어떻게 가르치나요?',
    '몽골의 수도는 어디인가요?',
  ],
};
const HANGUL = /\p{Script=Hangul}/u;
// Scaled MADs above the median; 1.4826 makes a MAD comparable to a standard deviation.
const Z = 1;
const MAD_SCALE = 1.4826;
const MAX_TERMS = 24;

// Highest first: the search option, then the environment, then the default.
const THRESHOLDS = [
  { key: 'evidenceMinCos', flag: '--evidence-min-cos', env: 'KNOWLEDGE_EVIDENCE_MIN_COS', min: -1, fallback: null },
  { key: 'evidenceLexicalShare', flag: '--evidence-lexical-share', env: 'KNOWLEDGE_EVIDENCE_LEXICAL_SHARE', min: 0, fallback: 0.5 },
  { key: 'evidenceRareShare', flag: '--evidence-rare-share', env: 'KNOWLEDGE_EVIDENCE_RARE_SHARE', min: 0, fallback: 0.1 },
];

// The number a threshold value stands for, or null when it is not a usable one.
function thresholdValue(value, { min }) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const number = Number(value);
  return number >= min && number <= 1 ? number : null;
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

// The floor per query language, or null when there is nothing to measure or the
// model could not be asked. `vectors` are those of the documents that have text.
async function calibrateEvidence(database, vectors, metadata, config) {
  if (metadata.embedding_provider === 'hash' || !vectors.length) return null;
  const floor = {};
  // Probe vectors are cached apart from the search queries, which evict their
  // oldest rows, so a rebuild with nothing new to embed makes no request.
  const cache = join(dirname(database), 'evidence-probes');
  try {
    // Without the directory the probes are only computed again next time.
    if (process.env.KNOWLEDGE_CACHE !== 'off') mkdirSync(cache, { recursive: true });
  } catch {}
  try {
    for (const [language, probes] of Object.entries(PROBES)) {
      const tops = [];
      for (const probe of probes) {
        const vector = await cachedQueryEmbedding(join(cache, basename(database)), metadata, probe,
          () => queryEmbedding(probe, metadata, config));
        tops.push(vectors.reduce((best, document) => Math.max(best, cosine(vector, document) ?? -1), -1));
      }
      const middle = median(tops);
      floor[language] = middle + Z * MAD_SCALE * median(tops.map((top) => Math.abs(top - middle)));
    }
  } catch (error) {
    const reason = String(error.message).replace(/\s+/g, ' ');
    process.stderr.write(`knowledge: evidence floor not calibrated (${reason}); search will not judge by cosine until the next index.\n`);
    return null;
  }
  return floor;
}

// Each query word with the documents in scope that hold any of its indexed forms.
function queryTerms(db, query, filter) {
  const words = [...new Set(tokenize(query).filter((token) => !token.startsWith('~')))].slice(0, MAX_TERMS);
  const holders = db.prepare(`
    SELECT d.rowid FROM documents_fts f
    JOIN documents d ON d.rowid = f.rowid
    WHERE documents_fts MATCH ?${filter.sql}
  `);
  return words.flatMap((word) => {
    const forms = ftsTokens(word);
    if (!forms.length) return [];
    const match = forms.map((form) => {
      const prefix = form.endsWith('*');
      return `"${(prefix ? form.slice(0, -1) : form).replaceAll('"', '""')}"${prefix ? '*' : ''}`;
    }).join(' OR ');
    return [{ word, rowids: holders.all(match, ...filter.params).map((row) => Number(row.rowid)) }];
  });
}

function storedFloor(metadata, query) {
  try {
    const floor = JSON.parse(metadata.evidence_floor)[HANGUL.test(query) ? 'hangul' : 'other'];
    return Number.isFinite(floor) ? floor : null;
  } catch {
    return null;
  }
}

// `topCos` is the best cosine in the filter scope, `total` the documents in it.
function judgeEvidence({ db, query, options, filter, metadata, topCos, total, returned }) {
  const [minCos, lexicalShare, rareShare] = THRESHOLDS.map((threshold) => thresholdValue(options[threshold.key], threshold)
    ?? thresholdValue(process.env[threshold.env], threshold) ?? threshold.fallback);
  const terms = queryTerms(db, query, filter);
  const covered = new Map();
  let weight = 0;
  for (const { rowids } of terms) {
    const rarity = Math.log(1 + (total - rowids.length + 0.5) / (rowids.length + 0.5));
    weight += rarity;
    for (const rowid of rowids) covered.set(rowid, (covered.get(rowid) ?? 0) + rarity);
  }
  const best = [...covered.values()].reduce((left, right) => Math.max(left, right), 0);
  const lexicalHit = best > 0 && best >= lexicalShare * weight;
  const rare = Math.max(1, rareShare * total);
  const rareTerms = terms.filter(({ rowids }) => rowids.length >= 1 && rowids.length <= rare).map(({ word }) => word);

  const hash = metadata.embedding_provider === 'hash';
  const byCosine = !hash && topCos !== null;
  const floor = byCosine ? minCos ?? storedFloor(metadata, query) : null;
  let weak;
  let reason = null;
  if (!returned) weak = true;
  // Hash vectors carry no meaning and words alone blocked answerable questions
  // phrased unlike the notes, so a hash index reports its clues without judging.
  else if (hash) [weak, reason] = [false, 'not judged: hash embedding (lexical-baseline)'];
  else if (lexicalHit) weak = false;
  else if (byCosine) weak = floor !== null && topCos < floor;
  else weak = !rareTerms.length;
  return {
    weak,
    reason,
    top_cos: topCos,
    lexical_hit: lexicalHit,
    rare_terms: rareTerms,
    thresholds: { top_cos: floor, lexical_share: lexicalShare, rare_share: rareShare },
  };
}

export { THRESHOLDS, calibrateEvidence, judgeEvidence, thresholdValue };
