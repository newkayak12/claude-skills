#!/usr/bin/env node
// claude-skills repo rules as command hooks (moved here from the retired mods plugin).
// Usage: repo-rules.mjs <start|bash>; hook JSON on stdin. `prepush` (git hook) takes no JSON. Fails open on every error: no output, exit 0.
//   start: git fetch; a systemMessage when origin/main is ahead of HEAD.
//   bash:  `git push` and the version-bump scripts are denied while a teams task for this repo
//          (main checkout or any linked worktree) holds the push, i.e. its daemon is not done, or
//          is done without a report, and tm_clean has not run; otherwise they run without a confirm
//          (CLAUDE_CODE_SESSION_ATTENDED=1); the repo checked is the one the push targets (every
//          `cd <path>` segment before the push, joined by `&&`, `||`, `;` or `|`, applied in order from cwd,
//          then `git -C <path>` relative to that; `~` and `~/x` expanded with $HOME, else cwd); `git commit` with a staged README.md and no staged
//          KOR.md beside it gets a systemMessage. An unquoted `$NAME` argument to `rm` and an in-place write
//          to a file of this repo (sed -i, redirect, inline code) are denied; see bashDeny and ownRepo.
//   A held push is exempt when every commit it sends changes only _repo/docs/backlog.md (bash: current branch
//   upstream..HEAD; prepush: every stdin ref line is a refs/heads update, lref/rref names may differ). Fails closed:
//   a merge, rename, empty commit, new/deleted branch, no upstream, odd push form or any git error keeps the hold;
//   the bash check judges the local tracking ref's range, so a hand-moved tracking ref (update-ref) or a rewound
//   remote is covered only by the pre-push path, which judges the range git really sends.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const git = (cwd, args, timeout = 10000) =>
  execFileSync('git', args, { cwd, timeout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })

const ARG = String.raw`(?:"[^"]*"|'[^']*'|[^\s;&|]+)`
const GIT_PUSH = String.raw`\bgit((?:\s+(?:-C|-c)\s+${ARG})*)\s+push\b`
const ASK = new RegExp(`${GIT_PUSH}|patch-harness\\.mjs|skills/patch/patch\\.mjs`)
const COMMIT = /\bgit\s+commit\b/

// Ids of teams tasks for this repo that still hold a push. Tasks are the dirs under
// $HARNESS_TASKS_DIR (else $HOME/.harness/tasks). Not vendored: the gate in
// teams/hooks/dispatch-gate.mjs (taskOpenFor) asks only "is a daemon running"; a push hold also
// waits for the report, so the release rule lives here.
//   Released when (a) the ledger's last event among tm_open|tm_retry|daemon_spawned|daemon_done|clean
//   is daemon_done AND <task.cwd>/<docs_dir>/E-<run_id[0:8]>/80-report.md exists, whatever the
//   outcome; or (b) that last event is clean (tm_clean). A report without daemon_done stays held
//   (a crashed daemon), and so does a failed task without its report. No ledger = just opened = held.
// A path that does not exist yet is canonicalized through its nearest existing ancestor.
const samePath = p => {
  let d = resolve(p)
  const rest = []
  for (;;) {
    try { return join(realpathSync(d), ...rest) } catch {
      const up = dirname(d)
      if (up === d) return resolve(p)
      rest.unshift(basename(d))
      d = up
    }
  }
}
const DOCS_DIR = '.teams_output/team' // TEAM_DEFAULTS.docs_dir; task.team.opts.docs_dir overrides (teams/mcp/tickets.mjs docPaths)

function holdsPush(task, id, dir) {
  let ledger = ''
  try { ledger = readFileSync(join(dir, 'ledger.jsonl'), 'utf8') } catch { /* no ledger yet: just opened */ }
  const last = ledger.trim().split('\n').filter(Boolean).map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
    .filter(e => ['tm_open', 'tm_retry', 'daemon_spawned', 'daemon_done', 'clean'].includes(e.event)).pop()
  if (last?.event === 'clean') return false
  if (last?.event !== 'daemon_done') return true
  const docs = task.team?.opts?.docs_dir || DOCS_DIR
  return !existsSync(join(String(task.cwd), docs, `E-${String(task.run_id || id).slice(0, 8)}`, '80-report.md'))
}

