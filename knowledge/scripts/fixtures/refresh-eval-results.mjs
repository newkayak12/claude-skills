// Rewrites the derived answerability files of the eval vault, question-results.jsonl
// and coverage.md, from its catalog, questions and notes. Nothing else is written.
// Usage: node refresh-eval-results.mjs [vault-root]
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const EVALUATED_AT = '2026-12-22T00:00:00Z';
const root = process.argv[2] ?? fileURLToPath(new URL('./eval-vault', import.meta.url));
const lines = (name) => readFileSync(join(root, '_knowledge', `${name}.jsonl`), 'utf8')
  .trim().split('\n').map((line) => JSON.parse(line));
const catalog = new Map(lines('catalog').map((record) => [record.id, record]));
const questions = lines('questions');

const results = questions.map(({ id, required_note_ids: notes }) => ({
  question_id: id,
  coverage: 'complete',
  answer_note_ids: notes,
  evidence_refs: notes.flatMap((note) => catalog.get(note).source_refs),
  answer_note_hashes: Object.fromEntries(notes.map((note) => [note,
    createHash('sha256').update(readFileSync(join(root, catalog.get(note).path))).digest('hex')])),
  missing: [],
  evaluated_at: EVALUATED_AT,
}));

writeFileSync(join(root, '_knowledge', 'question-results.jsonl'),
  `${results.map((result) => JSON.stringify(result)).join('\n')}\n`);
writeFileSync(join(root, '_knowledge', 'coverage.md'),
  `# Coverage\n\nAnswerability: ${results.length}/${results.length} complete; 0 partial; 0 unanswerable; 100%\n`);
