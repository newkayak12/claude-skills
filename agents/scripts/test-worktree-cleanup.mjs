import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply, bases, judge, parseWorktrees, plan, resolveBase, run, waitRunning } from './worktree-cleanup.mjs'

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

// repo ignoring .env, *.log, node_modules/ and .harness-run/ (committed on main)
function ign(t) {
  const e = mk(t)
  writeFileSync(join(e.repo, '.gitignore'), '.env\n*.log\nnode_modules/\n.harness-run/\n')
  g(e.repo, 'add', '.gitignore'); g(e.repo, 'commit', '-qm', 'ig')
  return e
}
const putIgnored = (dir, names = ['.env']) => {
  for (const n of names) {
    if (n.endsWith('/')) { mkdirSync(join(dir, n)); writeFileSync(join(dir, n, 'x'), 'x') } else writeFileSync(join(dir, n), 'secret')
  }
}

test('a merged worktree with an ignored file reads `ignored only` and is removed without force', t => {
  const e = ign(t)
  g(e.repo, 'worktree', 'add', '-q', '-b', 'b-ig', e.wt('ig'))
  writeFileSync(join(e.wt('ig'), '.env'), 'secret')
  const dry = run(['--repo', e.repo])
  assert.deepEqual(rowOf(dry.out, 'b-ig').slice(2, 4), ['ignored only', 'remove'])
  assert.match(rowOf(dry.out, 'b-ig')[4], /^1 ignored: \.env; /)
  assert.ok(existsSync(join(e.wt('ig'), '.env')))
  const r = run(['--repo', e.repo, '--apply'])
  assert.equal(r.code, 0)
  assert.deepEqual(rowOf(r.out, 'b-ig').slice(2, 4), ['ignored only', 'removed'])
  assert.ok(!existsSync(e.wt('ig')))
  assert.equal(g(e.repo, 'branch', '--list', 'b-ig'), '')
})

test('an unmerged ignored-only worktree is kept as `ignored only`', t => {
  const e = ign(t)
  g(e.repo, 'worktree', 'add', '-q', '-b', 'b-ig', e.wt('ig'))
  commit(e.wt('ig'), 'u', 'u')
  putIgnored(e.wt('ig'))
  const r = run(['--repo', e.repo, '--apply'])
  assert.deepEqual(rowOf(r.out, 'b-ig').slice(2, 4), ['ignored only', 'kept'])
  assert.ok(existsSync(join(e.wt('ig'), '.env')))
  assert.match(g(e.repo, 'branch', '--list', 'b-ig'), /b-ig/)
})

test('an ignored file plus an untracked file, or a modified tracked file, stays dirty and kept', t => {
  const e = ign(t)
  g(e.repo, 'worktree', 'add', '-q', '-b', 'b-un', e.wt('un'))
  g(e.repo, 'worktree', 'add', '-q', '-b', 'b-mod', e.wt('mod'))
  putIgnored(e.wt('un')); writeFileSync(join(e.wt('un'), 'new.txt'), 'content')
  putIgnored(e.wt('mod')); writeFileSync(join(e.wt('mod'), 'f'), 'changed')
  const r = run(['--repo', e.repo, '--apply'])
  assert.deepEqual(rowOf(r.out, 'b-un').slice(2, 4), ['dirty', 'kept'])
  assert.deepEqual(rowOf(r.out, 'b-mod').slice(2, 4), ['dirty', 'kept'])
  assert.ok(existsSync(join(e.wt('un'), 'new.txt')) && existsSync(join(e.wt('mod'), '.env')))
})

test('git worktree remove without force deletes an ignored file and refuses an untracked one', t => {
  const e = ign(t)
  g(e.repo, 'worktree', 'add', '-q', '-b', 'b-a', e.wt('a'))
  g(e.repo, 'worktree', 'add', '-q', '-b', 'b-b', e.wt('b'))
  putIgnored(e.wt('a')); writeFileSync(join(e.wt('b'), 'new.txt'), 'content')
  g(e.repo, 'worktree', 'remove', e.wt('a'))
  assert.ok(!existsSync(e.wt('a')))
  assert.throws(() => g(e.repo, 'worktree', 'remove', e.wt('b')))
  assert.ok(existsSync(e.wt('b')))
})

test('a remove row names every ignored path, a kept row shortens to 3 then …', t => {
  const e = ign(t)
  g(e.repo, 'worktree', 'add', '-q', '-b', 'b-ig', e.wt('ig'))
  g(e.repo, 'worktree', 'add', '-q', '-b', 'b-kept', e.wt('kept'))
  commit(e.wt('kept'), 'k', 'k')
  const names = ['.env', '.harness-run/', 'a.log', 'b.log', 'node_modules/']
  putIgnored(e.wt('ig'), names); putIgnored(e.wt('kept'), names)
  const r = run(['--repo', e.repo])
  const reason = rowOf(r.out, 'b-ig')[4]
  assert.match(reason, /^5 ignored: /)
  for (const n of names) assert.ok(reason.includes(n), `${n} missing from ${reason}`)
  assert.ok(!reason.includes('…'))
  const kept = rowOf(r.out, 'b-kept')
  assert.equal(kept[3], 'kept')
  assert.match(kept[4], /^5 ignored: [^,]+, [^,]+, [^,]+, …; /)
})