// The shared git dir of a checkout: one value for the main checkout and every linked worktree of
// a repo. null when cwd is not a git checkout (a deleted worktree, a path that is gone).
function commonDir(cwd, run = git) {
  try {
    const out = run(cwd, ['rev-parse', '--git-common-dir']).trim()
    return out ? samePath(resolve(cwd, out)) : null
  } catch { return null }
}

// Same repo as the push: equal git common dirs; when the task's cwd no longer resolves to a repo,
// the realpath of its cwd against the push's top level.
function sameRepo(taskCwd, root, rootCommon, run) {
  if (!taskCwd) return false
  const taskCommon = rootCommon ? commonDir(taskCwd, run) : null
  return taskCommon ? taskCommon === rootCommon : samePath(taskCwd) === samePath(root)
}

function openTasks(root, env = process.env, run = git) {
  const tasksRoot = env.HARNESS_TASKS_DIR ? resolve(env.HARNESS_TASKS_DIR) : join(env.HOME || '', '.harness', 'tasks')
  let ids = []
  try { ids = readdirSync(tasksRoot) } catch { return [] }
  const rootCommon = commonDir(root, run)
  const open = []
  for (const id of ids) {
    let task
    try { task = JSON.parse(readFileSync(join(tasksRoot, id, 'task.json'), 'utf8')) } catch { continue }
    // released tasks first: it is a file read, the repo compare below spawns git
    if (!task || !holdsPush(task, id, join(tasksRoot, id)) || !sameRepo(String(task.cwd || ''), root, rootCommon, run)) continue
    open.push(id)
  }
  return open
}

