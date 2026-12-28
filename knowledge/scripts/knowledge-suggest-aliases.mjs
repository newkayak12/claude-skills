// Alias leads from missed questions: the words a non-holdout question used that
// its required note does not contain. Reads canonical artifacts only; never
// writes the catalog, opens the index or calls an embedding provider. A lead is
// not an approved term: a person verifies it in the source first.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findKnowledgeRoot } from './knowledge-paths.mjs';
import { splitBucket } from './sqlite-eval.mjs';
import { DEFAULT_HOLDOUT_RATIO, artifactPath, asStrings, collectKnowledge, readJsonl } from './sqlite-index.mjs';
import { KOREAN_PARTICLES, koreanForms, queryWords } from './sqlite-lexical.mjs';

const RESULTS_PATH = '_knowledge/question-results.jsonl';
const OUTPUT_PATH = '_knowledge/alias-suggestions.jsonl';
const REMINDER = 'Candidates are leads, not approved terms: nothing was applied. Verify each in the source material '
  + 'behind the note (its source_refs) before adding it to the catalog aliases.';

const words = (text) => String(text).trim().split(/\s+/);

// Common particles and the plural 들 that search does not strip. Kept here so
// that search output stays as it is.
const EXTRA_PARTICLES = words('처럼 마다 보다 한테 이나 이랑 이란 이라도 이라는 밖에 조차 대로 에게서 께서 들');

// Generic verb, question and connective endings. A Hangul token ending in one,
// with something before it, is dropped whole, never cut; losing the odd real
// noun is accepted.
const ENDINGS = words(`나요 까요 니까 니다 하면 되면 으면 려면 려고 면서 지만 하는 되는 있는 없는 하던 되던 했던
  하고 해서 해야 해도 어야 는지 은지 인지 인가 는가 은가 한가 할까 될까 일까 을까
  는데 은데 인데 던데 건데 거야 이야 뭐야 뭐지
  해요 돼요 되요 예요 에요 어요 아요 여요 워요 와요 네요 군요 래요 대요 가요 세요 지요 죠 해줘 려줘 여줘 주세요`);

// Short generic lists from general English and Korean grammar. Not derived from
// any vault or model; keep them that way.
const STOPWORDS = new Set([
  // English function and question words
  ...words(`a an the and or but nor if then else than so as of in on at to for from by with without
    about into onto over under after before between through during via per is are was were be been
    being am do does did done can could should would will shall may might must have has had not no
    yes it its this that these those there here he she they them their his her we us our you your
    my me who whom whose what which when where why how all any some each both such only also just
    very more most other another same own up down out off again once please tell get gets got
    don't doesn't didn't isn't aren't wasn't weren't can't won't shouldn't`),
  // Korean question words, pronouns and function words
  ...words(`어떻게 어떤 어느 어디 어디서 왜냐면 언제 왜뭐 뭘 뭔 뭔가 뭐가 뭐를 무엇 무슨 누가 누구 얼마 얼마나 몇 왜요
    이것 그것 저것 이거 그거 저거 이게 그게 저게 이건 그건 여기 거기 저기 이런 그런 저런 이렇게 그렇게
    것 것은 것을 것이 것도 거 건 게 수 수가 때 때는 때에 중 중에 등 및 또 또는 혹은 그리고 그러면 그럼
    그런데 근데 하지만 그래서 대해 대한 대해서 관해 관한 위해 위한 때문 때문에 경우 좀 더 잘 안 못 다`),
  // Korean casual endings and predicates that stand as their own word
  ...words(`뭐야 뭐지 뭐임 이야 야 있다 있어 있음 있지 있나 없다 없어 없음 없나 돼 되 해 해줘 줘 알려
    궁금 궁금해 맞아 맞나 인지 는데 인데`),
  // Particles beyond KOREAN_PARTICLES, and stacks of them split off a Latin word
  ...words(`에는 에도 에만 에의 에서의 에서도 에서만 로는 로도 로의 로만 으로는 으로도 으로의 으로만 에게는 에게서
    까지는 까지도 부터는 와는 과는 와의 과의 만의 나 랑 하고는 란 들은 들이 들을 들의 들에 들도 들로`),
  ...EXTRA_PARTICLES,
  // An ending split off a Latin word. 인가 is left out: it is also a noun.
  ...ENDINGS.filter((ending) => ending !== '인가'),
]);