// origin/main (a fake remote ref) behind a local main; b-loc is merged only into local main
function ahead(t) {
  const e = mk(t)
  g(e.repo, 'update-ref', 'refs/remotes/origin/main', 'main')
  g(e.repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  g(e.repo, 'worktree', 'add', '-q', '-b', 'b-loc', e.wt('loc'))
  commit(e.wt('loc'), 'l', 'l'); g(e.repo, 'merge', '-q', '--ff-only', 'b-loc')
  return e
}

test('merged on local main counts when origin/main is behind; --base origin/main alone keeps it', t => {
  const e = ahead(t)
  const dry = run(['--repo', e.repo])
  assert.deepEqual(rowOf(dry.out, 'b-loc').slice(2, 4), ['merged', 'remove'])
  assert.match(rowOf(dry.out, 'b-loc')[4], /is on main/)
  assert.match(dry.out, /base origin\/main\+main · dry-run/)
  const only = run(['--repo', e.repo, '--base', 'origin/main'])
  assert.deepEqual(rowOf(only.out, 'b-loc').slice(2, 4), ['unmerged', 'kept'])
  assert.match(only.out, /base origin\/main · dry-run/)
  const r = run(['--repo', e.repo, '--apply'])
  assert.deepEqual(rowOf(r.out, 'b-loc').slice(2, 4), ['merged', 'removed'])
  assert.ok(!existsSync(e.wt('loc')))
  assert.equal(g(e.repo, 'branch', '--list', 'b-loc'), '')
})

// a fake teams task <dir>/tasks/<uuid> with a ledger of events; its worktree <dir>/tasks/<uuid>/worktrees/S
const UUID = 'abcdef12-3456-7890-abcd-ef1234567890'
function teams(t, events, { merged = true, ignored = true, daemon = null } = {}) {
  const e = ign(t)
  const task = join(e.dir, 'tasks', UUID)
  mkdirSync(join(task, 'worktrees'), { recursive: true })
  writeFileSync(join(task, 'task.json'), daemon ? JSON.stringify({ daemon }) : '{}')
  if (events) writeFileSync(join(task, 'ledger.jsonl'), events.map(ev => JSON.stringify({ ts: 1, event: ev })).join('\n') + '\n')
  const path = join(task, 'worktrees', 'S')
  g(e.repo, 'worktree', 'add', '-q', '-b', 'b-team', path)
  if (!merged) commit(path, 'u', 'u')
  if (ignored) putIgnored(path)
  return { ...e, path }
}
const ALIVE = `if no daemon is alive, tm_clean({task_id: "${UUID}"})`

test('teams worktree of a running task is kept even when merged, reason names tm_clean', t => {
  const e = teams(t, ['tm_open', 'daemon_spawned'])
  const r = run(['--repo', e.repo, '--apply'])
  assert.deepEqual(rowOf(r.out, 'b-team').slice(2, 4), ['running', 'kept'])
  assert.ok(rowOf(r.out, 'b-team')[4].includes(`teams task E-abcdef12 running; ${ALIVE}`))
  assert.ok(existsSync(e.path))
})

test('teams worktree with an unreadable or missing ledger counts as running', t => {
  const e = teams(t, null)
  const r = run(['--repo', e.repo, '--apply'])
  assert.deepEqual(rowOf(r.out, 'b-team').slice(2, 4), ['running', 'kept'])
  assert.ok(existsSync(e.path))
})

test('teams: the last of tm_open|tm_retry|daemon_spawned|daemon_done|clean decides', t => {
  const e = teams(t, ['tm_open', 'daemon_spawned', 'daemon_done', 'tm_retry', 'daemon_spawned'])
  assert.equal(rowOf(run(['--repo', e.repo]).out, 'b-team')[2], 'running')
})

test('teams: tm_retry_harness, daemon_restarted or daemon_resumed after daemon_done reads running', t => {
  for (const evs of [
    ['tm_open', 'daemon_spawned', 'daemon_done', 'tm_retry_harness', 'daemon_restarted'],
    ['tm_open', 'daemon_done', 'daemon_resumed'],
  ]) {
    const e = teams(t, evs)
    const row = rowOf(run(['--repo', e.repo]).out, 'b-team')
    assert.deepEqual(row.slice(2, 4), ['running', 'kept'])
    assert.ok(!row[4].includes('finished'))
  }
})

test('teams: a live daemon pid keeps a task whose ledger ends daemon_done running', t => {
  const e = teams(t, ['tm_open', 'daemon_spawned', 'daemon_done'], { daemon: { pid: process.pid } })
  assert.deepEqual(rowOf(run(['--repo', e.repo]).out, 'b-team').slice(2, 4), ['running', 'kept'])
})

test('teams: a dead daemon pid does not block a finished task', t => {
  // pid of an exited child; a small risk remains that the OS reuses it before the run
  const pid = spawnSync(process.execPath, ['-e', '']).pid
  const e = teams(t, ['tm_open', 'daemon_spawned', 'daemon_done'], { daemon: { pid } })
  assert.deepEqual(rowOf(run(['--repo', e.repo]).out, 'b-team').slice(2, 4), ['ignored only', 'tm_clean'])
})

test('teams worktree of a finished task, merged and ignored-only, is left to tm_clean', t => {
  for (const last of ['daemon_done', 'clean']) {
    const e = teams(t, ['tm_open', 'daemon_spawned', last])
    const r = run(['--repo', e.repo, '--apply'])
    assert.deepEqual(rowOf(r.out, 'b-team').slice(2, 4), ['ignored only', 'tm_clean'])
    assert.ok(rowOf(r.out, 'b-team')[4].includes('teams task E-abcdef12 finished; '))
    assert.ok(rowOf(r.out, 'b-team')[4].endsWith(`tm_clean({task_id: "${UUID}"})`))
    assert.match(r.out, /· tm_clean 1 ·/)
    assert.ok(existsSync(e.path))
    assert.notEqual(g(e.repo, 'branch', '--list', 'b-team'), '')
  }
})

test('teams worktree of a finished task, cherry-picked, is left to tm_clean', t => {
  const e = teams(t, ['tm_open', 'daemon_done'], { merged: false, ignored: false })
  commit(e.repo, 'other', 'other') // so the pick gets a new parent, hence a new SHA
  g(e.repo, 'cherry-pick', 'b-team')
  const r = run(['--repo', e.repo, '--apply'])
  assert.deepEqual(rowOf(r.out, 'b-team').slice(2, 4), ['cherry-picked', 'tm_clean'])
  assert.ok(existsSync(e.path))
  assert.notEqual(g(e.repo, 'branch', '--list', 'b-team'), '')
})

test('teams worktree of a finished task that is unmerged or dirty is kept with its reason', t => {
  const e = teams(t, ['tm_open', 'daemon_done'], { merged: false })
  const r = run(['--repo', e.repo, '--apply'])
  assert.equal(rowOf(r.out, 'b-team')[3], 'kept')
  assert.ok(rowOf(r.out, 'b-team')[4].includes('teams task E-abcdef12 finished; '))
  assert.ok(!/tm_clean/.test(rowOf(r.out, 'b-team')[4]))
  assert.ok(existsSync(e.path))
  const d = teams(t, ['tm_open', 'daemon_done'], { ignored: false })
  writeFileSync(join(d.path, 'new.txt'), 'content')
  const r2 = run(['--repo', d.repo, '--apply'])
  assert.deepEqual(rowOf(r2.out, 'b-team').slice(2, 4), ['dirty', 'kept'])
  assert.ok(!/tm_clean/.test(rowOf(r2.out, 'b-team')[4]))
  assert.ok(existsSync(d.path))
})

test('a tm_clean row is no rescue candidate and its branch survives apply', t => {
  const e = teams(t, ['tm_open', 'daemon_done'], { ignored: false })
  const p = plan(e.repo, bases(e.repo))
  assert.equal(p.worktrees.find(r => r.branch === 'b-team').action, 'tm_clean')
  assert.deepEqual(p.rescue, [])
  assert.equal(apply(e.repo, p), null)
  assert.ok(existsSync(e.path))
  assert.notEqual(g(e.repo, 'branch', '--list', 'b-team'), '')
  assert.ok(!g(e.repo, 'branch', '--list', 'rescue/*'))
})

const running = p => p.worktrees.find(r => r.branch === 'b-team')

test('waitRunning: a task that finishes during the first sleep is planned as tm_clean, no warning', t => {
  const e = teams(t, ['tm_open', 'daemon_spawned'])
  let slept = 0
  const p = waitRunning(e.repo, bases(e.repo), {
    interval: 5, max: 100, now: () => 0,
    sleep: ms => { slept++; assert.equal(ms, 5000); appendFileSync(join(e.dir, 'tasks', UUID, 'ledger.jsonl'), JSON.stringify({ ts: 2, event: 'daemon_done' }) + '\n') },
  })
  assert.equal(slept, 1)
  assert.equal(running(p).action, 'tm_clean')
  assert.deepEqual(p.warnings, [])
})

test('waitRunning: at max it returns the running row kept, with a warning', t => {
  const e = teams(t, ['tm_open', 'daemon_spawned'])
  let clock = 0
  const p = waitRunning(e.repo, bases(e.repo), { interval: 1, max: 10, now: () => clock, sleep: ms => { clock += ms } })
  assert.equal(running(p).status, 'running')
  assert.equal(running(p).action, 'kept')
  assert.equal(p.warnings.length, 1)
  assert.match(p.warnings[0], /still running after \d+s: E-abcdef12/)
})

test('waitRunning: no teams worktree, no sleep', t => {
  const e = four(t)
  const p = waitRunning(e.repo, bases(e.repo), { sleep: () => assert.fail('slept') })
  assert.equal(p.worktrees.length, 5)
  assert.deepEqual(p.warnings, [])
})

test('--wait from inside a running teams worktree does not wait on it: it is current', t => {
  const e = teams(t, ['tm_open', 'daemon_spawned'])
  const r = run(['--repo', e.path, '--wait', '--max-wait', '0'])
  assert.equal(r.code, 0)
  assert.equal(rowOf(r.out, 'b-team')[2], 'current')
  assert.ok(!/warning:/.test(r.out))
})

test('CLI --wait on a task that never finishes exits 0 with a warning; bad values exit 2', t => {
  const e = teams(t, ['tm_open', 'daemon_spawned'])
  const c = (...a) => spawnSync(process.execPath, [SCRIPT, '--repo', e.repo, ...a], { encoding: 'utf8' })
  const r = c('--wait', '--interval', '0.05', '--max-wait', '0.2')
  assert.equal(r.status, 0)
  assert.match(r.stdout, /warning: still running after 0\.2s: E-abcdef12/)
  assert.ok(existsSync(e.path))
  assert.equal(c('--wait', '--interval', 'x').status, 2)
  assert.equal(c('--wait', '--max-wait', '-1').status, 2)
  assert.equal(c('--wait', '--interval').status, 2)
})

test('a worktree not under <task>/worktrees with a task.json is not a teams worktree', t => {
  const e = ign(t)
  const task = join(e.dir, 'tasks', UUID)
  mkdirSync(task, { recursive: true }); writeFileSync(join(task, 'task.json'), '{}')
  g(e.repo, 'worktree', 'add', '-q', '-b', 'b-plain', join(task, 'S'))
  assert.deepEqual(rowOf(run(['--repo', e.repo]).out, 'b-plain').slice(2, 4), ['merged', 'remove'])
})

test('apply re-judges the branch tip: a tip that moved off every base is kept, the worktree still goes', t => {
  const e = ign(t)
  g(e.repo, 'worktree', 'add', '-q', '-b', 'b-mv', e.wt('mv'))
  const p = plan(e.repo, bases(e.repo))
  assert.equal(p.worktrees.find(r => r.name === 'b-mv').action, 'remove')
  // a child commit with the same tree: the worktree stays clean, the tip is on no base
  const tip = g(e.repo, 'rev-parse', 'b-mv')
  const moved = g(e.repo, 'commit-tree', `${tip}^{tree}`, '-p', tip, '-m', 'moved')
  g(e.repo, 'update-ref', 'refs/heads/b-mv', moved)
  assert.equal(apply(e.repo, p), null)
  assert.ok(!existsSync(e.wt('mv')))
  assert.equal(g(e.repo, 'rev-parse', 'b-mv'), moved)
  assert.match(p.worktrees.find(r => r.name === 'b-mv').reason, /branch kept \(commits not on base\)/)
})

test('the script never forces, never uses a shell, and imports nothing from teams/', () => {
  const src = readFileSync(SCRIPT, 'utf8')
  assert.ok(!/'--force'|"--force"|'-f'/.test(src))
  assert.ok(!/execSync|execFileSync|[^a-zA-Z]exec\(|shell: *true/.test(src))
  assert.ok(!/from ['"][./]*teams\/|require\(['"][./]*teams\//.test(src))
})

test('--json has bases and base, and row keys keep their order', t => {
  const e = ahead(t)
  const o = JSON.parse(run(['--repo', e.repo, '--json']).out)
  assert.equal(o.base, 'origin/main')
  assert.deepEqual(o.bases, ['origin/main', 'main'])
  assert.deepEqual(Object.keys(o.worktrees[0]), ['path', 'branch', 'status', 'action', 'reason'])
  assert.deepEqual(JSON.parse(run(['--repo', e.repo, '--base', 'main', '--json']).out).bases, ['main'])
})

test('--json prints one object', t => {
  const e = four(t)
  const r = run(['--repo', e.repo, '--json'])
  const o = JSON.parse(r.out)
  assert.equal(o.base, 'main')
  assert.deepEqual(o.bases, ['main'])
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