// The directory a command works in: the command is split at `&&`, `||`, `;`, `|`, newline (outside quotes);
// each `cd <path>` segment before the push moves the base from cwd, in order, then each
// `git [-c k=v] -C <path> ... push` moves it again (relative to the previous). Paths in quotes or
// bare; a leading `~` or `~/x` is expanded with env.HOME.
const unquote = s => s.replace(/^(["'])(.*)\1$/, '$2')
const tilde = (s, env) => env.HOME && (s === '~' || s.startsWith('~/')) ? join(env.HOME, s.slice(1)) : s
// split() returns { text, op } per segment, op being the separator after it ('' for the last).
// The `|` of `>|` (clobber redirect) is not a separator.
function split(cmd) {
  const out = []
  let cur = '', q = ''
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]
    if (q) { if (c === q) q = ''; cur += c; continue }
    if (c === '\\' && i + 1 < cmd.length) { cur += c + cmd[++i]; continue }
    if (c === '"' || c === "'") { q = c; cur += c; continue }
    if (c === '|' && cur.endsWith('>')) { cur += c; continue }
    if (c === ';' || c === '&' || c === '|') {
      let op = c
      if (cmd[i + 1] === c && c !== ';') { op += c; i++ }
      out.push({ text: cur, op }); cur = ''
      continue
    }
    if (c === '\n') { out.push({ text: cur, op: '\n' }); cur = ''; continue }
    cur += c
  }
  out.push({ text: cur, op: '' })
  return out
}
const segments = cmd => split(cmd).map(s => s.text)
function targetDir(cmd, cwd, env = process.env) {
  let dir = cwd
  for (const seg of segments(cmd)) {
    const g = seg.match(new RegExp(GIT_PUSH))
    if (g) {
      for (const c of g[1].matchAll(new RegExp(String.raw`-C\s+(${ARG})`, 'g'))) dir = resolve(dir, tilde(unquote(c[1]), env))
      break
    }
    const cd = seg.match(new RegExp(String.raw`^\s*cd\s+(${ARG})\s*$`))
    if (cd) dir = resolve(dir, tilde(unquote(cd[1]), env))
  }
  return dir
}

// Top level of the repo a command targets. When that directory is not a git checkout (or git fails
// there) it falls back to cwd's top level: the old behaviour, so the hold fails closed. A failure
// on cwd itself throws and the caller fails open.
function targetRoot(cmd, cwd, run, env) {
  try { return run(targetDir(cmd, cwd, env), ['rev-parse', '--show-toplevel']).trim() || run(cwd, ['rev-parse', '--show-toplevel']).trim() } catch { /* fall back */ }
  return run(cwd, ['rev-parse', '--show-toplevel']).trim()
}

// Backlog-only exemption of the push hold. Fail closed: any git error, unparsed form or doubt keeps the hold.
const BACKLOG = '_repo/docs/backlog.md'
// true only when base..tip holds >= 1 commit, each a non-merge changing exactly [BACKLOG].
// --no-renames lists both sides of a rename; %P rejects merges (--name-only prints none for them).
function backlogOnly(dir, base, tip, run = git) {
  try {
    run(dir, ['merge-base', '--is-ancestor', base, tip])
    const commits = run(dir, ['log', '--no-renames', '--format=%x01%P', '--name-only', `${base}..${tip}`]).split('\x01').slice(1)
    if (!commits.length) return false
    return commits.every(c => {
      const [parents, ...files] = c.split('\n')
      const f = files.filter(Boolean)
      return parents.trim().split(/\s+/).length === 1 && f.length === 1 && f[0] === BACKLOG
    })
  } catch { return false }
}

const PUSH_OPTS = new Set(['-q', '--quiet', '-v', '--verbose'])
const PULL_OPTS = new Set([...PUSH_OPTS, '--autostash'])
// Bash mode: the one push of cmd sends only upstream..HEAD of the current branch and that range is backlog-only.
// Segments before the push may only be cd, fetch, pull --rebase|--ff-only (own remote + branch at most), so no
// commit or merge is made after the range is judged. The upstream is the local tracking ref; a hand-moved one
// is caught only by pre-push.
function pushExempt(cmd, cwd, env, run) {
  try {
    if (/patch-harness\.mjs|skills\/patch\/patch\.mjs/.test(cmd)) return false
    const segs = segments(cmd)
    const pushes = segs.flatMap((s, i) => new RegExp(GIT_PUSH).test(s) ? [i] : [])
    if (pushes.length !== 1) return false
    const dir = targetDir(cmd, cwd, env)
    const g = (...a) => run(dir, a).trim()
    const gc = key => { try { return g('config', key) } catch (e) { if (e?.status === 1) return ''; throw e } }
    const b = g('symbolic-ref', '-q', '--short', 'HEAD')
    const up = g('rev-parse', '--symbolic-full-name', '@{upstream}')
    const remote = gc(`branch.${b}.remote`), merge = gc(`branch.${b}.merge`)
    if (!b || !up || !remote || !merge) return false
    if (g('rev-parse', '--symbolic-full-name', '@{push}') !== up || gc('push.default') === 'matching') return false
    // repo config that changes what a bare push sends (extra refspecs, mirror, tags) keeps the hold
    const all = key => { try { return g('config', '--get-all', key) } catch (e) { if (e?.status === 1) return ''; throw e } }
    if (all(`remote.${remote}.push`) || /^(true|yes|on|1)$/i.test(gc(`remote.${remote}.mirror`)) || /^(true|yes|on|1)$/i.test(gc('push.followTags'))) return false
    for (const seg of segs.slice(0, pushes[0])) {
      if (!seg.trim() || new RegExp(String.raw`^\s*cd\s+${ARG}\s*$`).test(seg)) continue
      const t = words(seg)
      if (t.some(w => w.op)) return false
      const a = t.map(w => w.text)
      let k = 0
      if (a[k++] !== 'git') return false
      while (a[k] === '-C' && a.length > k + 1) k += 2
      const sub = a[k++]
      if (sub !== 'fetch' && sub !== 'pull') return false
      const rest = a.slice(k)
      if (sub === 'pull' && rest.filter(x => x === '--rebase' || x === '--ff-only').length !== 1) return false
      const pos = rest.filter(x => !(PULL_OPTS.has(x) || x === '--rebase' || x === '--ff-only' && sub === 'pull'))
      if (pos.some(x => x.startsWith('-'))) return false
      if (pos.length && !(pos.length === 2 && pos[0] === remote && pos[1] === merge.replace(/^refs\/heads\//, ''))) return false
    }
    const seg = segs[pushes[0]]
    const m = seg.match(new RegExp(GIT_PUSH))
    if (seg.slice(0, m.index).trim() || /(?:^|\s)-c\s/.test(m[1])) return false
    const args = words(seg.slice(m.index + m[0].length))
    if (args.some(w => w.op)) return false
    const toks = args.map(w => w.text)
    if (toks.some(x => x.startsWith('-') && !PUSH_OPTS.has(x))) return false
    const pos = toks.filter(x => !PUSH_OPTS.has(x))
    if (pos.length > 2) return false
    if (pos.length && pos[0] !== remote) return false
    if (pos.length === 2 && ((pos[1] !== 'HEAD' && pos[1] !== b) || merge !== `refs/heads/${b}`)) return false
    return backlogOnly(dir, up, 'HEAD', run)
  } catch { return false }
}

// Pre-push mode: input is git's stdin, one `<lref> <lsha> <rref> <rsha>` per ref. Exempt only when EVERY line is a
// refs/heads update (not a new branch, delete or tag) whose range rsha..lsha is backlog-only. lref and rref may
// differ in name: the range is checked against that remote ref's own sha, so it is safe.
function prepushExempt(input, dir, run = git) {
  const lines = String(input).split('\n').map(l => l.trim()).filter(Boolean)
  if (!lines.length) return false
  return lines.every(l => {
    const [lref, lsha, rref, rsha] = l.split(/\s+/)
    if (!lref || !lsha || !rref || !rsha || /^0+$/.test(lsha) || /^0+$/.test(rsha)) return false
    // `git push origin HEAD` gives lref 'HEAD'; the range rsha..lsha below is what is judged, so accepting it is safe
    if (!(lref === 'HEAD' || lref.startsWith('refs/heads/')) || !rref.startsWith('refs/heads/')) return false
    return backlogOnly(dir, rsha, lsha, run)
  })
}

// Two denies on a simple command, parsed with segments(); anything not parsed is allowed. Claude Code only.
//   rm:    an unquoted `$NAME` / `${NAME}` without `:?` as an argument of a command whose first word is rm.
//   write: sed/perl in place, tee, a `>` / `>>` target, or inline node/python code (-e/-c or a heredoc)
//          with a write call (node writeFile, python open(...,'w') / Path.write_text, perl open '>' / '>>') whose
//          path is a literal or an identifier bound to a literal in the same code (const/let/var, a bare
//          `name=` reassignment, `name = Path('..')`; every bound literal counts, an unbound identifier passes),
//          naming a repo path: inside the git top level of the target path itself (resolved against the cd-applied dir),
//          not under tmp/, not gitignored. `git` commands, /dev/*, and targets with `$` or backticks pass.
//   A heredoc body is data (cat, tee, git) unless it feeds a shell (scanned as a command) or an interpreter.
const SHELLS = /^(?:ba|z|da|k)?sh$/
const INTERP = /^(?:node(?:js)?|python[\d.]*|perl)$/
const UNQUOTED_VAR = /\$(?:\{([A-Za-z_]\w*)(?![^}]*:\?)[^}]*\}|([A-Za-z_]\w*))/
const IN_PLACE = /^(?:-[nEeprlsazw0-9]*i|--in-place)/
const CODE_FLAG = /^(?:-[a-z]*[ecp]|--eval|--print)$/
// A write call's path argument is a string literal (group `lit`) or an identifier (group `id`, perl `$name` too);
// pathArg(n) takes the number n of the quote group it opens. An identifier is resolved by bindings().
const Q = '`'
const pathArg = n => String.raw`(?:(['"${Q}])(?<lit>[^'"${Q}]+)` + '\\' + n + String.raw`|(?<id>[A-Za-z_$][\w$]*)(?=\s*(?:[,);]|$)))`
const WRITE_CALLS = [
  new RegExp(String.raw`\b(?:writeFile|appendFile|createWriteStream|truncate|unlink|rm|rmdir|mkdir|rename)(?:Sync)?\(\s*${pathArg(1)}`, 'g'),
  new RegExp(String.raw`\bcopyFile(?:Sync)?\([^,()]+,\s*${pathArg(1)}`, 'g'),
  new RegExp(String.raw`\bopen\(\s*${pathArg(1)}\s*,\s*(?:mode\s*=\s*)?['"][rbt]*[wax+]`, 'g'),
  new RegExp(String.raw`\bPath\(\s*${pathArg(1)}\s*\)\s*\.\s*(?:write_text|write_bytes|unlink|touch)\b`, 'g'),
  /(?<![\w.$])(?<id>[A-Za-z_]\w*)\s*\.\s*(?:(?:write_text|write_bytes|unlink|touch)\b|open\(\s*(?:mode\s*=\s*)?['"][rbt]*[wax+])/g,
  new RegExp(String.raw`\bos\.(?:remove|unlink|rename|replace|makedirs|mkdir|rmdir)\(\s*${pathArg(1)}`, 'g'),
  new RegExp(String.raw`\bshutil\.(?:rmtree|move)\(\s*${pathArg(1)}`, 'g'),
  // perl: open(FH, '>' | '>>', path) and the two-argument open(FH, '>path')
  new RegExp(String.raw`\bopen\s*\(?\s*(?:my\s+)?[$\w]+\s*,\s*(['"])\s*\+?>>?[^'"]*\1\s*,\s*${pathArg(2)}`, 'g'),
  new RegExp(String.raw`\bopen\s*\(?\s*(?:my\s+)?[$\w]+\s*,\s*(['"])\s*\+?>>?\s*(?<lit>[^'"$>][^'"$]*)\1`, 'g'),
]
// name = 'lit' / name = Path('lit') / let|const|var name = 'lit' / perl $name = "lit": every literal bound to a name
// in the code (a reassignment adds to it), without the `$`.
const BIND = /(?<![\w$.])(\$?[A-Za-z_]\w*)\s*=(?!=)\s*(?:(?:\w+\.)?Path\(\s*)?(['"`])([^'"`]+)\2/g

// Words of one segment, quotes removed: `text` is the value, `bare` only its unquoted part.
// `>` / `<` outside quotes are { op } tokens.
function words(seg) {
  const out = []
  let text = '', bare = '', q = '', has = false
  const flush = () => { if (has) out.push({ text, bare }); text = bare = ''; has = false }
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i]
    if (q) { if (c === q) q = ''; else text += c; continue }
    if (c === '"' || c === "'") { q = c; has = true; continue }
    if (c === '\\' && i + 1 < seg.length) { text += seg[++i]; has = true; continue }
    if (/\s/.test(c)) { flush(); continue }
    if (c === '>' || c === '<') {
      flush()
      let op = c
      while (seg[i + 1] === c || (c === '>' && seg[i + 1] === '|')) op += seg[++i]
      out.push({ op })
      continue
    }
    text += c; bare += c; has = true
  }
  flush()
  return out
}

// Wrapper words that run the next command, with the options that take a value; `command -v/-V` only looks up.
const WRAPPERS = { sudo: /^-[ughpCDRTU]$/, env: /^-[uCS]$/, exec: /^-a$/, time: /^-[fo]$/, command: null, nohup: null }
// Drops leading `VAR=` words, shell keywords (`do rm`, `then sed -i`), a `(` / `{` group opener and wrapper
// words with their own options, so args[0] is the wrapped command.
const KEYWORDS = /^(?:if|then|else|elif|do|while|until|!)$/
function unwrap(args) {
  for (;;) {
    while (args.length && (/^\w+=/.test(args[0].text) || KEYWORDS.test(args[0].text) || /^[({]+$/.test(args[0].text))) args.shift()
    if (args.length && /^[({]+./.test(args[0].text)) args[0] = { ...args[0], text: args[0].text.replace(/^[({]+/, '') }
    const w = args.length ? basename(args[0].text) : ''
    if (!Object.hasOwn(WRAPPERS, w) || (w === 'command' && args.some(a => /^-[a-z]*[vV]/.test(a.text)))) return
    args.shift()
    while (args.length && args[0].text.startsWith('-')) args.splice(0, WRAPPERS[w]?.test(args[0].text) ? 2 : 1)
  }
}

// A segment's argument words and its `>` / `>>` target words (a heredoc delimiter or `<` target is neither).
function parse(seg) {
  const toks = words(seg), args = [], writes = []
  for (let i = 0; i < toks.length; i++) {
    if (!toks[i].op) { args.push(toks[i]); continue }
    const t = toks[++i]
    if (t && !t.op && toks[i - 1].op.startsWith('>')) writes.push(t)
  }
  return { args, writes }
}

// The command without its heredoc bodies, and each body with the line whose command reads it.
function heredocs(cmd) {
  const lines = cmd.split('\n'), head = [], docs = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    head.push(line)
    for (const m of line.matchAll(/(?<!<)<<(?!<)(-?)\s*(['"]?)([\w.-]+)\2/g)) {
      const body = []
      for (i++; i < lines.length; i++) {
        if ((m[1] ? lines[i].trim() : lines[i]) === m[3]) break
        body.push(lines[i])
      }
      docs.push({ line, body: body.join('\n') })
    }
  }
  return { head: head.join('\n'), docs }
}

// Paths a write call in the inline code may write: its literals, and for an identifier every literal bound
// to it in the same code (the union, so a reassignment to a repo path counts); an unbound identifier is none.
function codePaths(code) {
  const bound = new Map()
  for (const m of code.matchAll(BIND)) {
    const k = m[1].replace(/^\$/, '')
    bound.set(k, [...(bound.get(k) ?? []), m[3]])
  }
  return WRITE_CALLS.flatMap(re => [...code.matchAll(re)].flatMap(m =>
    m.groups.lit ? [m.groups.lit] : bound.get(m.groups.id?.replace(/^\$/, '')) ?? []))
}

// The reason names the fix with the variable's own name, e.g. "${S:?}" for $S.
function rmDeny(name, rest) {
  if (name !== 'rm') return null
  for (const a of rest) {
    const v = UNQUOTED_VAR.exec(a.bare)
    if (v) return `rm with an unquoted $${v[1] ?? v[2]}: empty or split, it deletes the wrong files. Quote and guard it: "\${${v[1] ?? v[2]}:?}".`
  }
  return null
}

// Files an in-place sed/perl edits: its non-option words, minus the script when no -e/-f gives it.
function inPlaceFiles(rest) {
  const files = []
  let script = false
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i].text
    if (/^-[a-zA-Z]*[ef]$/.test(t) || /^--(?:expression|file)$/.test(t)) { script = true; i++ }
    else if (/^--(?:expression|file)=/.test(t)) script = true
    else if (!t.startsWith('-')) files.push(t)
  }
  if (!script) files.shift()
  return files
}

function writeTargets(name, rest, writes) {
  const out = writes.map(w => w.text)
  if (name === 'tee') out.push(...rest.filter(a => !a.text.startsWith('-')).map(a => a.text))
  else if ((name === 'sed' || name === 'perl') && rest.some(a => IN_PLACE.test(a.text))) out.push(...inPlaceFiles(rest))
  else if (INTERP.test(name)) rest.forEach((a, i) => { if (CODE_FLAG.test(a.text) && rest[i + 1]) out.push(...codePaths(rest[i + 1].text)) })
  return out
}

function bashDeny(cmd, cwd, env, run) {
  const tops = new Map()
  const top = dir => {
    if (!tops.has(dir)) {
      let d = dir
      while (!existsSync(d) && dirname(d) !== d) d = dirname(d)
      try { tops.set(dir, run(d, ['rev-parse', '--show-toplevel']).trim() || null) } catch { tops.set(dir, null) }
    }
    return tops.get(dir)
  }
  // "This repo" is the one this script lives in: a target counts only when its git common dir equals the
  // script's own (linked worktrees share it). A lookup that fails on either side counts as not this repo.
  let ownCommon
  const commons = new Map()
  const ownRepo = t => {
    if (ownCommon === undefined) ownCommon = commonDir(dirname(fileURLToPath(import.meta.url)), run)
    if (!commons.has(t)) commons.set(t, commonDir(t, run))
    return ownCommon !== null && commons.get(t) !== null && commons.get(t) === ownCommon
  }
  const repoPath = (p, dir) => {
    if (/[$`]/.test(p) || p.startsWith('/dev/')) return false
    const abs = resolve(dir, tilde(p, env))
    const t = top(dirname(abs))
    if (!t) return false
    const rel = relative(t, join(samePath(dirname(abs)), basename(abs)))
    if (!rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel) || rel === 'tmp' || rel.startsWith('tmp/')) return false
    if (!ownRepo(t)) return false
    try { run(t, ['check-ignore', '-q', '--', rel]); return false } catch (e) { return e?.status === 1 }
  }
  const writeDeny = (p, name) => `Bash ${name} writes ${p}, a repo file, in place. Use Read/Edit/Write for repo files; Bash is for git, checks and tests.`
  // cd state { dir, prev, stack }: bare cd goes to $HOME, `cd -` to prev, pushd pushes the old dir
  // and cds, popd pops, options (-P, -L) are dropped. A cd next to `||`, `|` or `&` may not run and
  // is discarded. `(cd x)` restores the outer state at its closing `)`.
  const CD_SKIP = new Set(['||', '|', '&'])
  const scan = (text, st) => {
    const { head, docs } = heredocs(text)
    const subs = []
    let prevOp = ''
    for (const { text: seg, op } of split(head.replace(/\d*[<>]&(?:\d+|-)/g, ' ').replace(/&>>?/g, '>'))) {
      const before = prevOp
      prevOp = op
      for (let n = seg.match(/^\s*\(*/)[0].replace(/\s/g, '').length; n > 0; n--) subs.push({ dir: st.dir, prev: st.prev, stack: [...st.stack] })
      const closes = subs.length ? (seg.match(/\)+\s*$/)?.[0].replace(/\s/g, '').length ?? 0) : 0
      const restore = () => { for (let n = Math.min(closes, subs.length); n > 0; n--) Object.assign(st, subs.pop()) }
      const { args, writes } = parse(seg)
      unwrap(args)
      const name = args.length ? basename(args[0].text) : ''
      let rest = args.slice(1)
      if (name === 'git') { restore(); continue }
      if (name === 'cd' || name === 'pushd' || name === 'popd') {
        rest = rest.map((a, i) => i === rest.length - 1 && closes ? { ...a, text: a.text.replace(/\)+$/, '') } : a).filter(a => a.text !== '')
        if (!CD_SKIP.has(before) && !CD_SKIP.has(op)) {
          const opts = rest.filter(a => /^-[A-Za-z@]+$/.test(a.text)).length
          const operands = rest.slice(opts)
          if (name === 'popd') {
            if (!operands.length && st.stack.length) { st.prev = st.dir; st.dir = st.stack.pop() }
          } else if (operands.length <= 1 && (operands.length || name === 'cd')) {
            const to = !operands.length ? env.HOME : operands[0].text === '-' ? st.prev : resolve(st.dir, tilde(operands[0].text, env))
            if (to) {
              if (name === 'pushd') st.stack.push(st.dir)
              st.prev = st.dir
              st.dir = resolve(st.dir, to) // logical, as bash's cd; targets are canonicalized at comparison via samePath
            }
          }
        }
        restore()
        continue
      }
      const dir = st.dir
      const hit = rmDeny(name, rest) ?? writeTargets(name, rest, writes).filter(p => repoPath(p, dir)).map(p => writeDeny(p, name || 'redirect'))[0]
      if (hit) return hit
      restore()
    }
    for (const d of docs) {
      const seg = segments(d.line).find(s => s.includes('<<')) ?? ''
      const name = basename(parse(seg).args[0]?.text ?? '')
      if (SHELLS.test(name)) {
        const hit = scan(d.body, { ...st, stack: [...st.stack] })
        if (hit) return hit
      } else if (INTERP.test(name)) {
        const p = codePaths(d.body).find(p => repoPath(p, st.dir))
        if (p) return writeDeny(p, name)
      }
    }
    return null
  }
  const start = samePath(cwd)
  return scan(cmd, { dir: start, prev: start, stack: [] })
}

export function decide(mode, input, env, run = git) {
  const cwd = input.cwd || process.cwd()
  if (mode === 'start') {
    run(cwd, ['fetch', '-q', 'origin'], 10000)
    const n = Number(run(cwd, ['rev-list', '--count', 'origin/main', '^HEAD']).trim())
    return n > 0 ? { systemMessage: `↓ origin/main is ${n} commit(s) ahead — pull before editing` } : {}
  }
  if (mode === 'bash') {
    const cmd = input.tool_input?.command
    if (input.tool_name !== 'Bash' || typeof cmd !== 'string') return {}
    if (ASK.test(cmd)) {
      const held = openTasks(targetRoot(cmd, cwd, run, env), env, run)
      if (held.length && !pushExempt(cmd, cwd, env, run)) {
        return {
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: `Teams task still holds this repo: ${held.join(', ')}. It is released by daemon_done plus its 80-report.md, or by tm_clean.`,
          },
        }
      }
    }
    let reason = null
    try { reason = bashDeny(cmd, cwd, env, run) } catch { /* fail open */ }
    if (reason) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }
    if (COMMIT.test(cmd)) {
      const files = new Set(run(cwd, ['diff', '--cached', '--name-only']).split('\n').filter(Boolean))
      const lonely = [...files].filter(f => f.endsWith('/README.md') && !files.has(f.replace(/README\.md$/, 'KOR.md')))
      if (lonely.length) return { systemMessage: `⚠ README without KOR: ${lonely.join(', ')}` }
    }
  }
  return {}
}

const isEntry = process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))

// prepush: run by git's pre-push hook (_repo/hooks/pre-push), so the hold applies to every
// client, not only Claude Code. Exit 1 refuses the push; read errors fail open. A held push is exempt only when
// stdin (git's ref lines) shows every ref a backlog-only update; a stdin read error or doubt keeps the refusal.
if (isEntry && process.argv[2] === 'prepush') {
  let held = []
  try {
    held = openTasks(git(process.cwd(), ['rev-parse', '--show-toplevel']).trim())
  } catch {
    // fail open
  }
  if (held.length) {
    let exempt = false
    try {
      let raw = ''
      if (!process.stdin.isTTY) for await (const c of process.stdin) raw += c
      exempt = prepushExempt(raw, process.cwd())
    } catch { /* keep the hold */ }
    if (exempt) process.exit(0)
    process.stderr.write(`push refused — teams task still holds this repo: ${held.join(', ')}. It is released by daemon_done plus its 80-report.md, or by tm_clean.\n`)
    process.exit(1)
  }
  process.exit(0)
}

if (isEntry) {
  try {
    let raw = ''
    for await (const c of process.stdin) raw += c
    const out = decide(process.argv[2], raw.trim() ? JSON.parse(raw) : {}, process.env)
    if (Object.keys(out).length) process.stdout.write(JSON.stringify(out))
  } catch {
    // fail open
  }
}
