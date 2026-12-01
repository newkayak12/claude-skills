#!/usr/bin/env node
// agents: clean the linked git worktrees of a repo. Used by the worktree-cleanup skill.
//
//   node worktree-cleanup.mjs [--repo <dir>] [--base <branch>] [--apply] [--json]
//
// Dry run by default: classifies every worktree and prints a table; nothing changes. --apply removes
// worktrees that are clean and merged into the base (an ancestor, or every commit patch-equivalent per
// `git cherry`) plus their branches, prunes dead worktree records, and first pins to rescue/<name> any
// commit that this run would leave on no ref (a prunable worktree's HEAD). Dirty, locked, unmerged,
// main and current worktrees are kept. Exit 0 on success, 1 if a rescue could not be made (nothing
// removed), 2 on bad args, no base, or not a git repo.
import { spawnSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { basename, relative, resolve } from 'node:path'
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
    else if (a === '--repo' || a === '--base') {
      if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`)
      o[a.slice(2)] = argv[++i]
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

// merged: an ancestor of base. cherry-picked: every commit has a patch-equivalent on base. Else unmerged.
export function judge(repo, base, sha) {
  const short = sha.slice(0, 7)
  if (git(repo, ['merge-base', '--is-ancestor', sha, base]).ok) return { status: 'merged', reason: `HEAD ${short} is on ${base}` }
  const ch = git(repo, ['cherry', base, sha])
  if (!ch.ok) return { status: 'unmerged', reason: `git cherry failed, kept: ${ch.err.slice(0, 80)}` }
  const c = lines(ch.out)
  const plus = c.filter(l => l.startsWith('+')).length
  if (plus) return { status: 'unmerged', reason: `${plus} commit${plus === 1 ? '' : 's'} not on ${base}` }
  return { status: 'cherry-picked', reason: `${c.length}/${c.length} commits patch-equivalent on ${base}` }
}

function classify(repo, base, w, isMain, cur) {
  const r = { path: w.path, branch: w.branch || '(detached)', name: w.branch, head: w.head, status: '', action: 'kept', reason: '', del: null }
  const keep = (status, reason) => Object.assign(r, { status, reason })
  if (isMain) return keep('main', 'main worktree')
  if (cur && real(w.path) === cur) return keep('current', 'the worktree this ran from')
  if (w.locked) return keep('locked', typeof w.locked === 'string' ? `locked: ${w.locked}` : 'locked')
  if (!w.prunable) {
    // --ignored: `worktree remove` deletes ignored files (.env, local config) without a word, so they keep it
    const s = git(w.path, ['status', '--porcelain', '--ignored'])
    if (!s.ok) return keep('unknown', `status failed: ${s.err.slice(0, 80)}`)
    const st = lines(s.out)
    if (st.length) {
      const un = st.filter(l => l.startsWith('??')).length
      const ig = st.filter(l => l.startsWith('!!')).length
      return keep('dirty', `${st.length - un - ig} modified, ${un} untracked` + (ig ? `, ${ig} ignored` : ''))
    }
  }
  if (!/^[0-9a-f]{7,}$/.test(w.head) || /^0+$/.test(w.head)) return keep('unknown', 'no HEAD commit to judge')
  const gone = w.branch && !git(repo, ['show-ref', '--verify', '-q', `refs/heads/${w.branch}`]).ok
  const j = judge(repo, base, w.head)
  const tag = gone ? 'branch gone; ' : !w.branch ? 'detached; ' : ''
  r.status = w.prunable ? 'prunable' : j.status
  r.reason = tag + (w.prunable ? 'directory missing; ' : '') + j.reason
  if (w.prunable) r.action = 'prune'
  if (j.status !== 'unmerged') {
    if (!w.prunable) r.action = 'remove'
    const protectedNames = [base, base.replace(/^[^/]+\//, '')]
    if (w.branch && !gone && !protectedNames.includes(w.branch)) r.del = j.status === 'merged' ? 'd' : 'D'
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

export function plan(repo, base) {
  const list = parseWorktrees(git(repo, ['worktree', 'list', '--porcelain']).out)
  const top = git(repo, ['rev-parse', '--show-toplevel'])
  const cur = top.ok ? real(top.out) : null
  const rows = list.map((w, i) => classify(repo, base, w, i === 0, cur))
  // Rescue candidates: heads of worktrees this run removes or prunes whose commits are on no ref,
  // on no kept worktree's HEAD, and not on base. Unrelated unreachable history is never looked at.
  const going = rows.filter(r => r.action !== 'kept')
  const keptHeads = rows.filter(r => r.action === 'kept' && r.head).map(r => r.head)
  const taken = new Set()
  const rescue = []
  for (const r of going) {
    if (rescue.some(x => x.sha === r.head)) continue
    const ch = git(repo, ['cherry', base, r.head])
    if (ch.ok && !lines(ch.out).some(l => l.startsWith('+'))) continue
    if (git(repo, ['for-each-ref', '--contains', r.head, '--format=%(refname)']).out) continue
    if (keptHeads.some(h => git(repo, ['merge-base', '--is-ancestor', r.head, h]).ok)) continue
    const name = rescueName(repo, r.name || basename(r.path), r.head, taken)
    if (!name) continue
    taken.add(name)
    rescue.push({ name, sha: r.head, subject: git(repo, ['log', '-1', '--format=%s', r.head]).out, created: false })
  }
  return { base, applied: false, cur, worktrees: rows, rescue, warnings: [] }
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
  const keptBranches = new Set(p.worktrees.filter(r => r.action === 'kept' && r.name).map(r => r.name))
  for (const r of p.worktrees) {
    if (!r.del || !/^(removed|pruned)$/.test(r.action)) continue
    if (keptBranches.has(r.name)) { r.reason += '; branch kept (checked out elsewhere)'; continue }
    const tip = git(repo, ['rev-parse', '-q', '--verify', `refs/heads/${r.name}`]).out
    if (!tip) continue
    // re-judge the branch tip: -d/-D only once it is confirmed on base
    const j = judge(repo, p.base, tip)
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
  t.push(`removed ${n(/^(remov|prun)/)} · kept ${n(/^kept$/)} · rescued ${p.rescue.filter(x => x.created).length} · base ${p.base} · ${p.applied ? 'applied' : 'dry-run'}`)
  return t.join('\n')
}

// -> {code, out, err}
export function run(argv) {
  let o
  try { o = parseArgs(argv) } catch (e) { return { code: 2, err: e.message } }
  const repo = resolve(o.repo || '.')
  if (!git(repo, ['rev-parse', '--git-common-dir']).ok || !existsSync(repo)) return { code: 2, err: `not a git repository: ${repo}` }
  const base = resolveBase(repo, o.base)
  if (!base) return { code: 2, err: o.base ? `base not found: ${o.base}` : 'no base branch: no origin/HEAD, main or master (pass --base)' }
  const p = plan(repo, base)
  if (o.apply) {
    const e = apply(repo, p)
    if (e) return { code: 1, err: e }
  }
  const out = o.json
    ? JSON.stringify({
      base, applied: p.applied,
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
