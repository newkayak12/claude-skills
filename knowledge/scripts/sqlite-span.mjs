// Small chunks inside a document, cut at query time: the one with the most hits
// is picked and widened by its neighbours. Positions are UTF-16 offsets into the
// stored text, as knowledge_get pages it.

// Paragraph, then sentence or line, then any whitespace.
const BREAKS = [/\n[^\S\n]*\n/g, /[.!?。！？](?=\s)|\n/g, /\s/g];
const WORD_SHARE = 0.7;
const TRIGRAM_SHARE = 0.3;

function cut(text, from, chars) {
  const window = text.slice(from, from + chars);
  for (const pattern of BREAKS) {
    let at = 0;
    for (const match of window.matchAll(pattern)) at = match.index + match[0].length;
    if (at >= chars / 2) return from + at;
  }
  const end = from + chars;
  // Never between the two halves of a surrogate pair.
  return /[\uD800-\uDBFF]/.test(text[end - 1]) ? end - 1 : end;
}

// Chunks of about `chars` over the body, which ends the text: no gap, no overlap.
function chunkSpans(text, body, chars) {
  const spans = [];
  if (!body || !text.endsWith(body)) return spans;
  for (let start = text.length - body.length; start < text.length;) {
    const end = text.length - start <= chars ? text.length : cut(text, start, chars);
    spans.push({ start, end });
    start = end;
  }
  return spans;
}

const LETTER_OR_DIGIT = /^[\p{L}\p{N}]$/u;

function wordCharAt(text, index) {
  const code = text.codePointAt(index);
  return code !== undefined && LETTER_OR_DIGIT.test(String.fromCodePoint(code));
}

function wordCharBefore(text, index) {
  // A code point above the BMP starts two units back.
  return index > 0 && wordCharAt(text, text.codePointAt(index - 2) > 0xFFFF ? index - 2 : index - 1);
}

// A word matches as the full-text index would: whole, or as a prefix when it ends
// in `*`. No regex per word: compiling one costs more than searching the chunks.
function wordTest(token) {
  const prefix = token.endsWith('*');
  const stem = prefix ? token.slice(0, -1) : token;
  return (text) => {
    for (let at = text.indexOf(stem); at !== -1; at = text.indexOf(stem, at + 1)) {
      if (!wordCharBefore(text, at) && (prefix || !wordCharAt(text, at + stem.length))) return true;
    }
    return false;
  };
}

// `documents` are {text, spans}; a token is rarer, and worth more, the fewer of
// their chunks hold it. Returns a function giving one document's best span.
function spanScorer(documents, { words, trigrams, neighbors }) {
  const tests = [...words.map(wordTest), ...trigrams.map((token) => (text) => text.includes(token))];
  const hits = (text) => {
    const normalized = text.normalize('NFKC').toLocaleLowerCase();
    return tests.map((test) => test(normalized));
  };
  const chunkHits = new Map();
  const hitsOf = (document) => {
    if (!chunkHits.has(document)) {
      chunkHits.set(document, document.spans.map(({ start, end }) => hits(document.text.slice(start, end))));
    }
    return chunkHits.get(document);
  };

  const chunks = documents.flatMap(hitsOf);
  const idf = tests.map((_, token) => Math.log(1 + (chunks.length + 1)
    / (1 + chunks.filter((found) => found[token]).length)));
  const total = (from, to) => idf.slice(from, to).reduce((sum, value) => sum + value, 0);
  const wordTotal = total(0, words.length);
  const trigramTotal = total(words.length);
  const measure = (found) => found.reduce((sum, hit, token) => {
    if (!hit) return sum;
    return sum + (token < words.length
      ? WORD_SHARE * idf[token] / wordTotal
      : TRIGRAM_SHARE * idf[token] / trigramTotal);
  }, 0);

  return (document) => {
    if (!document?.spans?.length) return null;
    const scores = hitsOf(document).map(measure);
    const best = scores.reduce((top, score, index) => (score > scores[top] ? index : top), 0);
    if (!scores[best]) return null;
    const first = Math.max(0, best - neighbors);
    const last = Math.min(document.spans.length - 1, best + neighbors);
    const { start } = document.spans[first];
    const { end } = document.spans[last];
    const text = document.text.slice(start, end);
    // Tokens hold no whitespace, so where whitespace separates the chunks the
    // window hits what any of them hits and need not be searched again.
    const separate = document.spans.slice(first, last).every((span) => /\s/.test(document.text[span.end - 1])
      || /\s/.test(document.text[span.end]));
    const found = hitsOf(document);
    const score = measure(separate
      ? tests.map((_, token) => found.slice(first, last + 1).some((chunk) => chunk[token]))
      : hits(text));
    return { start, end, score: Math.min(1, Number(score.toFixed(6))), text };
  };
}

export { chunkSpans, spanScorer };
