import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { judge, parseWorktrees, resolveBase, run } from './worktree-cleanup.mjs'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'worktree-cleanup.mjs')
const ID = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false']

function g(cwd, ...args) {
  const r = spawnSync('git', [...ID, ...args], { cwd, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}
const commit = (cwd, file, msg) => { writeFileSync(join(cwd, file), msg); g(cwd, 'add', file); g(cwd, 'commit', '-qm', msg) }
const state = repo => g(repo, 'worktree', 'list', '--porcelain') + '\n' + g(repo, 'branch', '--list')
const cells = line => line.split('|').slice(1, -1).map(s => s.trim())
const rowOf = (out, branch) => cells(out.split('\n').find(l => l.startsWith('|') && cells(l)[1] === branch) || '')

// a real temp repo in os.tmpdir() (a symlink on macOS), removed after the test
function mk(t, base = 'main') {
  const dir = mkdtempSync(join(tmpdir(), 'wtc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repo = join(dir, 'repo')
  g(dir, 'init', '-q', '-b', base, repo)
  commit(repo, 'f', 'init')
  return { dir, repo, wt: n => join(dir, `wt-${n}`) }
}

// four linked worktrees: merged (fast-forwarded), picked (cherry-picked, new SHA), dirty, unmerged
function four(t) {
  const e = mk(t)
  for (const s of ['merged', 'picked', 'dirty', 'unmerged']) g(e.repo, 'worktree', 'add', '-q', '-b', `b-${s}`, e.wt(s))
  commit(e.wt('merged'), 'm', 'm'); g(e.repo, 'merge', '-q', '--ff-only', 'b-merged')
  commit(e.wt('picked'), 'p', 'p'); g(e.repo, 'cherry-pick', 'b-picked')
  writeFileSync(join(e.wt('dirty'), 'd'), 'd')
  commit(e.wt('unmerged'), 'u', 'u')
  return e
}

test('parseWorktrees reads path, head, branch, detached, locked, prunable', () => {
  const w = parseWorktrees([
    'worktree /r', 'HEAD aaaaaaa', 'branch refs/heads/main', '',
    'worktree /w a', 'HEAD bbbbbbb', 'detached', 'locked why not', '',
    'worktree /gone', 'HEAD ccccccc', 'branch refs/heads/feat/x', 'prunable gitdir file points to non-existent location', '',
  ].join('\n'))
  assert.equal(w.length, 3)
  assert.deepEqual([w[0].path, w[0].head, w[0].branch], ['/r', 'aaaaaaa', 'main'])
  assert.deepEqual([w[1].path, w[1].branch, w[1].detached, w[1].locked], ['/w a', null, true, 'why not'])
  assert.deepEqual([w[2].branch, !!w[2].prunable], ['feat/x', true])
})

test('dry run classifies merged, cherry-picked, dirty, unmerged and changes nothing', t => {
  const e = four(t)
  const before = state(e.repo)
  const r = run(['--repo', e.repo])
  assert.equal(r.code, 0)
  assert.match(r.out, /^\| Worktree \| Branch \| Status \| Action \| Reason \|/)
  assert.deepEqual(rowOf(r.out, 'b-merged').slice(2, 4), ['merged', 'remove'])
  assert.deepEqual(rowOf(r.out, 'b-picked').slice(2, 4), ['cherry-picked', 'remove'])
  assert.deepEqual(rowOf(r.out, 'b-dirty').slice(2, 4), ['dirty', 'kept'])
  assert.match(rowOf(r.out, 'b-dirty')[4], /1 untracked/)
  assert.deepEqual(rowOf(r.out, 'b-unmerged').slice(2, 4), ['unmerged', 'kept'])
  assert.match(rowOf(r.out, 'b-unmerged')[4], /1 commit not on main/)
  assert.deepEqual(rowOf(r.out, 'main').slice(2, 4), ['main', 'kept'])
  assert.match(r.out, /removed 2 · kept 3 · rescued 0 · base main · dry-run/)
  assert.equal(state(e.repo), before)
})

test('--apply removes only merged and cherry-picked worktrees and their branches', t => {
  const e = four(t)
  const r = run(['--repo', e.repo, '--apply'])
  assert.equal(r.code, 0)
  assert.deepEqual(rowOf(r.out, 'b-merged').slice(2, 4), ['merged', 'removed'])
  assert.deepEqual(rowOf(r.out, 'b-picked').slice(2, 4), ['cherry-picked', 'removed'])
  assert.deepEqual(rowOf(r.out, 'b-dirty').slice(2, 4), ['dirty', 'kept'])
  assert.deepEqual(rowOf(r.out, 'b-unmerged').slice(2, 4), ['unmerged', 'kept'])
  assert.match(r.out, /removed 2 · kept 3 · rescued 0 · base main · applied/)
  assert.ok(!existsSync(e.wt('merged')) && !existsSync(e.wt('picked')))
  assert.ok(existsSync(e.wt('dirty')) && existsSync(e.wt('unmerged')))
  assert.equal(g(e.repo, 'branch', '--list', 'b-merged', 'b-picked'), '')
  assert.match(g(e.repo, 'branch', '--list', 'b-dirty', 'b-unmerged'), /b-dirty[\s\S]*b-unmerged/)
  assert.equal(g(e.repo, 'branch', '--list', 'rescue/*'), '')
})

test('from inside a linked worktree: it is kept as current, main kept, branch -d fallback uses the base', t => {
  const e = four(t)
  const r = run(['--repo', e.wt('unmerged'), '--apply'])
  assert.equal(r.code, 0)
  assert.deepEqual(rowOf(r.out, 'b-unmerged').slice(2, 4), ['current', 'kept'])
  assert.deepEqual(rowOf(r.out, 'main').slice(2, 4), ['main', 'kept'])
  // b-merged is not merged into this worktree's HEAD, so plain -d refuses; it is on base, so it goes
  assert.equal(g(e.repo, 'branch', '--list', 'b-merged', 'b-picked'), '')
  assert.ok(!existsSync(e.wt('merged')) && existsSync(e.wt('unmerged')))
})

test('current worktree is kept even when it is merged', t => {
  const e = four(t)
  const r = run(['--repo', e.wt('merged'), '--apply'])
  assert.deepEqual(rowOf(r.out, 'b-merged').slice(2, 4), ['current', 'kept'])
  assert.ok(existsSync(e.wt('merged')))
  assert.match(g(e.repo, 'branch', '--list', 'b-merged'), /b-merged/)
})

test('a locked worktree is kept under --apply', t => {
  const e = mk(t)
  g(e.repo, 'worktree', 'add', '-q', '-b', 'b-lock', e.wt('lock'))
  g(e.repo, 'worktree', 'lock', e.wt('lock'))
  const r = run(['--repo', e.repo, '--apply'])
  assert.deepEqual(rowOf(r.out, 'b-lock').slice(2, 4), ['locked', 'kept'])
  assert.ok(existsSync(e.wt('lock')))
  assert.match(g(e.repo, 'branch', '--list', 'b-lock'), /b-lock/)
})

test('a detached worktree at a merged commit is judged by HEAD; no branch is deleted', t => {
  const e = mk(t)
  g(e.repo, 'worktree', 'add', '-q', '--detach', e.wt('det'), 'main')
  const before = g(e.repo, 'branch', '--list')
  const dry = run(['--repo', e.repo])
  assert.deepEqual(rowOf(dry.out, '(detached)').slice(2, 4), ['merged', 'remove'])
  assert.match(rowOf(dry.out, '(detached)')[4], /detached/)
  const r = run(['--repo', e.repo, '--apply'])
  assert.deepEqual(rowOf(r.out, '(detached)').slice(2, 4), ['merged', 'removed'])
  assert.ok(!existsSync(e.wt('det')))
  assert.equal(g(e.repo, 'branch', '--list'), before)
})

// a detached worktree with a commit that is on no ref, then its directory deleted
function lost(t) {
  const e = mk(t)
  g(e.repo, 'worktree', 'add', '-q', '--detach', e.wt('lost'), 'main')
  commit(e.wt('lost'), 'l', 'lost work')
  const sha = g(e.wt('lost'), 'rev-parse', 'HEAD')
  rmSync(e.wt('lost'), { recursive: true, force: true })
  return { ...e, sha }
}

test('prunable worktree: dry run lists it and rescue, creates nothing; --apply pins then prunes', t => {
  const e = lost(t)
  // unrelated unreachable history: an amended commit and a dropped stash
  commit(e.repo, 'a', 'to amend'); g(e.repo, 'commit', '-q', '--amend', '-m', 'amended')
  writeFileSync(join(e.repo, 'f'), 'changed'); g(e.repo, 'stash'); g(e.repo, 'stash', 'drop')
  const before = state(e.repo)
  const dry = run(['--repo', e.repo])
  assert.deepEqual(rowOf(dry.out, '(detached)').slice(2, 4), ['prunable', 'prune'])
  assert.match(dry.out, /Rescue: rescue\/wt-lost \(lost work\)/)
  assert.equal(state(e.repo), before)
  assert.match(g(e.repo, 'worktree', 'list', '--porcelain'), /prunable/)
  assert.equal(g(e.repo, 'branch', '--list', 'rescue/*'), '')

  const r = run(['--repo', e.repo, '--apply'])
  assert.equal(r.code, 0)
  assert.deepEqual(rowOf(r.out, '(detached)').slice(2, 4), ['prunable', 'pruned'])
  assert.match(r.out, /rescued 1/)
  assert.equal(g(e.repo, 'branch', '--list', 'rescue/*').replace(/^\s+/, ''), 'rescue/wt-lost')
  assert.equal(g(e.repo, 'rev-parse', 'rescue/wt-lost'), e.sha)
  assert.doesNotMatch(g(e.repo, 'worktree', 'list', '--porcelain'), /prunable/)
  // the candidate is no longer unreachable
  assert.ok(!g(e.repo, 'fsck', '--unreachable', '--no-reflogs').includes(e.sha))
})

test('an existing rescue branch is never overwritten', t => {
  const e = lost(t)
  g(e.repo, 'branch', 'rescue/wt-lost', 'main')
  const r = run(['--repo', e.repo, '--apply'])
  assert.equal(r.code, 0)
  assert.equal(g(e.repo, 'rev-parse', 'rescue/wt-lost'), g(e.repo, 'rev-parse', 'main'))
  assert.equal(g(e.repo, 'rev-parse', `rescue/wt-lost-${e.sha.slice(0, 7)}`), e.sha)
})

test('a prunable worktree whose commits are on base needs no rescue', t => {
  const e = mk(t)
  g(e.repo, 'worktree', 'add', '-q', '-b', 'b-gone', e.wt('gone'))
  rmSync(e.wt('gone'), { recursive: true, force: true })
  const r = run(['--repo', e.repo, '--apply'])
  assert.deepEqual(rowOf(r.out, 'b-gone').slice(2, 4), ['prunable', 'pruned'])
  assert.equal(g(e.repo, 'branch', '--list', 'rescue/*'), '')
  assert.equal(g(e.repo, 'branch', '--list', 'b-gone'), '')
})

test('a failing git cherry is judged unmerged, never cherry-picked', t => {
  const e = mk(t)
  const j = judge(e.repo, 'main', '1234567890abcdef1234567890abcdef12345678')
  assert.equal(j.status, 'unmerged')
  assert.match(j.reason, /git cherry failed/)
})

test('a merged worktree with an ignored file is kept and reported, never removed', t => {
  const e = mk(t)
  writeFileSync(join(e.repo, '.gitignore'), '.env\n'); g(e.repo, 'add', '.gitignore'); g(e.repo, 'commit', '-qm', 'ig')
  g(e.repo, 'worktree', 'add', '-q', '-b', 'b-ig', e.wt('ig'))
  writeFileSync(join(e.wt('ig'), '.env'), 'secret')
  const r = run(['--repo', e.repo, '--apply'])
  assert.equal(r.code, 0)
  assert.deepEqual(rowOf(r.out, 'b-ig').slice(2, 4), ['dirty', 'kept'])
  assert.match(rowOf(r.out, 'b-ig')[4], /1 ignored/)
  assert.ok(existsSync(join(e.wt('ig'), '.env')))
})

test('--json prints one object', t => {
  const e = four(t)
  const r = run(['--repo', e.repo, '--json'])
  const o = JSON.parse(r.out)
  assert.equal(o.base, 'main')
  assert.equal(o.applied, false)
  assert.deepEqual(Object.keys(o.worktrees[0]), ['path', 'branch', 'status', 'action', 'reason'])
  assert.equal(o.worktrees.find(w => w.branch === 'b-merged').status, 'merged')
  assert.deepEqual(o.rescue, [])
})

test('base: origin/HEAD target first, --base overrides, none resolves to exit 2', t => {
  const e = mk(t)
  assert.equal(resolveBase(e.repo), 'main')
  g(e.repo, 'update-ref', 'refs/remotes/origin/main', 'main')
  g(e.repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  assert.equal(resolveBase(e.repo), 'origin/main')
  assert.equal(resolveBase(e.repo, 'main'), 'main')
  assert.equal(resolveBase(e.repo, 'nope'), null)
  const dir = mkdtempSync(join(tmpdir(), 'wtc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  g(dir, 'init', '-q', '-b', 'trunk'); commit(dir, 'f', 'init')
  assert.equal(run(['--repo', dir]).code, 2)
  assert.equal(run(['--repo', dir, '--base', 'trunk']).code, 0)
  assert.equal(run(['--repo', e.repo, '--base', 'nope']).code, 2)
})

test('not a git repo and bad arguments exit 2', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wtc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.equal(run(['--repo', dir]).code, 2)
  assert.equal(run(['--repo', join(dir, 'missing')]).code, 2)
  assert.equal(run(['--bogus']).code, 2)
  assert.equal(run(['--base']).code, 2)
})

test('CLI exit codes and output', t => {
  const e = four(t)
  const ok = spawnSync('node', [SCRIPT, '--repo', e.repo], { encoding: 'utf8' })
  assert.equal(ok.status, 0)
  assert.match(ok.stdout, /dry-run/)
  const bad = spawnSync('node', [SCRIPT, '--repo', e.dir], { encoding: 'utf8' })
  assert.equal(bad.status, 2)
})
