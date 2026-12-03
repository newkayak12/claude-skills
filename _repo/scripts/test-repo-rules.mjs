#!/usr/bin/env node
// Feeds JSON stdin cases to .claude/hooks/repo-rules.mjs and checks its output.
import { spawnSync, execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// The write refusal applies only to the hook's own repo (its git common dir, found from the script's
// location). A write-deny fixture is therefore its own hook repo: it carries a copy of the hook and runs
// it. `hook` is the script the next run executes; the real one unless a section switches it to a copy.
const realHook = join(dirname(fileURLToPath(import.meta.url)), '../../.claude/hooks/repo-rules.mjs')
let hook = realHook
const copyHook = repo => {
  const dir = join(repo, '.claude/hooks')
  mkdirSync(dir, { recursive: true })
  copyFileSync(realHook, join(dir, 'repo-rules.mjs'))
  return join(dir, 'repo-rules.mjs')
}
const sh = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'ignore' })
const gitOut = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
const commonOf = cwd => realpathSync(resolve(cwd, gitOut(cwd, 'rev-parse', '--git-common-dir')))

// a repo with an origin one commit ahead of the clone, to exercise start and commit
const root = realpathSync(mkdtempSync(join(tmpdir(), 'repo-rules-')))
const origin = join(root, 'origin')
const clone = join(root, 'clone')
mkdirSync(origin)
sh(origin, 'init', '-q', '-b', 'main')
sh(origin, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one')
sh(root, 'clone', '-q', origin, clone)
sh(origin, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'two')

// scratch tasks root, set before any spawn so every hook run inherits it (the real ~/.harness/tasks is never read)
const tasks = join(root, 'tasks')
mkdirSync(tasks)
process.env.HARNESS_TASKS_DIR = tasks

const run = (mode, input, env = {}) => {
  const r = spawnSync('node', [hook, mode], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ATTENDED: '', ...env },
  })
  return { code: r.status, out: r.stdout.trim() ? JSON.parse(r.stdout) : {} }
}
const bash = (command, cwd, env) => run('bash', { tool_name: 'Bash', tool_input: { command }, cwd }, env)
const ATT = { CLAUDE_CODE_SESSION_ATTENDED: '1' }
const decision = r => r.out.hookSpecificOutput?.permissionDecision

let failed = 0
const check = (name, ok) => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
}

check('start: origin ahead -> systemMessage', /1 commit\(s\) ahead/.test(run('start', { cwd: clone }).out.systemMessage ?? ''))
sh(clone, 'pull', '-q')
check('start: up to date -> silent', Object.keys(run('start', { cwd: clone }).out).length === 0)
check('start: not a repo -> fail open', run('start', { cwd: root }).code === 0)

// no confirm on push or bump (user, 2026-10-26: "github 관련해서 그냥 하라고 묻지말고"); only an open task holds them
check('git push attended -> pass', decision(bash('git push origin main', clone, ATT)) === undefined)
check('git push unattended -> pass', decision(bash('git push origin main', clone)) === undefined)
check('patch-harness attended -> pass', decision(bash('node _repo/scripts/patch-harness.mjs x', clone, ATT)) === undefined)
check('teams patch attended -> pass', decision(bash("node teams/skills/patch/patch.mjs '{}'", clone, ATT)) === undefined)
check('git status attended -> pass', decision(bash('git status', clone, ATT)) === undefined)
check('non-Bash tool -> pass', Object.keys(run('bash', { tool_name: 'Write', tool_input: { command: 'git push' } }, ATT).out).length === 0)

mkdirSync(join(clone, 'p'))
writeFileSync(join(clone, 'p/README.md'), 'x')
sh(clone, 'add', 'p/README.md')
check('commit: README without KOR -> systemMessage', /README without KOR: p\/README.md/.test(bash('git commit -m x', clone).out.systemMessage ?? ''))
writeFileSync(join(clone, 'p/KOR.md'), 'x')
sh(clone, 'add', 'p/KOR.md')
check('commit: README with KOR -> silent', Object.keys(bash('git commit -m x', clone).out).length === 0)
check('non-commit with lonely README -> silent', Object.keys(bash('ls', clone).out).length === 0)

// teams tasks: push/bump refused while a task for this checkout is open. A task is released by
// daemon_done plus its 80-report.md (whatever the outcome), or by a last `clean` event.
// An event is a name or a full ledger object ({ event: 'daemon_done', state: 'blocked' }).
const task = (id, cwd, events) => {
  mkdirSync(join(tasks, id), { recursive: true })
  writeFileSync(join(tasks, id, 'task.json'), JSON.stringify({ cwd, run_id: id }))
  if (events) writeFileSync(join(tasks, id, 'ledger.jsonl'), events.map(e => JSON.stringify(typeof e === 'string' ? { event: e } : e)).join('\n') + '\n')
}
// the report the daemon renders: <cwd>/.teams_output/team/E-<run_id[0:8]>/80-report.md
const report = (id, cwd) => {
  const dir = join(cwd, '.teams_output', 'team', `E-${id.slice(0, 8)}`)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '80-report.md'), '# report\n')
}
const drop = id => rmSync(join(tasks, id), { recursive: true, force: true })
const denied = (r, id) => decision(r) === 'deny' && r.out.hookSpecificOutput.permissionDecisionReason.includes(id)
const prepush = () => spawnSync('node', [hook, 'prepush'], { cwd: clone, encoding: 'utf8' })
// cwd written unresolved (macOS /var vs /private/var) to prove realpath matching
const unresolved = clone.replace(/^\/private/, '')
task('t-open', unresolved, ['tm_open'])
check('open task: push unattended -> deny', denied(bash('git push origin main', clone), 't-open'))
check('open task: push attended -> deny', denied(bash('git push origin main', clone, ATT), 't-open'))
check('open task: teams patch -> deny', denied(bash("node teams/skills/patch/patch.mjs '{}'", clone), 't-open'))
check('open task: git status -> pass', decision(bash('git status', clone)) === undefined)
const held = prepush()
check('prepush: open task -> exit 1 naming the id', held.status === 1 && /t-open/.test(held.stderr))
writeFileSync(join(tasks, 't-open/ledger.jsonl'), '{"event":"tm_open"}\n{"event":"daemon_spawned"}\n{"event":"daemon_done"}\n')
check('daemon_done without a report -> deny', denied(bash('git push origin main', clone), 't-open') && prepush().status === 1)
report('t-open', unresolved)
check('daemon_done last -> push pass, attended or not', decision(bash('git push origin main', clone)) === undefined && decision(bash('git push origin main', clone, ATT)) === undefined)
check('prepush: daemon_done -> exit 0', prepush().status === 0)
writeFileSync(join(tasks, 't-open/ledger.jsonl'), '{"event":"tm_open"}\n{"event":"daemon_done"}\n{"event":"tm_retry"}\n')
check('retry after daemon_done -> deny', denied(bash('git push origin main', clone), 't-open'))
writeFileSync(join(tasks, 't-open/ledger.jsonl'), '{"event":"daemon_done"}\n')
task('t-other', join(root, 'elsewhere'), ['tm_open'])
check('open task with another cwd -> pass', decision(bash('git push origin main', clone)) === undefined)
task('t-nolog', clone)
check('task with no ledger -> deny', denied(bash('git push origin main', clone), 't-nolog'))
writeFileSync(join(tasks, 't-nolog/task.json'), '{not json')
check('corrupt task.json -> fail open', decision(bash('git push origin main', clone)) === undefined)

