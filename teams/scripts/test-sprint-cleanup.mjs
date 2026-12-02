// test-sprint-cleanup.mjs - teams:sprint ends with a worktree cleanup before the next tm_open.
//
//   node --test teams/scripts/test-sprint-cleanup.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEAMS = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(TEAMS, p), 'utf8');
const SKILL = read('skills/sprint/SKILL.md');
const section = (name) => {
  const m = SKILL.match(new RegExp(`^## ${name}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm'));
  assert.ok(m, `section ${name} exists`);
  return m[1];
};
const steps = (body) => body.split('\n').reduce((acc, line) => {
  if (/^\d+\. /.test(line)) acc.push(line);
  else if (acc.length && /^ {2,}\S/.test(line)) acc[acc.length - 1] += ' ' + line.trim();
  return acc;
}, []);

test('the last numbered Process step runs agents:worktree-cleanup, dry run first, before the next tm_open', () => {
  const all = steps(section('Process'));
  const last = all[all.length - 1];
  assert.match(last, /^7\. /);
  for (const word of ['agents:worktree-cleanup', 'dry run', '--apply', 'ignored', 'running', 'tm_clean', 'before', 'tm_open']) {
    assert.ok(last.includes(word), `last step names ${word}`);
  }
  assert.match(last, /confirm/i);
  assert.ok(last.indexOf('dry run') < last.indexOf('--apply'), 'dry run precedes --apply');
  assert.ok(last.indexOf('--apply') < last.search(/confirm/i) || /only after[^.]*confirm|confirm[^.]*before[^.]*--apply/i.test(last),
    'apply waits on the confirmation');
  assert.match(last, /without the agents plugin|agents plugin[^.]*(absent|missing|not installed)/i);
  assert.match(last, /skip/i);
});

test('Output Template and Related Skills name agents:worktree-cleanup', () => {
  assert.ok(section('Output Template').includes('Worktrees:'));
  assert.ok(section('Related Skills').includes('agents:worktree-cleanup'));
});

for (const file of ['README.md', 'KOR.md']) {
  test(`${file} teams:sprint row names agents:worktree-cleanup`, () => {
    const row = read(file).split('\n').find((l) => l.includes('`teams:sprint`'));
    assert.ok(row, 'sprint row exists');
    assert.ok(row.includes('agents:worktree-cleanup'));
  });
}
