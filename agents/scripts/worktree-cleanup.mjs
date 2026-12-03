#!/usr/bin/env node
// agents: clean the linked git worktrees of a repo. Used by the worktree-cleanup skill.
//
//   node worktree-cleanup.mjs [--repo <dir>] [--base <branch>] [--apply] [--json]
//                             [--wait [--interval <s>] [--max-wait <s>]]
//
// --wait polls (default every 30 s, at most 7200 s) until no teams task is running, then plans (and
// applies) as usual; at the limit the still-running worktrees stay kept with a warning, exit 0.
//
// Dry run by default: classifies every worktree and prints a table; nothing changes. --apply removes
// worktrees that are clean and merged into a base (an ancestor, or every commit patch-equivalent per
// `git cherry`) plus their branches, prunes dead worktree records, and first pins to rescue/<name> any
// commit that this run would leave on no ref (a prunable worktree's HEAD). Dirty, locked, unmerged,
// main and current worktrees are kept. Exit 0 on success, 1 if a rescue could not be made (nothing
// removed), 2 on bad args, no base, or not a git repo.
//
// Rules:
// - Bases: --base gives exactly one. Otherwise origin/HEAD's target (else main, else master) plus its
//   local twin X when the base is <remote>/X and refs/heads/X exists; merged on any base counts, so a
//   local main ahead of origin/main still counts. Unmerged is counted against the first base.
// - A worktree whose only `git status --porcelain --ignored` lines are `!!` reads `ignored only`, not
//   dirty. It is removed when merged, kept otherwise. Its reason names every ignored path git prints
//   when the action is remove (ignored files cannot be recovered from git), at most 3 then `…` when kept.
//   Any untracked or modified line keeps it `dirty`.
// - Removal is `git worktree remove` without force: it deletes ignored files and refuses untracked or
//   modified ones. `git branch -D` runs only in apply(), after the branch tip is re-judged on every base.
// - A teams worktree is <T>/<task_id>/worktrees/<name> with <T>/<task_id>/task.json. Its task is finished
//   when the last ledger.jsonl event among tm_open|tm_retry*|daemon_spawned|daemon_restarted|
//   daemon_resumed|daemon_done|clean is daemon_done or clean and task.json's daemon.pid is not a live
//   process (kill -0 succeeds or EPERM = live); an unreadable ledger counts as running. A running task's worktree is kept
//   (status `running`) even when merged. A finished task's worktree is judged like any other, but one
//   that would be removed gets action `tm_clean` instead: this script leaves it (and its branch) alone
//   and the skill calls tm_clean({task_id}), so teams records `clean`. Otherwise it is kept with its
//   reason. Nothing here imports from teams/.
// - git runs only through spawnSync argv arrays.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// git runs with argv arrays, never a shell string
export function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
  return { ok: r.status === 0, out: (r.stdout || '').trimEnd(), err: (r.stderr || '').trim() }
}

const real = p => { try { return realpathSync(p) } catch { return resolve(p) } }
const lines = s => s.split('\n').filter(Boolean)