// release rule: daemon_done + report, whatever the outcome; or a last `clean` event
for (const [id, done] of [['t-blocked', { event: 'daemon_done', state: 'blocked' }], ['t-partial', { event: 'daemon_done', state: 'complete', partial: true }]]) {
  task(id, clone, ['tm_open', 'daemon_spawned', done])
  check(`${id}: failed task without a report -> deny`, denied(bash('git push origin main', clone), id) && prepush().status === 1)
  report(id, clone)
  check(`${id}: same task with 80-report.md -> pass`, decision(bash('git push origin main', clone)) === undefined && prepush().status === 0)
  drop(id)
}
task('t-crash', clone, ['tm_open', 'daemon_spawned'])
report('t-crash', clone)
check('report without daemon_done -> deny', denied(bash('git push origin main', clone), 't-crash') && prepush().status === 1)
drop('t-crash')
task('t-clean', clone, ['tm_open', 'daemon_spawned', 'clean'])
check('last event clean, no report -> pass', decision(bash('git push origin main', clone)) === undefined && prepush().status === 0)
writeFileSync(join(tasks, 't-clean/ledger.jsonl'), '{"event":"clean"}\n{"event":"tm_retry"}\n')
check('retry after clean -> deny', denied(bash('git push origin main', clone), 't-clean'))
drop('t-clean')
task('t-docs', clone, ['tm_open', 'daemon_done'])
writeFileSync(join(tasks, 't-docs/task.json'), JSON.stringify({ cwd: clone, run_id: 't-docs', team: { opts: { docs_dir: 'out/docs' } } }))
report('t-docs', clone)
check('docs_dir from task.team.opts: report under the default path does not release', denied(bash('git push origin main', clone), 't-docs'))
mkdirSync(join(clone, 'out/docs/E-t-docs'), { recursive: true })
writeFileSync(join(clone, 'out/docs/E-t-docs/80-report.md'), '# report\n')
check('docs_dir from task.team.opts: report there releases', decision(bash('git push origin main', clone)) === undefined)
drop('t-docs')

