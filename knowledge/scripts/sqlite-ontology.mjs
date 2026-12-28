// The store's ontology file: a YAML subset reader, the vocabulary an index
// stores from it, and the concepts a question matches.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { loadOntologyConfig } from './knowledge-config.mjs';
import { inside } from './knowledge-paths.mjs';
import { KOREAN_PARTICLES, koreanForms, tokenize } from './sqlite-lexical.mjs';

// ---- YAML subset ----------------------------------------------------------
// Block maps and lists, plain and quoted scalars, flow collections, `|` and `>`
// blocks, comments and `---`. Scalars stay strings; only an empty value, `~` and
// `null` are null. Everything else is an error that names its line.

const ESCAPES = { n: '\n', t: '\t', r: '\r', 0: '\0', '"': '"', '\\': '\\', '/': '/', ' ': ' ' };
const NULLS = new Set(['', '~', 'null', 'Null', 'NULL']);
const BLANK = /^\s*(?:#.*)?$/;

function parseYaml(source) {
  const lines = String(source).replace(/^\uFEFF/, '').split(/\r?\n/);
  let pos = 0;

  const fail = (message, line = pos) => {
    throw new Error(`line ${line + 1}: ${message}`);
  };
  const scalar = (text) => (NULLS.has(text) ? null : text);
  const reject = (text, line) => {
    if (/^[&*]/.test(text)) fail('anchors and aliases are not supported', line);
    if (text.startsWith('!')) fail('tags are not supported', line);
    if (/^[%@`]/.test(text) || /^\?(?:\s|$)/.test(text)) fail(`unsupported syntax "${text[0]}"`, line);
  };
  // The next line that holds content, with its indentation; null at the end.
  const peek = () => {
    for (; pos < lines.length; pos += 1) {
      const line = lines[pos];
      if (BLANK.test(line)) continue;
      if (/^ *\t/.test(line)) fail('tab in indentation');
      const indent = line.length - line.trimStart().length;
      return { indent, text: line.slice(indent).trimEnd() };
    }
    return null;
  };
  const isItem = (text) => text === '-' || text.startsWith('- ');

  // Reads a quoted scalar that opens at text[start]; it may span lines.
  const quoted = (text, start, line) => {
    const quote = text[start];
    let out = '';
    for (let i = start + 1; i < text.length; i += 1) {
      const char = text[i];
      if (char === quote) {
        if (quote === "'" && text[i + 1] === "'") { out += "'"; i += 1; continue; }
        return { value: out, end: i + 1 };
      }
      if (quote === '"' && char === '\\') {
        const next = text[i + 1];
        const hex = { x: 2, u: 4, U: 8 }[next];
        if (next === '\n') {
          i += 1;
          while (text[i + 1] === ' ' || text[i + 1] === '\t') i += 1;
        } else if (hex) {
          const digits = text.slice(i + 2, i + 2 + hex);
          if (digits.length !== hex || /[^0-9a-f]/i.test(digits)) fail('bad escape', line);
          out += String.fromCodePoint(Number.parseInt(digits, 16));
          i += 1 + hex;
        } else {
          if (!(next in ESCAPES)) fail('bad escape', line);
          out += ESCAPES[next];
          i += 1;
        }
        continue;
      }
      if (char !== '\n') { out += char; continue; }
      // A line break folds to a space, blank lines to line breaks.
      out = out.replace(/[ \t]+$/, '');
      let blank = 0;
      let j = i + 1;
      for (; j < text.length; j += 1) {
        if (text[j] === '\n') blank += 1;
        else if (text[j] !== ' ' && text[j] !== '\t') break;
      }
      out += blank ? '\n'.repeat(blank) : ' ';
      i = j - 1;
    }
    return fail('unterminated quoted scalar', line);
  };

  // A flow collection or quoted scalar that starts at `column` of the current
  // line and may span lines. It is read from `size` lines, doubled until it
  // closes, so that a file of many such values is not rejoined for each one.
  const inline = (column) => {
    for (let size = 1; ; size *= 2) {
      try {
        return inlineWithin(column, size);
      } catch (error) {
        if (pos + size >= lines.length) throw error;
      }
    }
  };
  const inlineWithin = (column, size) => {
    const first = pos;
    const text = [lines[pos].slice(column), ...lines.slice(pos + 1, pos + size)].join('\n');
    const lineAt = (index) => first + text.slice(0, index).split('\n').length - 1;
    let i = 0;
    const skip = () => {
      for (;;) {
        while (/\s/.test(text[i] ?? '')) i += 1;
        if (text[i] !== '#' || !/\s/.test(text[i - 1] ?? ' ')) return;
        while (i < text.length && text[i] !== '\n') i += 1;
      }
    };
    const node = () => {
      skip();
      const char = text[i];
      if (char === '"' || char === "'") {
        const result = quoted(text, i, lineAt(i));
        i = result.end;
        return result.value;
      }
      if (char === '[' || char === '{') return collection(char === '[' ? ']' : '}');
      reject(text.slice(i, i + 2), lineAt(i));
      const match = /^(?:[^,[\]{}:#]|:(?![\s,\]}])|(?<!\s)#)*/.exec(text.slice(i));
      const plain = match[0].trim().replace(/\s*\n\s*/g, ' ');
      if (!plain) fail(char === undefined ? 'unclosed flow collection' : `unexpected "${char}"`, lineAt(i));
      i += match[0].length;
      return scalar(plain);
    };
    const collection = (close) => {
      const opened = lineAt(i);
      const list = close === ']';
      const out = list ? [] : {};
      i += 1;
      for (;;) {
        skip();
        if (i >= text.length) fail('unclosed flow collection', opened);
        if (text[i] === close) { i += 1; return out; }
        const key = node();
        skip();
        let value = null;
        const pair = text[i] === ':';
        if (pair) {
          i += 1;
          skip();
          if (text[i] !== ',' && text[i] !== close) value = node();
          skip();
        }
        if (!list) out[String(key)] = value;
        else out.push(pair ? { [String(key)]: value } : key);
        if (text[i] === ',') i += 1;
        else if (text[i] !== close) fail(i >= text.length ? 'unclosed flow collection' : `expected "," or "${close}"`, i >= text.length ? opened : lineAt(i));
      }
    };
    const value = node();
    const end = text.indexOf('\n', i);
    if (!BLANK.test(text.slice(i, end < 0 ? text.length : end))) fail('unexpected text after a value', lineAt(i));
    pos = lineAt(i) + 1;
    return value;
  };

  // `|` and `>`: the following lines indented past the parent are the content.
  const block = (header, parent) => {
    const match = /^([|>])(?:([+-])([1-9])?|([1-9])([+-])?)?\s*(?:#.*)?$/.exec(header);
    if (!match) fail('bad block scalar header');
    const chomp = match[2] || match[5] || '';
    const digit = match[3] || match[4];
    let indent = digit ? parent + Number(digit) : null;
    const content = [];
    for (pos += 1; pos < lines.length; pos += 1) {
      const line = lines[pos];
      const width = line.length - line.replace(/^ +/, '').length;
      if (width === line.length) { content.push(indent === null ? '' : line.slice(indent)); continue; }
      if (indent === null) {
        if (width <= parent) break;
        indent = width;
      }
      if (width < indent) break;
      content.push(line.slice(indent));
    }
    let trailing = 0;
    while (content.length && content.at(-1) === '') { content.pop(); trailing += 1; }
    let text = '';
    if (match[1] === '|') text = content.join('\n');
    else {
      let breaks = 0;
      let previous = null;
      for (const line of content) {
        if (line === '') { breaks += 1; continue; }
        const indented = /^[ \t]/.test(line);
        if (previous === null) text += '\n'.repeat(breaks);
        else if (indented || previous) text += '\n'.repeat(breaks + 1);
        else text += breaks ? '\n'.repeat(breaks) : ' ';
        text += line;
        previous = indented;
        breaks = 0;
      }
    }
    if (chomp === '-') return text;
    if (chomp === '+') return text + '\n'.repeat(trailing + (content.length ? 1 : 0));
    return content.length ? `${text}\n` : '';
  };

  // A plain scalar, continued by the lines indented at least `min`.
  const plain = (first, min) => {
    const comment = /(^|\s)#/;
    const clean = (text) => {
      const cut = text.search(comment);
      const value = (cut < 0 ? text : text.slice(0, cut)).trim();
      if (/:(\s|$)/.test(value)) fail('":" is not allowed in a plain scalar; quote it');
      return { value, ended: cut >= 0 };
    };
    let { value, ended } = clean(first);
    let blank = 0;
    let next = pos + 1;
    for (; !ended && next < lines.length; next += 1) {
      const line = lines[next];
      if (!line.trim()) { blank += 1; continue; }
      const width = line.length - line.trimStart().length;
      if (width < min || line.trimStart().startsWith('#')) break;
      pos = next;
      const part = clean(line.trim());
      value += (blank ? '\n'.repeat(blank) : ' ') + part.value;
      ended = part.ended;
      blank = 0;
    }
    pos += 1;
    return scalar(value);
  };

  // The value that starts at `column` of the current line.
  const value = (column, parent) => {
    const text = lines[pos].slice(column).trimEnd();
    reject(text, pos);
    if (/^[|>]/.test(text)) return block(text, parent);
    if (/^["'[{]/.test(text)) return inline(column);
    return plain(text, parent + 1);
  };

  // `key:` at the start of a line, or null when the line is not a map entry.
  const entry = (text) => {
    if (/^["']/.test(text)) {
      const key = quoted(text, 0, pos);
      const colon = /^\s*:(?:\s+|$)/.exec(text.slice(key.end));
      return colon ? { key: key.value, rest: key.end + colon[0].length } : null;
    }
    if (/^[[{|>#]/.test(text) || isItem(text)) return null;
    const match = /^((?:[^:#]|:(?!\s|$)|(?<!\s)#)*?)\s*:(?:\s+|$)/.exec(text);
    return match ? { key: match[1], rest: match[0].length } : null;
  };

  const node = (min, parent) => {
    const line = peek();
    if (!line || line.indent < min) return null;
    const { indent, text } = line;
    reject(text, pos);
    if (isItem(text)) return sequence(indent);
    if (entry(text)) return mapping(indent);
    return value(indent, parent);
  };

  const sequence = (indent) => {
    const out = [];
    for (let line = peek(); line && line.indent >= indent; line = peek()) {
      if (line.indent > indent) fail('bad indentation');
      if (!isItem(line.text)) break;
      const rest = line.text.slice(1).trimStart();
      if (!rest || rest.startsWith('#')) {
        pos += 1;
        out.push(node(indent + 1, indent));
      } else {
        // The dash counts as indentation for what follows it on the same line.
        const column = indent + line.text.length - rest.length;
        lines[pos] = ' '.repeat(column) + rest;
        out.push(node(column, indent));
      }
    }
    return out;
  };

  const mapping = (indent) => {
    const out = {};
    for (let line = peek(); line && line.indent >= indent; line = peek()) {
      if (line.indent > indent) fail('bad indentation');
      if (isItem(line.text) || line.text === '...' || line.text.startsWith('---')) break;
      reject(line.text, pos);
      const found = entry(line.text);
      if (!found) fail('expected "key: value"');
      if (found.key === '<<') fail('merge keys are not supported');
      const rest = line.text.slice(found.rest);
      if (rest && !rest.startsWith('#')) {
        out[found.key] = value(indent + found.rest, indent);
        continue;
      }
      pos += 1;
      const next = peek();
      // A list may sit at the same indentation as the key that holds it.
      out[found.key] = next && next.indent === indent && isItem(next.text)
        ? sequence(indent)
        : node(indent + 1, indent);
    }
    return out;
  };

  if (peek()?.text === '---') pos += 1;
  const document = node(0, -1);
  if (peek()?.text === '...') pos += 1;
  const left = peek();
  if (left) fail(left.text.startsWith('---') ? 'multiple documents are not supported' : 'unexpected content');
  return document;
}

// ---- vocabulary -----------------------------------------------------------

const words = (text) => tokenize(text).filter((token) => !token.startsWith('~'));

// Every string of a value written as a string, a list or a language map.
function strings(value) {
  if (value === null || value === undefined) return [];
  if (typeof value === 'object') return Object.values(value).flatMap(strings);
  return String(value).trim() ? [String(value).trim()] : [];
}

function conceptsOf(document) {
  const concepts = [];
  for (const section of ['classes', 'relations', 'relationships']) {
    const declared = document?.[section];
    if (!declared || typeof declared !== 'object') continue;
    const items = Array.isArray(declared)
      ? declared.map((item) => [null, typeof item === 'string' ? { name: item } : item])
      : Object.entries(declared);
    for (const [key, raw] of items) {
      const item = raw && typeof raw === 'object' ? raw : {};
      const named = strings(item.label ?? item.labels);
      const id = strings(item.name ?? item.id ?? key)[0] ?? named[0];
      if (!id) continue;
      concepts.push({
        id,
        labels: named.length ? named : [id],
        synonyms: [...strings(item.synonyms), ...strings(item.aliases)],
      });
    }
  }
  return concepts;
}

// (term, concept, label) rows: a term is a trigger as normalized whole words.
function vocabRows(document) {
  const concepts = conceptsOf(document);
  const term = (text) => words(text).join(' ');
  const labelOwners = new Map();
  for (const concept of concepts) {
    for (const label of concept.labels) {
      const key = term(label);
      if (!labelOwners.has(key)) labelOwners.set(key, new Set());
      labelOwners.get(key).add(concept.id);
    }
  }
  const rows = new Map();
  let conflicts = 0;
  for (const concept of concepts) {
    const own = new Set(concept.labels.map(term));
    const triggers = new Set([...own, ...concept.synonyms.map(term)]);
    for (const trigger of triggers) {
      if ([...trigger].length < 2) continue;
      // Another concept is called this; the word means that concept.
      if (!own.has(trigger) && labelOwners.has(trigger)) { conflicts += 1; continue; }
      for (const label of concept.labels) {
        rows.set(JSON.stringify([trigger, concept.id, label]), { term: trigger, concept: concept.id, label });
      }
    }
  }
  const terms = new Set([...rows.values()].map((row) => row.term));
  return {
    rows: [...rows.values()],
    concepts: concepts.length,
    terms: terms.size,
    conflicts,
    longest: Math.max(0, ...[...terms].map((item) => item.split(' ').length)),
  };
}

// What an index takes from the store's ontology: null when the feature is off or
// no file is at the default location, `error` when a file cannot be used, and
// `bytes` whenever a file was read, so that editing it makes the index stale.
function readOntology(root) {
  const config = loadOntologyConfig(root);
  if (!config) return null;
  const absolute = resolve(root, config.path);
  if (!inside(root, absolute)) return { error: `${config.path}: outside the store` };
  if (!existsSync(absolute)) return config.explicit ? { error: `${config.path}: not found` } : null;
  const path = relative(root, absolute);
  let bytes;
  try {
    // A link may leave the store; the root may itself sit under one.
    if (!inside(realpathSync(root), realpathSync(absolute))) return { error: `${config.path}: outside the store` };
    bytes = readFileSync(absolute);
    return { path, bytes, ...vocabRows(parseYaml(bytes.toString('utf8'))) };
  } catch (error) {
    return { path, bytes, error: `${path}: ${error.message}` };
  }
}

// ---- query ----------------------------------------------------------------

// The forms a question word may stand for: itself, without a Korean particle,
// and without one written after a word of another script ("API를").
function wordForms(word) {
  const mixed = /^(.*[^\p{Script=Hangul}])(\p{Script=Hangul}+)$/u.exec(word);
  return mixed && KOREAN_PARTICLES.includes(mixed[2]) ? [word, mixed[1]] : koreanForms(word);
}

function occursIn(queryWords, term) {
  const parts = term.split(' ');
  const last = parts.length - 1;
  return queryWords.some((_, start) => parts.every((part, offset) => {
    const word = queryWords[start + offset];
    return word !== undefined && (offset === last ? wordForms(word).includes(part) : word === part);
  }));
}

// The concepts a question names by a trigger without using all their labels.
function matchConcepts(db, metadata, query) {
  const { longest } = JSON.parse(metadata.ontology);
  const asked = words(query);
  const lookup = db.prepare('SELECT concept, term FROM vocab WHERE term = ?');
  const spans = [];
  for (let start = 0; start < asked.length; start += 1) {
    for (let end = start + 1; end <= Math.min(asked.length, start + longest); end += 1) {
      const head = asked.slice(start, end - 1);
      for (const form of wordForms(asked[end - 1])) {
        const rows = lookup.all([...head, form].join(' '));
        if (rows.length) spans.push({ start, end, rows });
      }
    }
  }
  // The longest match wins over a shorter one inside it.
  const outer = spans.filter((span) => !spans.some((other) => other.start <= span.start
    && other.end >= span.end && other.end - other.start > span.end - span.start));
  const labelsOf = db.prepare('SELECT DISTINCT label FROM vocab WHERE concept = ?');
  const matches = new Map();
  for (const { rows } of outer) {
    for (const { concept, term } of rows) {
      const labels = labelsOf.all(concept)
        .map((row) => row.label)
        .filter((label) => !occursIn(asked, words(label).join(' ')));
      if (labels.length) matches.set(JSON.stringify([term, concept]), { term, labels });
    }
  }
  return [...matches.values()];
}

// FTS tokens that match each text as a phrase; a Korean ending may follow it.
function phraseTokens(texts) {
  return [...new Set(texts.map((text) => words(text).join(' ')).filter(Boolean)
    .map((phrase) => (/\p{Script=Hangul}$/u.test(phrase) ? `${phrase}*` : phrase)))];
}

export { matchConcepts, occursIn, parseYaml, phraseTokens, readOntology, vocabRows, words };