export function parseArgs(argv) {
  const o = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--apply') o.apply = true
    else if (a === '--json') o.json = true
    else if (a === '--wait') o.wait = true
    else if (a === '--repo' || a === '--base') {
      if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`)
      o[a.slice(2)] = argv[++i]
    } else if (a === '--interval' || a === '--max-wait') {
      const v = argv[++i]
      const n = v === undefined || v === '' ? NaN : Number(v)
      if (!Number.isFinite(n) || n < 0) throw new Error(`${a} needs a number of seconds >= 0`)
      o[a === '--interval' ? 'interval' : 'maxWait'] = n
    } else throw new Error(`unknown argument ${a}`)
  }
  return o
}

// `git worktree list --porcelain` -> [{path, head, branch, detached, locked, prunable, bare}]
export function parseWorktrees(text) {
  return text.split(/\n\n+/).map(b => b.trim()).filter(Boolean).map(block => {
    const w = { path: '', head: '', branch: null, detached: false, locked: false, prunable: false, bare: false }
    for (const line of block.split('\n')) {
      const sp = line.indexOf(' ')
      const k = sp < 0 ? line : line.slice(0, sp)
      const v = sp < 0 ? '' : line.slice(sp + 1)
      if (k === 'worktree') w.path = v
      else if (k === 'HEAD') w.head = v
      else if (k === 'branch') w.branch = v.replace(/^refs\/heads\//, '')
      else if (k === 'detached') w.detached = true
      else if (k === 'locked') w.locked = v || true
      else if (k === 'prunable') w.prunable = v || true
      else if (k === 'bare') w.bare = true
    }
    return w
  })
}

// origin/HEAD's target, else main, else master; --base overrides. null when nothing resolves.
export function resolveBase(repo, given) {
  const ok = ref => git(repo, ['rev-parse', '-q', '--verify', `${ref}^{commit}`]).ok
  if (given) return ok(given) ? given : null
  const oh = git(repo, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'])
  if (oh.ok && ok(oh.out)) return oh.out
  return ['main', 'master'].find(m => ok(`refs/heads/${m}`)) || null
}

// The bases a worktree is judged against: --base alone, else origin/HEAD's target (or main/master)
// plus its local twin. [] when nothing resolves.
export function bases(repo, given) {
  const b = resolveBase(repo, given)
  if (!b) return []
  const m = given ? null : b.match(/^[^/]+\/(.+)$/)
  if (m && git(repo, ['show-ref', '--verify', '-q', `refs/heads/${m[1]}`]).ok) return [b, m[1]]
  return [b]
}

// merged: an ancestor of a base. cherry-picked: every commit has a patch-equivalent on a base. Else
// unmerged, counted against the first base. `base` is one name or an array of names.
export function judge(repo, base, sha) {
  const bs = [].concat(base)
  const short = sha.slice(0, 7)
  for (const b of bs) if (git(repo, ['merge-base', '--is-ancestor', sha, b]).ok) return { status: 'merged', reason: `HEAD ${short} is on ${b}` }
  const res = bs.map(b => ({ b, ch: git(repo, ['cherry', b, sha]) }))
  for (const { b, ch } of res) {
    if (!ch.ok) continue
    const c = lines(ch.out)
    if (!c.some(l => l.startsWith('+'))) return { status: 'cherry-picked', reason: `${c.length}/${c.length} commits patch-equivalent on ${b}` }
  }
  const first = res[0]
  if (!first.ch.ok) return { status: 'unmerged', reason: `git cherry failed, kept: ${first.ch.err.slice(0, 80)}` }
  const plus = lines(first.ch.out).filter(l => l.startsWith('+')).length
  return { status: 'unmerged', reason: `${plus} commit${plus === 1 ? '' : 's'} not on ${first.b}` }
}

// -> {id, dir, finished} for a teams worktree <T>/<task_id>/worktrees/<name>, else null
function teamsTask(path) {
  const wdir = dirname(path)
  if (basename(wdir) !== 'worktrees') return null
  const dir = dirname(wdir)
  if (!existsSync(join(dir, 'task.json'))) return null
  let last = null
  try {
    last = readFileSync(join(dir, 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean)
      .map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
      .filter(e => RELEVANT.includes(e.event) || String(e.event).startsWith('tm_retry')).pop()
  } catch { /* unreadable ledger: running */ }
  const id = basename(dir)
  let finished = last?.event === 'daemon_done' || last?.event === 'clean'
  if (finished) {
    try { if (pidAlive(JSON.parse(readFileSync(join(dir, 'task.json'), 'utf8')).daemon?.pid)) finished = false } catch { /* no pid check */ }
  }
  return { id, tag: `E-${id.slice(0, 8)}`, finished }
}

const RELEVANT = ['tm_open', 'daemon_spawned', 'daemon_restarted', 'daemon_resumed', 'daemon_done', 'clean']

// alive when signal 0 lands or is refused (EPERM); a zombie reads alive, which keeps the worktree
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }
}

function classify(repo, bs, w, isMain, cur) {
  const r = { path: w.path, branch: w.branch || '(detached)', name: w.branch, head: w.head, status: '', action: 'kept', reason: '', del: null }
  const keep = (status, reason) => Object.assign(r, { status, reason })
  if (isMain) return keep('main', 'main worktree')
  if (cur && real(w.path) === cur) return keep('current', 'the worktree this ran from')
  if (w.locked) return keep('locked', typeof w.locked === 'string' ? `locked: ${w.locked}` : 'locked')
  const team = teamsTask(w.path)
  if (team && !team.finished) return keep('running', `teams task ${team.tag} running; if no daemon is alive, tm_clean({task_id: "${team.id}"})`)
  inspect(repo, bs, w, r)
  if (team) {
    r.reason = `teams task ${team.tag} finished; ${r.reason}`
    // tm_clean removes it (and records `clean`); this script leaves it and its branch alone
    if (r.action === 'remove') Object.assign(r, { action: 'tm_clean', del: null, reason: `${r.reason}; tm_clean({task_id: "${team.id}"})` })
  }
  return r
}

function inspect(repo, bs, w, r) {
  const keep = (status, reason) => Object.assign(r, { status, reason })
  let ig = null
  if (!w.prunable) {
    // --ignored: ignored files (.env, local config) are named, since `worktree remove` deletes them
    const s = git(w.path, ['status', '--porcelain', '--ignored'])
    if (!s.ok) return keep('unknown', `status failed: ${s.err.slice(0, 80)}`)
    const st = lines(s.out)
    if (st.length) {
      const un = st.filter(l => l.startsWith('??')).length
      const igl = st.filter(l => l.startsWith('!!'))
      if (igl.length !== st.length) return keep('dirty', `${st.length - un - igl.length} modified, ${un} untracked` + (igl.length ? `, ${igl.length} ignored` : ''))
      ig = igl.map(l => l.slice(3))
    }
  }
  if (!/^[0-9a-f]{7,}$/.test(w.head) || /^0+$/.test(w.head)) return keep('unknown', 'no HEAD commit to judge')
  const gone = w.branch && !git(repo, ['show-ref', '--verify', '-q', `refs/heads/${w.branch}`]).ok
  const j = judge(repo, bs, w.head)
  const tag = gone ? 'branch gone; ' : !w.branch ? 'detached; ' : ''
  r.status = w.prunable ? 'prunable' : ig ? 'ignored only' : j.status
  r.reason = tag + (w.prunable ? 'directory missing; ' : '') + j.reason
  if (w.prunable) r.action = 'prune'
  if (j.status !== 'unmerged') {
    if (!w.prunable) r.action = 'remove'
    const protectedNames = bs.flatMap(b => [b, b.replace(/^[^/]+\//, '')])
    if (w.branch && !gone && !protectedNames.includes(w.branch)) r.del = j.status === 'merged' ? 'd' : 'D'
  }
  if (ig) {
    const shown = r.action === 'remove' ? ig : ig.length > 3 ? [...ig.slice(0, 3), '…'] : ig
    r.reason = `${ig.length} ignored: ${shown.join(', ')}; ${r.reason}`
  }
  return r
}

// Pick rescue/<name>: the lost branch name, else the worktree dir name; with the short sha if taken.
function rescueName(repo, name, sha, taken) {
  const short = sha.slice(0, 7)
  const clean = String(name).replace(/[^\w./-]+/g, '-')
  const opts = [`rescue/${clean}`, `rescue/${clean}-${short}`, `rescue/${short}`]
  return opts.find(n => !taken.has(n) && !git(repo, ['show-ref', '--verify', '-q', `refs/heads/${n}`]).ok
    && git(repo, ['check-ref-format', `refs/heads/${n}`]).ok)
}

// `base`: one name or an array of names (see bases())
export function plan(repo, base) {
  const bs = [].concat(base)
  const list = parseWorktrees(git(repo, ['worktree', 'list', '--porcelain']).out)
  const top = git(repo, ['rev-parse', '--show-toplevel'])
  const cur = top.ok ? real(top.out) : null
  const rows = list.map((w, i) => classify(repo, bs, w, i === 0, cur))
  // Rescue candidates: heads of worktrees this run removes or prunes whose commits are on no ref,
  // on no kept worktree's HEAD, and not on base. Unrelated unreachable history is never looked at.
  const going = rows.filter(r => r.action === 'remove' || r.action === 'prune')
  const keptHeads = rows.filter(r => (r.action === 'kept' || r.action === 'tm_clean') && r.head).map(r => r.head)
  const taken = new Set()
  const rescue = []
  for (const r of going) {
    if (rescue.some(x => x.sha === r.head)) continue
    if (bs.some(b => { const ch = git(repo, ['cherry', b, r.head]); return ch.ok && !lines(ch.out).some(l => l.startsWith('+')) })) continue
    if (git(repo, ['for-each-ref', '--contains', r.head, '--format=%(refname)']).out) continue
    if (keptHeads.some(h => git(repo, ['merge-base', '--is-ancestor', r.head, h]).ok)) continue
    const name = rescueName(repo, r.name || basename(r.path), r.head, taken)
    if (!name) continue
    taken.add(name)
    rescue.push({ name, sha: r.head, subject: git(repo, ['log', '-1', '--format=%s', r.head]).out, created: false })
  }
  return { base: bs[0], bases: bs, applied: false, cur, worktrees: rows, rescue, warnings: [] }
}

// Performs the plan. Returns an error string (nothing removed) or null.
export function apply(repo, p) {
  for (const x of p.rescue) {
    const b = git(repo, ['branch', x.name, x.sha])
    if (!b.ok) return `rescue ${x.name} failed: ${b.err}`
    x.created = true
  }
  p.applied = true
  for (const r of p.worktrees) {
    if (r.action === 'remove') {
      // never --force: a failed plain remove keeps the worktree
      const g = git(repo, ['worktree', 'remove', r.path])
      if (g.ok) r.action = 'removed'
      else Object.assign(r, { action: 'kept', del: null, reason: `remove failed: ${g.err.slice(0, 120)}` })
    }
  }
  git(repo, ['worktree', 'prune'])
  for (const r of p.worktrees) if (r.action === 'prune') r.action = 'pruned'
  const keptBranches = new Set(p.worktrees.filter(r => (r.action === 'kept' || r.action === 'tm_clean') && r.name).map(r => r.name))
  for (const r of p.worktrees) {
    if (!r.del || !/^(removed|pruned)$/.test(r.action)) continue
    if (keptBranches.has(r.name)) { r.reason += '; branch kept (checked out elsewhere)'; continue }
    const tip = git(repo, ['rev-parse', '-q', '--verify', `refs/heads/${r.name}`]).out
    if (!tip) continue
    // re-judge the branch tip: -d/-D only once it is confirmed on a base
    const j = judge(repo, p.bases, tip)
    if (j.status === 'unmerged') { r.reason += '; branch kept (commits not on base)'; continue }
    let d = git(repo, ['branch', j.status === 'merged' ? '-d' : '-D', r.name])
    // -d checks against the current HEAD, not base; the ancestor check above is the same bar
    if (!d.ok && j.status === 'merged') d = git(repo, ['branch', '-D', r.name])
    r.reason += d.ok ? '; branch deleted' : `; branch kept (${d.err.slice(0, 80)})`
  }
  git(repo, ['worktree', 'prune'])
  if (p.rescue.length) {
    const un = git(repo, ['fsck', '--unreachable', '--no-reflogs']).out
    for (const x of p.rescue) if (un.includes(x.sha)) p.warnings.push(`${x.sha.slice(0, 7)} is still unreachable`)
  }
  return null
}

export function format(p) {
  const rel = x => relative(p.cur || process.cwd(), real(x)) || '.'
  const cell = s => String(s).replace(/\|/g, '/')
  const t = ['| Worktree | Branch | Status | Action | Reason |', '|---|---|---|---|---|']
  for (const r of p.worktrees) t.push(`| ${[rel(r.path), r.branch, r.status, r.action, r.reason].map(cell).join(' | ')} |`)
  t.push(p.rescue.length ? `Rescue: ${p.rescue.map(x => `${x.name} (${x.subject})`).join(', ')}` : 'Rescue: none')
  for (const w of p.warnings) t.push(`warning: ${w}`)
  const n = re => p.worktrees.filter(r => re.test(r.action)).length
  const tc = n(/^tm_clean$/)
  t.push(`removed ${n(/^(remov|prun)/)} · kept ${n(/^kept$/)}${tc ? ` · tm_clean ${tc}` : ''} · rescued ${p.rescue.filter(x => x.created).length} · base ${p.bases.join('+')} · ${p.applied ? 'applied' : 'dry-run'}`)
  return t.join('\n')
}

const sleepSync = ms => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }

// plan() again and again until no worktree is `running` or `max` seconds pass (then a warning, rows kept)
export function waitRunning(repo, bs, { interval = 30, max = 7200, sleep = sleepSync, now = Date.now } = {}) {
  const start = now()
  for (;;) {
    const p = plan(repo, bs)
    const running = p.worktrees.filter(r => r.status === 'running')
    if (!running.length) return p
    if (now() - start >= max * 1000) {
      p.warnings.push(`still running after ${max}s: ${running.map(r => r.reason.match(/E-[0-9a-f]{8}/)?.[0] || r.path).join(', ')}; kept`)
      return p
    }
    sleep(interval * 1000)
  }
}

// -> {code, out, err}
export function run(argv) {
  let o
  try { o = parseArgs(argv) } catch (e) { return { code: 2, err: e.message } }
  const repo = resolve(o.repo || '.')
  if (!git(repo, ['rev-parse', '--git-common-dir']).ok || !existsSync(repo)) return { code: 2, err: `not a git repository: ${repo}` }
  const bs = bases(repo, o.base)
  if (!bs.length) return { code: 2, err: o.base ? `base not found: ${o.base}` : 'no base branch: no origin/HEAD, main or master (pass --base)' }
  const p = o.wait ? waitRunning(repo, bs, { interval: o.interval, max: o.maxWait }) : plan(repo, bs)
  if (o.apply) {
    const e = apply(repo, p)
    if (e) return { code: 1, err: e }
  }
  const out = o.json
    ? JSON.stringify({
      base: p.base, bases: p.bases, applied: p.applied,
      worktrees: p.worktrees.map(({ path, branch, status, action, reason }) => ({ path, branch, status, action, reason })),
      rescue: p.rescue, warnings: p.warnings,
    })
    : format(p)
  return { code: 0, out }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const r = run(process.argv.slice(2))
  if (r.out) console.log(r.out)
  if (r.err) console.error(r.err)
  process.exitCode = r.code
}