// linked worktrees: tasks and pushes are compared by the shared git dir, not the checkout path
const wtRoot = mkdtempSync(join(tmpdir(), 'repo-rules-wt-'))
const main = join(wtRoot, 'main')
const linked = join(wtRoot, 'linked')
const unrelated = join(wtRoot, 'unrelated')
for (const d of [main, unrelated]) {
  mkdirSync(d)
  sh(d, 'init', '-q', '-b', 'main')
  sh(d, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one')
}
sh(main, 'worktree', 'add', '-q', linked, '-b', 'side')
const prepushAt = cwd => spawnSync('node', [hook, 'prepush'], { cwd, encoding: 'utf8' })
const heldBy = r => r.status === 1 && /t-wt/.test(r.stderr)
task('t-wt', main, ['tm_open', 'daemon_spawned'])
check('worktree: task in main holds a prepush from the worktree', heldBy(prepushAt(linked)))
check('worktree: task in main holds a bash push from the worktree', denied(bash('git push origin main', linked), 't-wt'))
check('worktree: task in main holds a push from main', heldBy(prepushAt(main)))
task('t-wt', linked, ['tm_open', 'daemon_spawned'])
check('worktree: task in the worktree holds a push from main', heldBy(prepushAt(main)) && denied(bash('git push origin main', main), 't-wt'))
check('worktree: unrelated repo is not held', prepushAt(unrelated).status === 0 && decision(bash('git push origin main', unrelated)) === undefined)
check('worktree: a task in another repo does not hold the clone', prepushAt(clone).status === 0)
// the repo compared is the one the push targets: cwd, `git -C`, or a leading `cd`
// task t-wt is in the linked worktree of `main`; `unrelated` has no task
const free = r => decision(r) === undefined
check('target: cwd in another repo -> no deny', free(bash('git push origin main', unrelated)))
check('target: git -C other-repo from the held repo -> no deny', free(bash(`git -C ${unrelated} push origin main`, main)))
check('target: git -C other-repo (quoted) from a worktree -> no deny', free(bash(`git -C "${unrelated}" push`, linked)))
check('target: cd other-repo && push from the held repo -> no deny', free(bash(`cd ${unrelated} && git push`, main)))
check('target: cd other-repo; push from the held repo -> no deny', free(bash(`cd ${unrelated}; git push`, main)))
check('target: git -C ../other (relative) from the held repo -> no deny', free(bash('git -C ../unrelated push', main)))
check('target: push in the main checkout -> deny', denied(bash('git push', main), 't-wt'))
check('target: push in a linked worktree -> deny', denied(bash('git push', linked), 't-wt'))
check('target: git -C main from an unrelated cwd -> deny', denied(bash(`git -C ${main} push`, unrelated), 't-wt'))
check('target: git -C worktree from an unrelated cwd -> deny', denied(bash(`git -C ${linked} push`, unrelated), 't-wt'))
check('target: git -C ../main (relative) from an unrelated cwd -> deny', denied(bash('git -C ../main push', unrelated), 't-wt'))
check('target: cd worktree && push from an unrelated cwd -> deny', denied(bash(`cd ${linked} && git push`, unrelated), 't-wt'))
check('target: git -C not a checkout -> falls back to cwd, held', denied(bash(`git -C ${join(wtRoot, 'nope')} push`, main), 't-wt'))
check('target: git -C other-repo attended -> pass', decision(bash(`git -C ${unrelated} push`, main, ATT)) === undefined)
// compound targets: cd segments applied in order, `git -C` relative to them, `~` from env HOME
const home = { HOME: wtRoot }
check('target: cd main && git -C ../unrelated push -> no deny', free(bash(`cd ${main} && git -C ../unrelated push`, unrelated)))
check('target: cd unrelated && git -C ../main push from an unrelated cwd -> deny', denied(bash(`cd ${unrelated} && git -C ../main push`, unrelated), 't-wt'))
check('target: cd ~/main && push (HOME) from an unrelated cwd -> deny', denied(bash('cd ~/main && git push', unrelated, home), 't-wt'))
check('target: cd "~/unrelated" && push (HOME) from the held repo -> no deny', free(bash('cd "~/unrelated" && git push', main, home)))
check("target: git -C '~/main' push (HOME) from an unrelated cwd -> deny", denied(bash("git -C '~/main' push", unrelated, home), 't-wt'))
check('target: git -C ~/unrelated push (HOME) from the held repo -> no deny', free(bash('git -C ~/unrelated push', main, home)))
check('target: cd ~ && git -C main push (HOME) -> deny', denied(bash('cd ~ && git -C main push', unrelated, home), 't-wt'))
check('target: git status && cd main && push (non-leading cd) -> deny', denied(bash(`git status && cd ${main} && git push`, unrelated), 't-wt'))
check('target: git status && cd unrelated && push (non-leading cd) -> no deny', free(bash(`git status && cd ${unrelated} && git push`, main)))
check('target: cd ../unrelated && cd ../main && push (chained cd) -> deny', denied(bash('cd ../unrelated && cd ../main && git push', unrelated), 't-wt'))
check('target: cd ../main && cd ../unrelated && push (chained cd) -> no deny', free(bash('cd ../main && cd ../unrelated && git push', main)))
check('target: ls; cd unrelated; git push (semicolons) -> no deny', free(bash(`ls; cd ${unrelated}; git push`, main)))
check('target: ls; cd main; git push (semicolons) from an unrelated cwd -> deny', denied(bash(`ls; cd ${main}; git push`, unrelated), 't-wt'))
check('target: cd to a path that is not a checkout -> falls back to cwd, held', denied(bash(`cd ${join(wtRoot, 'nope')} && git push`, main), 't-wt'))
check('target: cd ~/nope (HOME) not a checkout -> falls back to cwd, held', denied(bash('cd ~/nope && git push', main, home), 't-wt'))
rmSync(linked, { recursive: true, force: true })
const gone = prepushAt(main)
check('worktree: deleted task worktree does not crash, and does not hold', gone.status === 0 && gone.stderr === '')
task('t-wt', main, ['tm_open', 'daemon_spawned'])
check('worktree: with the worktree deleted, a task in main still holds a push from main', heldBy(prepushAt(main)))
drop('t-wt')

// package worktrees: a slugged task (teams/<slug>/P1-x) and a legacy one (harness/<id8>/P1) hold and release
// a push from their linked worktree the same way; the hook keys on the task cwd and the E-<id8> report path
const pkgMain = join(wtRoot, 'pkg-main')
mkdirSync(pkgMain)
sh(pkgMain, 'init', '-q', '-b', 'main')
sh(pkgMain, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one')
for (const [label, id, branch] of [
  ['slugged', 'aaaa1111-0000-0000-0000-000000000001', 'teams/fix-names/P1-x'],
  ['legacy', 'bbbb2222-0000-0000-0000-000000000002', 'harness/bbbb2222/P1'],
]) {
  const pkg = join(wtRoot, `pkg-${label}`)
  sh(pkgMain, 'worktree', 'add', '-q', pkg, '-b', branch)
  task(id, pkgMain, ['tm_open', 'daemon_spawned'])
  const heldHere = () => denied(bash('git push origin HEAD', pkg), id) && prepushAt(pkg).status === 1
  const freeHere = () => decision(bash('git push origin HEAD', pkg)) === undefined && prepushAt(pkg).status === 0
  check(`${label} package worktree: open task -> push and prepush deny`, heldHere())
  writeFileSync(join(tasks, id, 'ledger.jsonl'), '{"event":"tm_open"}\n{"event":"daemon_done"}\n')
  check(`${label} package worktree: daemon_done without a report -> deny`, heldHere())
  report(id, pkgMain)
  check(`${label} package worktree: daemon_done + 80-report.md -> allow`, freeHere())
  rmSync(join(pkgMain, '.teams_output'), { recursive: true, force: true })
  writeFileSync(join(tasks, id, 'ledger.jsonl'), '{"event":"tm_open"}\n{"event":"clean"}\n')
  check(`${label} package worktree: clean event -> allow`, freeHere())
  drop(id)
}

// backlog-only exemption: a held push whose every commit changes only _repo/docs/backlog.md passes; anything else keeps the hold.
// Repo config only: the developer's global git config must not decide these results.
const prevGlobal = process.env.GIT_CONFIG_GLOBAL
process.env.GIT_CONFIG_GLOBAL = '/dev/null'
const bkOrigin = join(wtRoot, 'bk-origin')
const bkOther = join(wtRoot, 'bk-other')
const bk = join(wtRoot, 'bk')
for (const d of [bkOrigin, bkOther]) { mkdirSync(d); sh(d, 'init', '-q', '--bare', '-b', 'main') }
sh(wtRoot, 'clone', '-q', bkOrigin, bk)
const ci = (...a) => sh(bk, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a)
const BL = '_repo/docs/backlog.md'
mkdirSync(join(bk, '_repo/docs'), { recursive: true })
writeFileSync(join(bk, BL), 'b0\n')
writeFileSync(join(bk, 'other.md'), 'o0\n')
sh(bk, 'add', BL, 'other.md')
ci('commit', '-q', '-m', 'base')
sh(bk, 'push', '-q', '-u', 'origin', 'main')
sh(bk, 'push', '-q', 'origin', 'main:other')
sh(bk, 'remote', 'add', 'other', bkOther)
sh(bk, 'push', '-q', 'other', 'main')
sh(bk, 'fetch', '-q', '--all')
let n = 0
const bl = () => { writeFileSync(join(bk, BL), `b${++n}\n`); sh(bk, 'add', BL); ci('commit', '-q', '-m', 'backlog') }
const oth = () => { writeFileSync(join(bk, 'other.md'), `o${++n}\n`); sh(bk, 'add', 'other.md'); ci('commit', '-q', '-m', 'other') }
const reset = () => { sh(bk, 'checkout', '-q', '-f', 'main'); sh(bk, 'reset', '-q', '--hard', 'origin/main'); try { sh(bk, 'branch', '-q', '-D', 'nou') } catch { /* none */ } }
const cfg = (k, v) => v === undefined ? sh(bk, 'config', '--unset', k) : sh(bk, 'config', k, v)
const heads = () => ({ l: gitOut(bk, 'rev-parse', 'HEAD'), r: gitOut(bk, 'rev-parse', 'origin/main') })
const ref = (lref = 'refs/heads/main', rref = 'refs/heads/main') => { const { l, r } = heads(); return `${lref} ${l} ${rref} ${r}` }
const prepushIn = input => spawnSync('node', [hook, 'prepush'], { cwd: bk, input, encoding: 'utf8' })
const ZEROS = '0'.repeat(40)
task('t-bk', bk, ['tm_open'])
const denyBk = cmd => denied(bash(cmd, bk), 't-bk')

bl()
check('backlog-only + open task: git push -> pass', free(bash('git push', bk)))
check('backlog-only + open task: git push origin main -> pass', free(bash('git push origin main', bk)))
check('backlog-only + open task: git push origin HEAD -> pass', free(bash('git push origin HEAD', bk)))
check('backlog-only + open task: pull --rebase && push -> pass', free(bash('git pull --rebase && git push', bk)))
check('backlog-only + open task: pull --rebase origin main && push -> pass', free(bash('git pull --rebase origin main && git push', bk)))
check('backlog-only + open task: git -C clone push from other cwd -> pass', free(bash(`git -C ${bk} push`, unrelated)))
check('backlog-only + open task: cd clone && git push from other cwd -> pass', free(bash(`cd ${bk} && git push`, unrelated)))
check('backlog-only + open task: prepush exit 0', prepushIn(ref()).status === 0)
check('predecessor commit && push -> deny', denyBk('git add other.md && git commit -m x && git push'))
check('bump script in command -> deny', denyBk('node _repo/scripts/patch-harness.mjs x && git push'))
check('two push segments -> deny', denyBk('git push && git push'))
check('pull --rebase origin other && push -> deny', denyBk('git pull --rebase origin other && git push'))
check('pull --ff-only origin other && push -> deny', denyBk('git pull --ff-only origin other && git push'))
check('fetch origin other:main && push -> deny', denyBk('git fetch origin other:main && git push'))
check('pull --rebase=false && push -> deny', denyBk('git pull --rebase=false && git push'))
check('-c push.default=matching push -> deny', denyBk('git -c push.default=matching push'))
check('-c remote.origin.push refspec push -> deny', denyBk('git -c remote.origin.push=refs/heads/*:refs/heads/* push'))
for (const [name, form] of [['HEAD:other', 'origin HEAD:other'], ['+main', 'origin +main'], ['-f', '-f'], ['--force-with-lease', '--force-with-lease'],
  ['--tags', '--tags'], ['--all', '--all'], ['--mirror', '--mirror'], ['--delete', '--delete origin main'], ['two branches', 'origin main other'], ['-u', '-u']]) {
  check(`push form ${name} -> deny`, denyBk(`git push ${form}`))
}
check('prepush empty stdin -> exit 1', prepushIn('').status === 1)
check('prepush new branch -> exit 1', prepushIn(`refs/heads/x ${heads().l} refs/heads/x ${ZEROS}`).status === 1)
check('prepush delete -> exit 1', prepushIn(`(delete) ${ZEROS} refs/heads/main ${heads().r}`).status === 1)
check('prepush tag ref -> exit 1', prepushIn(ref('refs/tags/v1', 'refs/tags/v1')).status === 1)
sh(bk, 'checkout', '-q', '-b', 'mix', 'origin/main')
oth()
const mixSha = gitOut(bk, 'rev-parse', 'HEAD')
sh(bk, 'checkout', '-q', 'main')
check('prepush two lines, one mixed -> exit 1', prepushIn(`${ref()}\nrefs/heads/mix ${mixSha} refs/heads/main ${heads().r}`).status === 1)
sh(bk, 'branch', '-q', '-D', 'mix')
// push.default / pushRemote / remote config that redirects the push
cfg('push.default', 'matching')
check('config push.default=matching -> deny', denyBk('git push'))
cfg('push.default')
cfg('remote.origin.push', 'refs/heads/*:refs/heads/*')
check('config remote.origin.push refspec -> deny', denyBk('git push'))
cfg('remote.origin.push')
cfg('remote.origin.mirror', 'true')
check('config remote.origin.mirror -> deny', denyBk('git push'))
cfg('remote.origin.mirror')
cfg('push.followTags', 'true')
check('config push.followTags -> deny', denyBk('git push'))
cfg('push.followTags')
check('config unset again: git push -> pass', free(bash('git push', bk)))
// `git push origin HEAD` hands pre-push lref 'HEAD'; the range check keeps it safe
check('prepush HEAD lref backlog-only -> exit 0', prepushIn(ref('HEAD')).status === 0)
cfg('branch.main.pushRemote', 'other')
check('pushRemote: @{push} != @{upstream} -> deny', denyBk('git push'))
cfg('branch.main.pushRemote')
check('remote mismatch -> deny', denyBk('git push other main'))
cfg('push.default', 'upstream')
cfg('branch.main.merge', 'refs/heads/other')
check('branch.merge != refs/heads/b with second positional -> deny', denyBk('git push origin HEAD'))
cfg('branch.main.merge', 'refs/heads/main')
cfg('push.default')
// the same hold with other commits in the range
reset(); bl(); oth()
check('backlog + other file, two commits -> deny', denyBk('git push'))
check('backlog + other file, two commits: prepush exit 1', prepushIn(ref()).status === 1)
reset(); writeFileSync(join(bk, BL), 'bm\n'); writeFileSync(join(bk, 'other.md'), 'om\n'); sh(bk, 'add', BL, 'other.md'); ci('commit', '-q', '-m', 'both')
check('backlog + other file, one commit -> deny', denyBk('git push'))
check('backlog + other file, one commit: prepush exit 1', prepushIn(ref()).status === 1)
reset(); ci('commit', '-q', '--allow-empty', '-m', 'empty'); bl()
check('empty commit ahead -> deny', denyBk('git push'))
reset(); sh(bk, 'checkout', '-q', '-b', 'side', 'origin/main'); bl(); sh(bk, 'checkout', '-q', 'main'); bl(); ci('merge', '-q', '--no-ff', '-s', 'ours', 'side', '-m', 'merge')
check('merge commit ahead -> deny', denyBk('git push'))
check('merge commit ahead: prepush exit 1', prepushIn(ref()).status === 1)
sh(bk, 'branch', '-q', '-D', 'side')
reset(); sh(bk, 'mv', '-f', 'other.md', BL); ci('commit', '-q', '-m', 'rename into backlog')
check('rename into backlog -> deny', denyBk('git push'))
reset(); bl(); sh(bk, 'checkout', '-q', '--detach')
check('detached HEAD -> deny', denyBk('git push'))
reset(); sh(bk, 'checkout', '-q', '-b', 'nou'); bl()
check('no upstream: git push -> deny', denyBk('git push'))
check('no upstream: git push origin branch -> deny', denyBk('git push origin nou'))
reset(); bl()
const throwing = (cwd, args, t) => {
  if (['merge-base', 'log', 'symbolic-ref', 'config'].includes(args[0]) || (args[0] === 'rev-parse' && args.some(a => a.includes('@{')))) throw new Error('no git')
  return execFileSync('git', args, { cwd, timeout: t, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
}
const { decide } = await import(pathToFileURL(realHook).href)
const dctx = { tool_name: 'Bash', tool_input: { command: 'git push' }, cwd: bk }
check('fail closed: throwing run on exemption -> deny', denied({ out: decide('bash', dctx, process.env, throwing) }, 't-bk') && decide('bash', dctx, process.env).hookSpecificOutput === undefined)
drop('t-bk')
check('no task: backlog-only push -> pass', free(bash('git push', bk)))
oth()
check('no task: mixed push -> pass', free(bash('git push', bk)))
if (prevGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = prevGlobal

// unquoted variable as an rm argument: refused; every other shape passes (the hook only classifies `rm` as a simple command's first word)
const rmReason = r => r.out.hookSpecificOutput?.permissionDecisionReason ?? ''
const rmDenied = r => decision(r) === 'deny' && rmReason(r).includes('"${S:?}"')
check('rm: rm -f $S/*.p2 -> deny, reason names "${S:?}"', rmDenied(bash('rm -f $S/*.p2', clone)))
check('rm: rm -rf ${S}/x -> deny', rmDenied(bash('rm -rf ${S}/x', clone)))
check('rm: unquoted var after && in a chain -> deny', rmDenied(bash('cd d && rm -f $S/*.p2', clone)))
check('rm: unquoted var on the second line of a command -> deny', rmDenied(bash('ls\nrm -f $S/*.p2', clone)))
check('rm: rm -f ${S}/*.p2 -> deny', rmDenied(bash('rm -f ${S}/*.p2', clone)))
for (const c of ['true; rm -f $S/*.p2', 'S=1 rm -f $S/x', 'sudo rm -f $S/x', 'sudo -u root rm -f $S/x', 'command rm -f $S/x',
  'env A=1 rm -f $S/x', 'nohup rm -f $S/x', 'time rm -f $S/x', 'exec rm -f $S/x', 'A=1 sudo env B=2 rm -f $S/x',
  'for f in a b; do rm -f $S/$f; done', 'if true; then rm -f $S/x; fi', '(rm -f $S/x)', '{ rm -f $S/x; }', '! rm -f $S/x']) {
  check(`rm: ${c} -> deny`, rmDenied(bash(c, clone)))
}
for (const c of ['sudo rm -f "${S:?}"/x', 'env A=1 rm "${S:?}"/x', 'command -v rm', 'sudo rm $(cmd)', 'S=1 rm -f "$S"/x']) {
  check(`rm: ${c} -> no deny`, free(bash(c, clone)))
}
for (const c of ['rm -f "${S:?}"/*.p2', 'rm "$S"', 'rm ${S:?}/x', 'rm $(cmd)', 'rm $1', 'rm $@', 'rm -f x.p2',
  'find . -exec rm {} +', 'find . -name x | xargs rm', 'git rm $F', 'git commit -m "rm -f $S"', 'echo "rm $S"', "echo 'rm $S'"]) {
  check(`rm: ${c} -> no deny`, free(bash(c, clone)))
}

// in-place write to a repo file: refused with a pointer to Read/Edit/Write. A repo path resolves inside the
// git top level of the (cd-applied) working dir and is neither under tmp/ nor gitignored.
writeFileSync(join(clone, '.gitignore'), 'build/\n')
const cloneHook = copyHook(clone)
const mainHook = copyHook(main)
hook = cloneHook
const writeDenied = r => decision(r) === 'deny' && rmReason(r).includes('Read/Edit/Write')
const EOF = 'EOF'
for (const [name, c] of [
  ['sed -i on a repo file', "sed -i 's/a/b/' teams/mcp/x.mjs"],
  ['sed -i.bak', "sed -i.bak 's/a/b/' teams/mcp/x.mjs"],
  ['sed -e script then file', "sed -i -e 's/a/b/' teams/mcp/x.mjs"],
  ['perl -pi -e', "perl -pi -e 's/a/b/' teams/mcp/x.mjs"],
  ['K1 cat > file <<EOF', `cat > teams/mcp/x.mjs <<'${EOF}'\nbody\n${EOF}`],
  ['K2 bash <<EOF with sed -i', `bash <<'${EOF}'\nsed -i s/a/b/ teams/mcp/x.mjs\n${EOF}`],
  ['K3 node -e writeFileSync', `node -e "require('fs').writeFileSync('teams/mcp/x.mjs','')"`],
  ['K5 write-then-run, script in the repo', `cat > go.sh <<'${EOF}'\nrm teams/mcp/x.mjs\n${EOF}\nbash go.sh`],
  ['node --eval appendFileSync', `node --eval "require('fs').appendFileSync('teams/mcp/x.mjs','x')"`],
  ['python3 -c open(...,w)', `python3 -c "open('teams/x.py','w').write('')"`],
  ['python heredoc write', `python3 - <<'${EOF}'\nopen('teams/x.py', 'w').write('x')\n${EOF}`],
  ['python heredoc Path.write_text', `python3 <<'${EOF}'\nfrom pathlib import Path\nPath('teams/x.py').write_text('x')\n${EOF}`],
  ['echo > file', 'echo x > teams/a.md'],
  ['echo >> file', 'echo x >> teams/a.md'],
  ['echo >file (no space)', 'echo x>teams/a.md'],
  ['printf | tee file', 'printf x | tee teams/a.md'],
  ['tee -a file', 'echo x | tee -a teams/a.md'],
  ['tee file <<EOF', `tee teams/a.md <<'${EOF}'\nbody\n${EOF}`],
  ['redirect after cd', 'cd teams && echo x > a.md'],
  ['absolute repo path', `echo x > ${clone}/teams/a.md`],
  ['perl -i -pe', "perl -i -pe 's/a/b/' teams/mcp/x.mjs"],
  ['cd x && sed -i', "cd teams && sed -i 's/a/b/' mcp/x.mjs"],
  ['true; sed -i', "true; sed -i 's/a/b/' teams/mcp/x.mjs"],
  ['VAR=1 sed -i', "A=1 sed -i 's/a/b/' teams/mcp/x.mjs"],
  ['sudo sed -i', "sudo sed -i 's/a/b/' teams/mcp/x.mjs"],
  ['sudo -u root sed -i', "sudo -u root sed -i 's/a/b/' teams/mcp/x.mjs"],
  ['command sed -i', "command sed -i 's/a/b/' teams/mcp/x.mjs"],
  ['env A=1 sed -i', "env A=1 sed -i 's/a/b/' teams/mcp/x.mjs"],
  ['nohup sed -i', "nohup sed -i 's/a/b/' teams/mcp/x.mjs"],
  ['time sed -i', "time sed -i 's/a/b/' teams/mcp/x.mjs"],
  ['exec sed -i', "exec sed -i 's/a/b/' teams/mcp/x.mjs"],
  ['VAR=1 env sed -i', "A=1 env B=2 sed -i 's/a/b/' teams/mcp/x.mjs"],
  ['env python3 -c write', `env A=1 python3 -c "open('teams/x.py','w').write('')"`],
  ['cat <<EOF > file', `cat <<'${EOF}' > teams/mcp/x.mjs\nbody\n${EOF}`],
  ['echo | tee file', 'echo x | tee teams/mcp/x.mjs'],
  ['echo >> file', 'echo x >> teams/mcp/x.mjs'],
  ['sudo tee file', 'echo x | sudo tee teams/mcp/x.mjs'],
  ['do sed -i in a loop', "for f in a; do sed -i 's/a/b/' teams/mcp/x.mjs; done"],
  ['then redirect', 'if true; then echo x > teams/a.md; fi'],
  ['subshell sed -i', "(sed -i 's/a/b/' teams/mcp/x.mjs)"],
  // a write call whose path is a variable bound to a repo path (card 119)
  ['node -e bare reassignment of f (E-db189f56 shape)', `node -e "const fs=require('fs');let f,s;f='teams/scripts/view.mjs';s=fs.readFileSync(f,'utf8');fs.writeFileSync(f,s)"`],
  ['node heredoc const f then writeFileSync(f)', `node <<'${EOF}'\nconst fs = require('fs')\nconst f = 'teams/scripts/view.mjs'\nfs.writeFileSync(f, 'x')\n${EOF}`],
  ['node -e let f reassigned to a repo path', `node -e "const fs=require('fs');let f='tmp/o.txt';f='teams/mcp/x.mjs';fs.writeFileSync(f,'x')"`],
  ['node -e fs.promises.writeFile, literal path', `node -e "require('fs').promises.writeFile('teams/mcp/x.mjs','x')"`],
  ['node -e fs.promises.writeFile, variable path', `node -e "const f='teams/mcp/x.mjs';require('fs').promises.writeFile(f,'x')"`],
  ['node --eval writeFileSync, literal path', `node --eval "require('fs').writeFileSync('teams/mcp/x.mjs','x')"`],
  ['node --eval writeFileSync, variable path', `node --eval "const f='teams/mcp/x.mjs';require('fs').writeFileSync(f,'x')"`],
  ['node --eval fs.promises.writeFile, variable path', `node --eval "const f='teams/mcp/x.mjs';require('fs').promises.writeFile(f,'x')"`],
  ['python heredoc p = Path(...) then p.write_text', `python3 - <<'${EOF}'\nfrom pathlib import Path\np = Path('teams/scripts/x.mjs')\ns = p.read_text()\np.write_text(s)\n${EOF}`],
  ['python heredoc p = repo path then open(p, w)', `python3 - <<'${EOF}'\np = 'teams/x.py'\nopen(p, 'w').write('x')\n${EOF}`],
  ['python3 -c p = repo path then open(p, w)', `python3 -c "p='teams/x.py';open(p,'w').write('x')"`],
  ['python3 -c open(p, a) on a bound path', `python3 -c "p='teams/x.py';open(p,'a').write('x')"`],
  ['python3 -c open(p, mode=w) on a bound path', `python3 -c "p='teams/x.py';open(p, mode='w').write('x')"`],
  ['python3 -c Path(p).write_text on a bound path', `python3 -c "from pathlib import Path;p='teams/x.py';Path(p).write_text('x')"`],
  ['perl -e open with > to a literal', `perl -e 'open(my $h, ">", "teams/x.txt"); print $h 1'`],
  ['perl -e open with >> to a literal', `perl -e 'open(my $h, ">>", "teams/x.txt"); print $h 1'`],
  ['perl -e two-argument open with > to a literal', `perl -e 'open(H, ">teams/x.txt"); print H 1'`],
  ['perl -e open with > to $f bound to a repo path', `perl -e 'my $f = "teams/x.txt"; open(my $h, ">", $f); print $h 1'`],
  ['perl -e open with >> to $f bound to a repo path', `perl -e 'my $f = "teams/x.txt"; open(my $h, ">>", $f); print $h 1'`],
  // a backslash outside quotes escapes the next char (card 156): `'\\''` is a literal apostrophe, not a quote flip
  ["card 156: git commit -m with an odd '\\'' count, then a redirect", `git commit -m 'dep'\\''s'; echo y > teams/a.md`],
  ["card 156: git commit -m with '\\'' and a newline in the message, then a redirect", `git commit -m 'dep'\\''s\nfix'; echo y > teams/a.md`],
  ['card 156: escaped apostrophe outside quotes does not hide a redirect', `echo it\\'s ; echo x > teams/a.md`],
  ['card 156: escaped newline joins the segment, redirect still seen', 'echo a \\\n> teams/a.md'],
  // `\\"` inside double quotes still closes the quote in split() and words() (known gap, pinned as it is today)
  ['card 156: \\" inside double quotes, pinned as today (denied)', 'echo "a \\" > teams/a.md b"'],
]) {
  check(`write: ${name} -> deny, reason names Read/Edit/Write`, writeDenied(bash(c, clone)))
}
check('write: cd into the repo from outside it -> deny', writeDenied(bash(`cd ${clone} && sed -i 's/a/b/' teams/mcp/x.mjs`, root)))
hook = mainHook
check('write: sed -i in a linked worktree -> deny', writeDenied(bash("sed -i 's/a/b/' teams/mcp/x.mjs", main)))
{
  // a real linked worktree of `main`, running main's hook copy: same common dir, so it still denies
  const linked2 = join(wtRoot, 'linked2')
  sh(main, 'worktree', 'add', '-q', linked2, '-b', 'side2')
  check('write: main checkout and its linked worktree report the same git common dir', commonOf(main) === commonOf(linked2))
  check('write: sed -i in a git worktree add worktree, main hook copy -> deny', writeDenied(bash("sed -i 's/a/b/' teams/mcp/x.mjs", linked2)))
  check('write: redirect in a git worktree add worktree, main hook copy -> deny', writeDenied(bash('echo x > teams/a.md', linked2)))
  check('write: absolute path into main from the linked worktree -> deny', writeDenied(bash(`echo x > ${main}/README.md`, linked2)))
}
hook = cloneHook
for (const [name, c] of [
  ['R1 data heredoc into tmp/ naming repo paths', `mkdir -p tmp/d && cat > tmp/d/request.md <<'${EOF}'\ninstall patch rm packages/csv/src/record.mjs\n${EOF}`],
  ['R2 git commit -F - <<EOF', `git commit -F - <<'${EOF}'\nharness/skills/install/SKILL.md: install patch rm\n${EOF}`],
  ['R3 pgrep with a repo path', "pgrep -af 'teams/mcp/taskmanager.mjs'"],
  ['R3 ps with $(pgrep ...)', "ps -o pid,cmd -p $(pgrep -f 'teams/mcp/taskmanager.mjs')"],
  ['git commit -m "$(cat <<EOF ...)"', `git commit -m "$(cat <<'${EOF}'\nfix teams/mcp/x.mjs\n${EOF}\n)"`],
  ['git apply, git mv', 'git apply p.diff && git mv a.md b.md'],
  ['sed without -i', "sed 's/a/b/' teams/mcp/x.mjs"],
  ['sed -n', "sed -n '1,5p' teams/mcp/x.mjs"],
  ['sudo sed -i under tmp/', "sudo sed -i 's/a/b/' tmp/x.txt"],
  ['env sed -i on /tmp', "env A=1 sed -i 's/a/b/' /tmp/x.txt"],
  ['sudo sed without -i', "sudo sed 's/a/b/' teams/mcp/x.mjs"],
  ['command -v sed', 'command -v sed'],
  ['cat a repo file', 'cat teams/mcp/x.mjs'],
  ['pipe to stdout', 'cat teams/mcp/x.mjs | grep a | head -3'],
  ['grep a repo path', 'grep -n foo teams/mcp/x.mjs'],
  ['echo mentioning a repo path', 'echo "teams/mcp/x.mjs"'],
  ['redirect under tmp/', 'echo x > tmp/o.txt'],
  ['redirect to /tmp', 'echo x > /tmp/o.txt'],
  ['redirect to a scratchpad outside the repo', `echo x > ${root}/scratch/o.txt`],
  ['sed -i under tmp/', 'sed -i s/a/b/ tmp/x.txt'],
  ['sed -i on /tmp', "sed -i 's/a/b/' /tmp/x.txt"],
  ['sed -i on a gitignored path', "sed -i 's/a/b/' build/out.js"],
  ['redirect to a gitignored path', 'echo x > build/out.js'],
  ['check command', 'node _repo/scripts/test-repo-rules.mjs'],
  ['script run by path', 'node scripts/run.mjs'],
  ['>/dev/null', 'ls >/dev/null'],
  ['2>&1', 'ls teams 2>&1'],
  ['&>/dev/null', 'ls teams &>/dev/null'],
  ['> /dev/null 2>&1', 'ls teams > /dev/null 2>&1'],
  ['tee to /tmp', 'ls | tee /tmp/ls.txt'],
  ['node -e reading a repo file', `node -e "console.log(require('fs').readFileSync('teams/mcp/x.mjs','utf8'))"`],
  ['node -e writing /tmp from a repo read', `node -e "require('fs').writeFileSync('/tmp/o', require('fs').readFileSync('teams/x','utf8'))"`],
  ['python -c writing /tmp', `python3 -c "open('/tmp/o','w').write('x')"`],
  ['python -c reading a repo file', `python3 -c "print(open('teams/x.py').read())"`],
  ['python heredoc writing tmp/', `python3 - <<'${EOF}'\nopen('tmp/o', 'w').write('x')\n${EOF}`],
  ['bash heredoc that only reads', `bash <<'${EOF}'\ncat teams/mcp/x.mjs\n${EOF}`],
  // a variable path: read-only, or bound to a path outside the repo, or not bound at all (card 119)
  ['node -e repo path read into a variable, output to /tmp', `node -e "const fs=require('fs');const f='teams/mcp/x.mjs';fs.writeFileSync('/tmp/o',fs.readFileSync(f,'utf8'))"`],
  ['node -e variable bound to tmp/', `node -e "const f='tmp/o.txt';require('fs').writeFileSync(f,'x')"`],
  ['node -e variable bound to /tmp', `node -e "let f;f='/tmp/o.txt';require('fs').writeFileSync(f,'x')"`],
  ['node -e variable bound to a scratchpad outside the repo', `node -e "const f='${root}/scratch/o.txt';require('fs').writeFileSync(f,'x')"`],
  ['python heredoc p = Path(tmp/...) then p.write_text', `python3 - <<'${EOF}'\nfrom pathlib import Path\np = Path('tmp/o.txt')\np.write_text('x')\n${EOF}`],
  ['python3 -c open(p) read of a bound repo path', `python3 -c "p='teams/x.py';print(open(p).read())"`],
  ['perl -e open with < read of a literal', `perl -e 'open(my $h, "<", "teams/x.txt"); print <$h>'`],
  ['perl -e open with < read of $f bound to a repo path', `perl -e 'my $f = "teams/x.txt"; open(my $h, "<", $f); print <$h>'`],
  ['perl -e open with >> to /tmp', `perl -e 'open(my $h, ">>", "/tmp/x.txt"); print $h 1'`],
  ['perl -e open with >> to an unbound $ARGV[0]', `perl -e 'open(my $h, ">>", $ARGV[0]); print $h 1'`],
  ['perl -pe without -i on a repo file', "perl -pe 's/a/b/' teams/mcp/x.mjs"],
  ['node -e writeFileSync to an unbound identifier', `node -e "require('fs').writeFileSync(f,'x')"`],
  ['python3 -c open(p, w) on an unbound identifier', `python3 -c "open(p,'w').write('x')"`],
  // card 156: a single-quoted -m message with `'\\''`, a newline and a `<...>` trailer is one argument, not a redirect
  ["card 156 (proof): git commit -m with one '\\'', trailer <..>, then && git log", `git commit -q -m 'dep'\\''s fix\n\nCo-Authored-By: Claude <noreply@anthropic.com>' && git log --oneline -1`],
  ["card 156 (proof): the same message, then ; echo ok", `git commit -q -m 'dep'\\''s fix\n\nCo-Authored-By: Claude <noreply@anthropic.com>'; echo ok`],
  ["card 156: git commit -m with two '\\'' (even count)", `git commit -q -m 'a'\\''b'\\''c fix\n\nCo-Authored-By: Claude <noreply@anthropic.com>' && git log --oneline -1`],
  ["card 156 (not the proof, nothing after the closing quote): one-line message with '\\'' and <..>", `git commit -q -m 'dep'\\''s fix\n\nCo-Authored-By: Claude <noreply@anthropic.com>'`],
  ['card 156: a lone trailing backslash does not throw', 'echo hi \\'],
]) {
  check(`write: ${name} -> no deny`, free(bash(c, clone)))
}
check('write: sed -i with cwd outside any repo -> no deny', free(bash("sed -i 's/a/b/' teams/mcp/x.mjs", root)))
check('write: redirect with cwd outside any repo -> no deny', free(bash('echo x > out.txt', root)))
check('write: cd out of the repo, then sed -i -> no deny', free(bash(`cd ${root} && sed -i 's/a/b/' teams/mcp/x.mjs`, clone)))
// split/cd state: `>|` is one redirect, the repo is that of the target path (not the cd dir), and cd,
// pushd, popd, `cd -`, bare cd and subshells move the dir the way a shell does
check('write: >| clobber redirect to a repo file -> deny', writeDenied(bash('echo x >| README.md', clone)))
check('write: absolute repo path, cwd outside any repo -> deny', writeDenied(bash(`echo x > ${clone}/README.md`, root)))
check('write: absolute repo path after cd to an outside dir -> deny', writeDenied(bash(`cd ${root} && echo x > ${clone}/README.md`, clone)))
check('write: absolute path under tmp/ of the repo after cd outside -> no deny', free(bash(`cd ${root} && echo x > ${clone}/tmp/o.txt`, clone)))
check('write: pushd outside, then redirect there -> no deny', free(bash('pushd /tmp && echo hi > x.txt', clone)))
check('write: cd /tmp && cd - && redirect -> deny (original dir)', writeDenied(bash('cd /tmp && cd - && echo hi > README.md', clone)))
check('write: pushd /tmp && popd && redirect -> deny (original dir)', writeDenied(bash('pushd /tmp && popd && echo hi > README.md', clone)))
check('write: cd -P /tmp && redirect (option stripped) -> no deny', free(bash('cd -P /tmp && echo hi > x.txt', clone)))
check('write: bare cd goes to HOME outside a repo -> no deny', free(bash('cd && echo hi > README.md', clone, { HOME: root })))
check('write: bare cd goes to HOME inside the repo -> deny', writeDenied(bash('cd && echo hi > README.md', root, { HOME: clone })))
check('write: (cd /tmp); redirect -> deny (subshell restores)', writeDenied(bash('(cd /tmp); echo hi > README.md', clone)))
check('write: (cd /tmp && redirect) -> no deny (inside the subshell)', free(bash('(cd /tmp && echo hi > x.txt)', clone)))
check('write: cd /tmp || redirect -> deny (cd discarded)', writeDenied(bash('cd /tmp || echo hi > README.md', clone)))
check('write: nonexistent cwd -> fail open', free(bash("sed -i 's/a/b/' teams/mcp/x.mjs", '/nonexistent')))
check('write: redirect to an unresolved variable -> no deny', free(bash('echo x > "$OUT"', clone)))
check('write/rm: unbalanced quote -> exit 0', bash("sed -i 's/a/b teams/mcp/x.mjs", clone).code === 0 && bash('rm "$S', clone).code === 0)

{
  const { decide } = await import(hook)
  const boom = () => { throw new Error('git broke') }
  const d = c => decide('bash', { tool_name: 'Bash', tool_input: { command: c }, cwd: clone }, process.env, boom)
  check('write: git failing inside the detector -> fail open', Object.keys(d("sed -i 's/a/b/' teams/mcp/x.mjs")).length === 0)
  check('rm: the rm deny needs no git (still denies when git fails)', d('rm -f $S/x').hookSpecificOutput?.permissionDecision === 'deny')
  // commonDir null on one side: real git everywhere except the --git-common-dir lookup of one side
  const own = realpathSync(dirname(cloneHook))
  const realGit = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  const failing = pick => (cwd, args) => {
    if (args.includes('--git-common-dir') && pick(cwd)) throw new Error('common dir lookup failed')
    return realGit(cwd, args)
  }
  const e = (c, run) => decide('bash', { tool_name: 'Bash', tool_input: { command: c }, cwd: clone }, process.env, run)
  const sed = "sed -i 's/a/b/' teams/mcp/x.mjs"
  check('write: common dir lookups working (control) -> deny', e(sed, failing(() => false)).hookSpecificOutput?.permissionDecision === 'deny')
  check('write: commonDir null for the target -> fail open', Object.keys(e(sed, failing(cwd => cwd !== own))).length === 0)
  check('write: commonDir null for the hook own location -> fail open', Object.keys(e(sed, failing(cwd => cwd === own))).length === 0)
  check('write: commonDir null on both sides -> fail open', Object.keys(e(sed, failing(() => true))).length === 0)
}

// a git repo outside this repo: no path exemption is involved, the scratch repo is a real `git init`
// in the OS temp dir. The real hook (this repo's location) sees a different common dir and lets it pass;
// the same repo carrying its own hook copy is its own hook repo and denies.
{
  const scratch = mkdtempSync(join(tmpdir(), 'repo-rules-scratch-'))
  sh(scratch, 'init', '-q', '-b', 'main')
  writeFileSync(join(scratch, 'notes.txt'), 'a\n')
  sh(scratch, 'add', 'notes.txt')
  sh(scratch, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'one')
  check('write: scratch repo common dir differs from this repo', commonOf(scratch) !== commonOf(dirname(realHook)))
  hook = realHook
  check('write: echo > file in a scratch repo outside this repo -> pass', free(bash('echo x > notes.txt', scratch)))
  check('write: sed -i in a scratch repo outside this repo -> pass', free(bash("sed -i 's/a/b/' notes.txt", scratch)))
  check('write: tracked file, absolute path, scratch repo outside this repo -> pass', free(bash(`echo x > ${scratch}/notes.txt`, scratch)))
  hook = copyHook(scratch)
  check('write: echo > file in a repo that carries its own hook copy -> deny', writeDenied(bash('echo x > notes.txt', scratch)))
  check('write: sed -i in a repo that carries its own hook copy -> deny', writeDenied(bash("sed -i 's/a/b/' notes.txt", scratch)))
  hook = cloneHook
  rmSync(scratch, { recursive: true, force: true })
}

{
  const fixtureRoot = join(root, 'entry')
  mkdirSync(fixtureRoot)
  const makeRepo = repo => {
    mkdirSync(repo, { recursive: true })
    sh(repo, 'init', '-q', '-b', 'main')
    writeFileSync(join(repo, 'notes.txt'), 'a\n')
    sh(repo, 'add', 'notes.txt')
    sh(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'one')
  }
  const realFixtureRoot = realpathSync(fixtureRoot)
  const symlinkRepo = join(fixtureRoot, 'repo')
  makeRepo(symlinkRepo)
  const symlinkDir = join(fixtureRoot, 'link')
  symlinkSync(symlinkRepo, symlinkDir)
  const spacedRepo = join(realFixtureRoot, 'with space', 'repo')
  makeRepo(spacedRepo)
  for (const [kind, repo, reachedRepo] of [
    ['symlink', symlinkRepo, symlinkDir],
    ['space', spacedRepo, spacedRepo],
  ]) {
    const reachedHook = copyHook(repo).replace(repo, reachedRepo)
    hook = reachedHook
    check(`entry path (${kind}): non-canonical fixture`, kind === 'symlink' ? realpathSync(reachedHook) !== reachedHook : reachedHook.includes(' '))
    check(`entry path (${kind}): sed -i via ${kind} hook path -> deny`, writeDenied(bash("sed -i 's/a/b/' notes.txt", reachedRepo)))
    const id = `t-131-${kind}`
    task(id, reachedRepo, ['tm_open'])
    const held = prepushAt(reachedRepo)
    check(`entry path (${kind}): prepush via ${kind} hook path, open task -> exit 1 naming the id`, held.status === 1 && held.stderr.includes(id))
    drop(id)
    check(`entry path (${kind}): prepush via ${kind} hook path, dropped task -> exit 0`, prepushAt(reachedRepo).status === 0)
  }
  hook = cloneHook
  rmSync(fixtureRoot, { recursive: true, force: true })
}

// a symlinked, non-canonical root whose target parent dir (teams/) does not exist: the write must still deny
{
  const realDir = realpathSync(mkdtempSync(join(tmpdir(), 'repo-rules-link-')))
  const linkDir = join(tmpdir(), `repo-rules-linkto-${process.pid}`)
  symlinkSync(realDir, linkDir)
  const realRepo = join(realDir, 'repo')
  mkdirSync(join(realDir, 'outside'))
  mkdirSync(realRepo)
  sh(realRepo, 'init', '-q', '-b', 'main')
  copyHook(realRepo)
  const linkRepo = join(linkDir, 'repo')
  const outside = join(linkDir, 'outside')
  hook = join(realRepo, '.claude/hooks/repo-rules.mjs')
  check('write: symlinked root is non-canonical', realpathSync(linkRepo) !== linkRepo)
  check('write: absolute path via a symlinked root, new parent dir -> deny', writeDenied(bash(`echo x > ${linkRepo}/teams/a.md`, outside)))
  check('write: cd into the repo via a symlinked root, then sed -i on a new dir -> deny', writeDenied(bash(`cd ${linkRepo} && sed -i 's/a/b/' teams/mcp/x.mjs`, outside)))
  symlinkSync(join(realDir, 'outside'), join(realRepo, 'r'))
  check('write: cd into an in-repo symlink to outside, cd .. (logical), then sed -i -> deny', writeDenied(bash("cd r && cd .. && sed -i 's/a/b/' teams/mcp/x.mjs", realRepo)))
  hook = cloneHook
  rmSync(linkDir, { force: true })
  rmSync(realDir, { recursive: true, force: true })
}

check('garbage stdin -> fail open', run('bash', 'not json').code === 0 && Object.keys(run('bash', 'not json').out).length === 0)
check('bad cwd -> fail open', run('bash', { tool_name: 'Bash', tool_input: { command: 'git commit' }, cwd: '/nonexistent' }).code === 0)

rmSync(wtRoot, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
