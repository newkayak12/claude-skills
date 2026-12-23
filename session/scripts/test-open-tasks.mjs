import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('./open-tasks.mjs', import.meta.url))
const ev = (...names) => names.map(event => JSON.stringify({ ts: 1, event })).join('\n')

const rootDir = t => {
  const dir = mkdtempSync(join(tmpdir(), 'open-tasks-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const addTask = (root, id, task, ledger = ev('tm_open', 'daemon_spawned')) => {
  mkdirSync(join(root, id), { recursive: true })
  const file = join(root, id, 'task.json')
  writeFileSync(file, typeof task === 'string' ? task : JSON.stringify({ run_id: id, cwd: join(root, 'repo'), ...task }))
  if (ledger !== null) writeFileSync(join(root, id, 'ledger.jsonl'), ledger)
  return file
}
const run = (root, sessions = 's1') => {
  const r = spawnSync(process.execPath, [SCRIPT, '--sessions', sessions], { env: { ...process.env, HARNESS_TASKS_DIR: root }, encoding: 'utf8' })
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() }
}
const mine = (name, sid = 's1') => ({ name, opener: { session_id: sid } })

test('an open task of a listed session is printed with its id and name', t => {
  const root = rootDir(t)
  addTask(root, 'aaaa', mine('fix the thing'))
  addTask(root, 'bbbb', mine('second', 's2'))
  const r = run(root, 's1,s2')
  assert.equal(r.code, 0)
  assert.deepEqual(JSON.parse(r.out).sort((a, b) => a.id.localeCompare(b.id)), [{ id: 'aaaa', name: 'fix the thing' }, { id: 'bbbb', name: 'second' }])
})
test('a task with no name is named by its title, then the first line of its request, then its id', t => {
  const root = rootDir(t)
  addTask(root, 'aaaa', { title: 'the title', opener: { session_id: 's1' } })
  addTask(root, 'bbbb', { request: 'first line\nsecond', opener: { session_id: 's1' } })
  addTask(root, 'cccc', { opener: { session_id: 's1' } })
  assert.deepEqual(JSON.parse(run(root).out).map(x => x.name).sort(), ['cccc', 'first line', 'the title'])
})
for (const event of ['daemon_done', 'clean']) {
  test(`a task whose ledger ends in ${event} is not open`, t => {
    const root = rootDir(t)
    addTask(root, 'aaaa', mine('x'), ev('tm_open', 'daemon_spawned', event))
    assert.deepEqual(run(root), { code: 0, out: '[]', err: '' })
  })
}
test('a retry after daemon_done opens the task again', t => {
  const root = rootDir(t)
  addTask(root, 'aaaa', mine('x'), ev('tm_open', 'daemon_done', 'tm_retry'))
  assert.equal(JSON.parse(run(root).out).length, 1)
})
test('a task with no ledger is finished by its report and open without one', t => {
  const root = rootDir(t)
  addTask(root, 'aaaaaaaa-1', mine('no report'), null)
  addTask(root, 'bbbbbbbb-2', mine('reported'), null)
  const docs = join(root, 'repo', '.teams_output', 'team', 'E-bbbbbbbb')
  mkdirSync(docs, { recursive: true })
  writeFileSync(join(docs, '80-report.md'), 'done')
  assert.deepEqual(JSON.parse(run(root).out).map(x => x.name), ['no report'])
})
test('another opener, and a task with no opener.session_id, are not matched', t => {
  const root = rootDir(t)
  addTask(root, 'aaaa', mine('x', 'other'))
  addTask(root, 'bbbb', { name: 'no opener' })
  addTask(root, 'cccc', { name: 'opener without a session', opener: { entrypoint: 'cli' } })
  assert.deepEqual(run(root), { code: 0, out: '[]', err: '' })
})
test('no tasks root prints [] and exits 0', t => {
  assert.deepEqual(run(join(rootDir(t), 'nope')), { code: 0, out: '[]', err: '' })
})
test('a tasks root that cannot be read exits non-zero with the reason', t => {
  const file = join(rootDir(t), 'plain-file')
  writeFileSync(file, 'x')
  const r = run(file)
  assert.notEqual(r.code, 0)
  assert.equal(r.out, '')
  assert.match(r.err, /ENOTDIR/)
})
test('a recently modified task.json that does not parse exits non-zero', t => {
  const root = rootDir(t)
  addTask(root, 'aaaa', '{"opener":')
  const r = run(root)
  assert.notEqual(r.code, 0)
  assert.equal(r.out, '')
  assert.match(r.err, /aaaa/)
})
test('an unparsable task.json older than 24 hours is skipped', t => {
  const root = rootDir(t)
  const old = new Date(Date.now() - 25 * 3600_000)
  utimesSync(addTask(root, 'aaaa', '{"opener":'), old, old)
  addTask(root, 'bbbb', mine('x'))
  const r = run(root)
  assert.equal(r.code, 0)
  assert.deepEqual(JSON.parse(r.out), [{ id: 'bbbb', name: 'x' }])
})
// A directory in its place gives EISDIR for any user, root included.
test('a task.json that cannot be read exits non-zero however old it is', t => {
  const root = rootDir(t)
  const file = join(root, 'aaaa', 'task.json')
  mkdirSync(file, { recursive: true })
  const old = new Date(Date.now() - 25 * 3600_000)
  utimesSync(file, old, old)
  const r = run(root)
  assert.notEqual(r.code, 0)
  assert.equal(r.out, '')
  assert.match(r.err, /aaaa.*EISDIR/)
})
test('an entry with no task.json is skipped', t => {
  const root = rootDir(t)
  mkdirSync(join(root, 'empty'))
  writeFileSync(join(root, 'stray'), 'x')
  assert.deepEqual(run(root), { code: 0, out: '[]', err: '' })
})
test('no --sessions is a usage error', t => {
  const r = spawnSync(process.execPath, [SCRIPT], { env: { ...process.env, HARNESS_TASKS_DIR: rootDir(t) }, encoding: 'utf8' })
  assert.equal(r.status, 2)
  assert.match(r.stderr, /usage/)
})