const HANGUL = /^\p{Script=Hangul}+$/u;
const NUMBER = /^[\p{N}.,:_'’-]+$/u;
const PARTICLES = new Set(KOREAN_PARTICLES);

// Line by line: word segmentation slows badly on very long strings.
const tokensOf = (text) => String(text).split('\n').flatMap(queryWords);

// What is left of a Hangul word after removing each particle it ends in.
function stemsOf(word, particles) {
  if (!HANGUL.test(word)) return [];
  return particles.filter((particle) => word.length > particle.length && word.endsWith(particle))
    .map((particle) => word.slice(0, -particle.length));
}

// The word and every form of two or more syllables left by stripping particles
// one after another.
function strippedForms(word) {
  const forms = new Set([word]);
  // A Set visits what is added to it while it is being walked.
  for (const form of forms) {
    const extra = stemsOf(form, EXTRA_PARTICLES).filter((stem) => [...stem].length >= 2);
    for (const stem of [...koreanForms(form).slice(1), ...extra]) forms.add(stem);
  }
  return [...forms];
}

// One-syllable stems, for the presence check only: never emitted as a term.
function shortStems(forms) {
  return forms.flatMap((form) => stemsOf(form, [...KOREAN_PARTICLES, ...EXTRA_PARTICLES]))
    .filter((stem) => [...stem].length === 1);
}

function isNoise(token, forms) {
  if ([...token].length < 2 || NUMBER.test(token) || PARTICLES.has(token)) return true;
  if (forms.some((form) => STOPWORDS.has(form))) return true;
  return HANGUL.test(token)
    && forms.some((form) => ENDINGS.some((ending) => form.length > ending.length && form.endsWith(ending)));
}

function pluralVariants(word) {
  const variants = [word, `${word}s`, `${word}es`];
  if (word.endsWith('s')) variants.push(word.slice(0, -1));
  if (/(s|x|z|ch|sh)es$/.test(word)) variants.push(word.slice(0, -2));
  if (word.endsWith('ies')) variants.push(`${word.slice(0, -3)}y`);
  if (word.endsWith('y')) variants.push(`${word.slice(0, -1)}ies`);
  return variants;
}

function compareText(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

// Everything the index holds about each catalogued note, its chunks included.
function readNotes(root) {
  const { documents } = collectKnowledge(root);
  // A note with no path cannot be named in the output: counted as uncatalogued.
  const notes = new Map(documents.filter((item) => item.kind === 'note' && item.path)
    .map((item) => [item.noteId, { path: item.path, parts: [item.title, item.text] }]));
  for (const chunk of documents.filter((item) => item.kind === 'chunk')) {
    notes.get(chunk.noteId)?.parts.push(chunk.text, chunk.terms);
  }
  return notes;
}

function noteVocabulary(note) {
  const text = note.parts.join('\n').normalize('NFKC').toLocaleLowerCase();
  // Also split on punctuation, so `connection_string` contains `connection`.
  const tokens = tokensOf(text);
  // One syllable is inside almost any text, so it is matched only against whole
  // tokens, as written or with their particles removed.
  const bare = tokens.flatMap((token) => {
    const forms = strippedForms(token);
    return [...forms, ...shortStems(forms)];
  });
  return {
    text,
    words: new Set([...tokens, ...text.match(/[\p{Script=Latin}\p{N}]+/gu) ?? []]),
    bare: new Set(bare.filter((form) => [...form].length === 1)),
  };
}

function isPresent(vocabulary, forms) {
  if (HANGUL.test(forms[0])) {
    return forms.some((form) => vocabulary.text.includes(form))
      || shortStems(forms).some((stem) => vocabulary.bare.has(stem));
  }
  if (/\p{Script=Hangul}/u.test(forms[0])) return vocabulary.text.includes(forms[0]);
  return pluralVariants(forms[0]).some((variant) => vocabulary.words.has(variant));
}

function suggestAliases(inputRoot, options = {}) {
  const root = findKnowledgeRoot(inputRoot);
  const questionsPath = artifactPath(root, 'questions');
  const resultsPath = join(root, RESULTS_PATH);
  for (const path of [questionsPath, resultsPath]) {
    if (!existsSync(path)) throw new Error(`suggest-aliases needs ${path}, which does not exist.`);
  }
  const holdout = Number.isFinite(options.holdout) ? options.holdout : DEFAULT_HOLDOUT_RATIO;
  const records = readJsonl(questionsPath);
  // Holdout questions leave here, before anything reads their text.
  const dev = records.filter((record) => splitBucket(String(record.id || '').trim()) >= holdout);
  const results = new Map(readJsonl(resultsPath).filter(Boolean)
    .map((row) => [String(row.question_id || '').trim(), row]));
  const notes = readNotes(root);
  const questions = dev.map((record) => ({
    id: String(record.id || '').trim(),
    required: asStrings(record.required_note_ids),
    tokens: tokensOf(record.question || '').map((token) => token.replace(/['’]s$/u, '')),
  }));

  // Whole tokens seen in the notes or dev questions: a stem must be one of them.
  const attested = new Set([
    ...[...notes.values()].flatMap((note) => tokensOf(note.parts.join('\n'))),
    ...questions.flatMap((question) => question.tokens),
  ]);

  const vocabularies = new Map();
  const suggestions = new Map();
  const uncatalogued = new Set();
  let missed = 0;
  for (const question of questions) {
    const result = results.get(question.id);
    if (!result) continue;
    if (!(result.found !== undefined ? result.found === false : result.coverage !== 'complete')) continue;
    missed += 1;
    const answered = new Set(asStrings(result.answer_note_ids));
    for (const noteId of new Set(question.required)) {
      if (answered.has(noteId)) continue;
      const note = notes.get(noteId);
      if (!note) {
        uncatalogued.add(noteId);
        continue;
      }
      if (!vocabularies.has(noteId)) vocabularies.set(noteId, noteVocabulary(note));
      for (const token of question.tokens) {
        const forms = strippedForms(token);
        if (isNoise(token, forms) || isPresent(vocabularies.get(noteId), forms)) continue;
        // Shortest attested stem, else the word itself: particles are ambiguous.
        const term = forms.slice(1).sort((left, right) => left.length - right.length)
          .find((form) => attested.has(form)) ?? token;
        if (!suggestions.has(noteId)) suggestions.set(noteId, new Map());
        const terms = suggestions.get(noteId);
        if (!terms.has(term)) terms.set(term, new Set());
        terms.get(term).add(question.id);
      }
    }
  }

  const lines = [...suggestions]
    .map(([noteId, terms]) => ({
      note_path: notes.get(noteId).path,
      candidates: [...terms]
        .sort(([left], [right]) => compareText(left, right))
        .map(([term, questionIds]) => ({ term, question_ids: [...questionIds].sort() })),
    }))
    .sort((left, right) => compareText(String(left.note_path), String(right.note_path)));
  const output = join(root, OUTPUT_PATH);
  writeFileSync(output, lines.map((line) => `${JSON.stringify(line)}\n`).join(''));

  return {
    root,
    output,
    holdout_ratio: holdout,
    questions: records.length,
    skipped_holdout_questions: records.length - dev.length,
    missed_questions: missed,
    skipped_uncatalogued_notes: uncatalogued.size,
    suggested_notes: lines.length,
    suggested_terms: lines.reduce((total, line) => total + line.candidates.length, 0),
    reminder: REMINDER,
  };
}

export { suggestAliases };
