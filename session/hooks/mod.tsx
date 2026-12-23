import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import {
  addCommit, addDeny, addFile, addStep, emptyLedger, endTurn, fmtMs, isEmpty, leftSomething, parseNumstat, statOf, stepSpan, summarize,
} from './ledger.ts'
import type { Ledger, Summary } from './ledger.ts'
import { checkKill } from './kill.ts'
import type { Verdict } from './kill.ts'
import { ancestorsOf, fmtAge, matchOrphans, parsePs, PS_ARGV } from './procs.ts'
import type { Row } from './procs.ts'
import { costText, statusLine } from './status.ts'
import { isFresh, fmtAgo, lessonsKey, recapKey } from './recap.ts'
import type { Recap } from './recap.ts'
import {
  BOARD_OPEN, BOARD_PANE, brokerCell, cellText, clearLine, DETAIL, harnessCell, IDLE_MS, liveRows, mainMovedText, peersOf,
  isInUse, parseWorktrees, pushesMain, ROW_MAX_AGE_MS, ROW_PREFIX, rowKey, rowText, SEND_GAP_MS, shortId, tabRow, wtReason, wtText,
} from './board.ts'
import type { BoardRow, BoardTab, Cell, Runs, WtRow } from './board.ts'
import { appendLog, dayOf, fmtDur, parseTask, TASK_KEY, TASK_LOG_KEY, taskStatus, todayLines } from './timer.ts'
import type { Done, Task } from './timer.ts'
import {
  barText, carries, chartKind, levelTone, retroModel, retroRaster, retroSvg, sessionsModel, sessionsRaster, sessionsSvg, sparkGlyphs, todayModel,
  todayRaster, todaySvg,
} from './session-chart'
import type { Say } from './session-chart'
import { DENIALS_KEY, register as registerGuard } from './guard.tsx'
import { register as registerMemo } from './memo.tsx'
import { register as registerHint } from './hint.ts'
import { register as registerCompact } from './compact.tsx'
import { register as registerAutoClear } from './autoclear.tsx'
import { asLog, holdHead, holdKey, LOG_KEY, LOG_SHOWN } from './autoclear-logic.ts'
import type { Hold } from './autoclear-logic.ts'
import { aliveCount, register as registerAgents } from './agents.tsx'
import { register as registerStatusLine } from './statusline.ts'

const tab = atom({ plugin: 'session', key: 'tab' } as const, 'retro' as 'retro' | 'orphans')
const band = atom({ plugin: 'session', key: 'band' } as const, false)
const ledger = atom({ plugin: 'session', key: 'ledger' } as const, emptyLedger())

const statsAtom = atom({ plugin: 'session', key: 'stats' } as const, {} as Record<string, string>)

const lastAtom = atom({ plugin: 'session', key: 'last' } as const, null as Summary | null)
// The project's last recap, when it is under 7 days old: the band offers it once per start.
const recapAtom = atom({ plugin: 'session', key: 'recap' } as const, null as { ts: number } | null)

const boardTab = atom({ plugin: 'session', key: 'boardTab' } as const, 'sessions' as BoardTab)
const boardRows = atom({ plugin: 'session', key: 'boardRows' } as const, [] as BoardRow[])
const boardWorktrees = atom({ plugin: 'session', key: 'boardWorktrees' } as const, [] as WtRow[])

const PANE = 'session'
const LAST_KEY = 'session.last'

// ---- charts: Svg where the surface's table carries it, a Raster on a roomy terminal, else the Box/Text drawing alone ----

const CHART_WORDS: Record<string, (v: Record<string, string | number>) => string> = {
  chartRetro: v => `${v.files} files, +${v.add} -${v.del}`,
  chartSessions: v => `Context used by ${v.n} session${v.n === 1 ? '' : 's'}`,
  chartToday: v => `${v.n} task${v.n === 1 ? '' : 's'} finished today, ${v.total} in all`,
}
const say: Say = (key, vars = {}) => (CHART_WORDS[key] ?? (() => key))(vars)

const RASTER_MIN_COLS = 40 // a terminal narrower than this, or short of rows, gets the card alone
const RASTER_SPARE_ROWS = 15 // rows the lists under the chart keep
const HEAD_ROWS = 3 // the tab header box

type Make = (p: Record<string, unknown>) => { type?: string }
// The host completes every table with a stand-in that draws a bare Box, so a table has an element when its constructor makes that type.
function chartOf(e: any, ui: any, headCard: number, svg: () => { source: string; alt: string }, raster: (columns: number) => Record<string, unknown>) {
  const { Svg, Raster, Box } = ui as { Svg: Make; Raster: Make; Box: any }
  const isSvg = carries('Svg', Svg)
  const kind = chartKind({ Svg: isSvg ? Svg : undefined, Raster: !isSvg && carries('Raster', Raster) ? Raster : undefined })
  if (kind === 'svg') {
    const f = svg()
    return <Svg key="chart" source={f.source} alt={f.alt} />
  }
  if (kind === 'raster') {
    const cols = Number(e.props.bodyColumns)
    const rows = e.props.scroll?.bodyRows ?? Infinity
    if (cols >= RASTER_MIN_COLS && rows >= headCard + RASTER_SPARE_ROWS) return <Box key="chart" marginLeft={1}><Raster {...raster(cols - 4)} /></Box>
  }
  return null
}

const recapSeenKey = (root: string) => `recap.seen:${root}`

// Hides the band and remembers the recap, so no later start or compact offers it again.
async function dismissRecap($: any, ts: number) {
  await update($, recapAtom, () => null)
  try {
    await $.store.set(recapSeenKey(await $.session.root()), ts)
  } catch {}
}

async function openPane($: any) {
  await refreshStats($)
  await pollOrphans($)
  await $.ui.open({ id: PANE, title: 'Session' })
}

// One `git diff --numstat` for the touched files, never in a draw. No git or a slow one: keep what was there.
async function refreshStats($: any) {
  try {
    const files = (await read($, ledger)).files
    if (files.length === 0) return
    const r = await $.process.run(['git', 'diff', '--numstat', '--', ...files], { timeoutMs: 5000 })
    if (r.exitCode === 0) await update($, statsAtom, () => parseNumstat(r.stdout))
  } catch {}
}

const orphansAtom = atom({ plugin: 'session', key: 'orphans' } as const, [] as Row[])
const engineAtom = atom({ plugin: 'session', key: 'engine' } as const, 0)

// Windows has no `ps -o lstart`: the OS-process section is hidden and no process is run for it.
const isWindows = async ($: any) => {
  try {
    return (await $.env.get('OS')) === 'Windows_NT'
  } catch {
    return false
  }
}

// The engine pid is the parent of `sh -c 'echo $PPID'`; asked once, kept in state.
async function engineOf($: any): Promise<number> {
  let pid = await read($, engineAtom)
  if (pid > 0) return pid
  const r = await $.process.run(['sh', '-c', 'echo $PPID'], { timeoutMs: 3000 })
  pid = Number(String(r.stdout).trim())
  if (!Number.isInteger(pid) || pid <= 0) return 0
  await update($, engineAtom, () => pid)
  return pid
}

// One ps pass at turn end and pane open, never in a draw. Failure keeps the previous list.
async function pollOrphans($: any) {
  try {
    if (await isWindows($)) return await update($, orphansAtom, () => [])
    const engine = await engineOf($)
    if (engine === 0) return
    const ps = await $.process.run([...PS_ARGV], { timeoutMs: 5000 })
    if (ps.exitCode !== 0) return
    await update($, orphansAtom, () => matchOrphans(parsePs(ps.stdout), engine))
  } catch {}
}

// A fresh ps and the verdict on `seen` against it. The cached rows are never trusted.
async function judge($: any, seen: Row): Promise<Verdict> {
  if (await isWindows($)) return { ok: false, reason: 'stopping is off on Windows' }
  const engine = await engineOf($)
  const ps = await $.process.run([...PS_ARGV], { timeoutMs: 5000 })
  if (ps.exitCode !== 0) return { ok: false, reason: 'could not read the process table' }
  const rows = parsePs(ps.stdout)
  return checkKill(seen, rows, engine, ancestorsOf(rows, engine))
}

// One pid per press, SIGTERM only: judge, ask with the full command, judge again, then the signal.
// A refusal toasts the reason and sends nothing; a pid that is already gone just clears its row.
async function stopOrphan($: any, seen: Row) {
  const say = (text: string) => void $.ui.toast(text, { timeoutMs: 6000 })
  const refuse = async (v: Extract<Verdict, { ok: false }>) => {
    if (v.gone) await update($, orphansAtom, rows => rows.filter(r => r.pid !== seen.pid))
    say(`not stopped: ${v.reason}`)
  }
  try {
    const before = await judge($, seen)
    if (!before.ok) return await refuse(before)
    const answer = await $.ui.ask(`Stop pid ${seen.pid}?\n${seen.cmd}`, ['Stop', 'Cancel']).catch(() => undefined)
    if (answer !== 'Stop') return
    const after = await judge($, seen)
    if (!after.ok) return await refuse(after)
    const r = await $.process.run(['kill', '-TERM', String(after.pid)], { timeoutMs: 5000 })
    // exit 1 with "No such process" means it ended on its own: that is success
    if (r.exitCode !== 0 && !/no such process/i.test(String(r.stderr))) say(`not stopped: ${String(r.stderr).trim().slice(0, 120)}`)
    await pollOrphans($)
  } catch {
    say('not stopped: something went wrong, nothing was sent')
  }
}

// The running /task, read from the store each time: a reload or another window sees the same task.
const runningTask = async ($: any): Promise<Task | undefined> => {
  try {
    return ((await $.store.get(TASK_KEY)) as Task | undefined) ?? undefined
  } catch {
    return undefined
  }
}

const paintTask = async ($: any) => {
  $.ui.status(statusLine({ task: taskStatus(await runningTask($), (await $.clock.now()) as number) }))
}

// Repaints the elapsed minutes while a task runs; one loop per load (a reload drops the old one).
let isTicking = false
const tick = async ($: any) => {
  if (isTicking) return
  isTicking = true
  try {
    while (await runningTask($)) {
      await $.clock.sleep(60_000)
      await paintTask($)
    }
  } finally {
    isTicking = false
  }
}

// One toast per load when the session's cost first reaches the /config budget.
let isBudgetToasted = false

// ---- the board: this session's row in the store, every session's rows in the pane ----

type Ent = { name: string; kind: string; size: number; mtimeMs: number }
const MAX_READ = 4 * 1024 * 1024 // $.fs.read rejects more
const RUN_FILE = /^[0-9a-f-]+\.json$/ // graph's FILE: not the store's .tmp renames

const listOf = async ($: any, path: string): Promise<Ent[]> => {
  try {
    return (await $.fs.list(path)) as Ent[]
  } catch {
    return []
  }
}
const jsonOf = async ($: any, path: string, ent?: Ent): Promise<any> => {
  if (ent !== undefined && ent.size > MAX_READ) return undefined
  try {
    return JSON.parse(await $.fs.read(path))
  } catch {
    return undefined
  }
}
const gitOut = async ($: any, args: string[]): Promise<string> => {
  try {
    const r = await $.process.run(['git', ...args], { timeoutMs: 3000 })
    return r.exitCode === 0 ? String(r.stdout).trim() : ''
  } catch {
    return ''
  }
}

// harness/hooks/mod.tsx scanRun(), cut to what the board shows: the newest live fallback run, else
// the newest; done/total = subgoals whose result.json passed / the spec's and the folders' subgoals.
async function harnessRun($: any, now: number): Promise<Cell | undefined> {
  const RUNS = '.harness-run'
  const cands: { dir: string; time: number; finished: boolean; subs: { name: string; files: Ent[] }[] }[] = []
  for (const d of await listOf($, RUNS)) {
    if (d.kind !== 'dir' || d.name === 'broker') continue
    const dir = `${RUNS}/${d.name}`
    const files = await listOf($, dir)
    const subs: { name: string; files: Ent[] }[] = []
    if (files.some(f => f.name === 'subgoals' && f.kind === 'dir')) {
      for (const s of await listOf($, `${dir}/subgoals`)) if (s.kind === 'dir') subs.push({ name: s.name, files: await listOf($, `${dir}/subgoals/${s.name}`) })
    }
    const all = [...files, ...subs.flatMap(s => s.files)].filter(f => f.kind === 'file')
    cands.push({ dir, subs, time: Math.max(0, ...all.map(f => f.mtimeMs)), finished: files.some(f => f.name === '05-report.md') })
  }
  const newest = (list: typeof cands) => [...list].sort((a, b) => b.time - a.time)[0]
  const pick = newest(cands.filter(c => harnessCell({ ...c, done: 0, total: 0 }, now).live)) ?? newest(cands)
  if (pick === undefined) return undefined
  const spec = await jsonOf($, `${pick.dir}/02-goal-spec.json`)
  const specIds = Array.isArray(spec?.subgoals) ? spec.subgoals.map((s: any) => String(s?.id ?? '')).filter(Boolean) : []
  const ids = new Set<string>([...specIds, ...pick.subs.map(s => s.name)])
  let done = 0
  for (const s of pick.subs) {
    const ent = s.files.find(f => f.name === 'result.json')
    if (ent && (await jsonOf($, `${pick.dir}/subgoals/${s.name}/result.json`, ent))?.passed === true) done++
  }
  return harnessCell({ finished: pick.finished, time: pick.time, done, total: ids.size }, now)
}

// graph/hooks/mod.tsx tick(): the newest run file of a broker folder (graph's, or teams').
async function brokerRun($: any, dir: string, now: number): Promise<Cell | undefined> {
  const newest = (await listOf($, dir)).filter(f => f.kind === 'file' && RUN_FILE.test(f.name)).sort((a, b) => b.mtimeMs - a.mtimeMs)[0]
  if (newest === undefined) return undefined
  const run = await jsonOf($, `${dir}/${newest.name}`, newest)
  return run === undefined ? undefined : brokerCell(run, newest.mtimeMs, now)
}

async function scanRuns($: any, now: number): Promise<Runs> {
  const runs: Runs = {}
  const harness = await harnessRun($, now)
  const graph = await brokerRun($, '.harness-run/broker/runs', now)
  const teams = await brokerRun($, '.teams_output/broker/runs', now)
  if (harness) runs.harness = harness
  if (graph) runs.graph = graph
  if (teams) runs.teams = teams
  return runs
}

// This session's row, written at start and turn end. Interactive main sessions only; never throws.
async function heartbeat($: any): Promise<BoardRow | undefined> {
  try {
    if ((await $.session.surfaces()).length === 0) return undefined
    const now = (await $.clock.now()) as number
    const sessionId = String(await $.session.id())
    const usage = await $.session.usage().catch(() => undefined)
    const row: BoardRow = {
      sessionId,
      root: String(await $.session.root()),
      branch: await gitOut($, ['rev-parse', '--abbrev-ref', 'HEAD']),
      repo: await gitOut($, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
      percent: Math.round(usage?.context?.percent ?? 0),
      usd: usage?.cost?.usd ?? 0,
      task: (await runningTask($))?.name ?? '',
      runs: await scanRuns($, now),
      ts: now,
    }
    await $.store.set(rowKey(sessionId), row)
    return row
  } catch {
    return undefined
  }
}

// Every session's row; a row past a day is deleted on the way.
async function allRows($: any): Promise<BoardRow[]> {
  const now = (await $.clock.now()) as number
  const rows: BoardRow[] = []
  try {
    for (const k of (await $.store.keys()) as string[]) {
      if (!k.startsWith(ROW_PREFIX)) continue
      const r = (await $.store.get(k)) as BoardRow | undefined
      if (r === undefined || typeof r.ts !== 'number' || now - r.ts >= ROW_MAX_AGE_MS) await $.store.delete(k)
      else rows.push(r)
    }
  } catch {}
  return rows
}

async function refreshBoard($: any) {
  await heartbeat($)
  const me = String(await $.session.id())
  const rows = await allRows($)
  const now = (await $.clock.now()) as number
  await update($, boardRows, () => liveRows(rows, now, me))
}

// ---- the Worktrees tab: facts from git, never in a draw; Clean copies .harness-run, then removes ----

// Exit code and trimmed stdout of one git command; exit -1 when it could not run.
const gitRun = async ($: any, args: string[], timeoutMs = 5000): Promise<{ code: number; out: string }> => {
  try {
    const r = await $.process.run(['git', ...args], { timeoutMs })
    return { code: r.exitCode, out: String(r.stdout).trim() }
  } catch {
    return { code: -1, out: '' }
  }
}

async function scanWorktrees($: any): Promise<WtRow[]> {
  const list = parseWorktrees((await gitRun($, ['worktree', 'list', '--porcelain'])).out)
  const roots = liveRows(await allRows($), (await $.clock.now()) as number, '').map(r => r.root)
  const rows: WtRow[] = []
  for (const [i, w] of list.entries()) {
    const exists = (await $.process.run(['test', '-d', w.path], { timeoutMs: 3000 }).catch(() => ({ exitCode: 1 }))).exitCode === 0
    const status = exists ? await gitRun($, ['-C', w.path, 'status', '--porcelain']) : { code: -1, out: '' }
    const age = exists ? await gitRun($, ['-C', w.path, 'log', '-1', '--format=%ct', 'HEAD']) : { code: -1, out: '' }
    const merged = w.head !== '' && (await gitRun($, ['merge-base', '--is-ancestor', w.head, 'main'])).code === 0
    rows.push({
      ...w,
      isMain: i === 0,
      exists,
      uncommitted: status.code === 0 ? status.out.split('\n').filter(l => l !== '').length : -1,
      merged,
      lastCommitMs: Number(age.out) > 0 ? Number(age.out) * 1000 : 0,
      inUse: isInUse(w.path, roots),
    })
  }
  return rows
}

async function refreshWorktrees($: any) {
  const rows = await scanWorktrees($)
  await update($, boardWorktrees, () => rows)
}

// Ask, re-read the row, then: copy each .harness-run/<name> to the main checkout (a name already there, or
// any copy failure, stops the clean), `git worktree remove` (no --force), `git branch -d` (no -D).
async function cleanWorktree($: any, seen: WtRow) {
  const say = (text: string) => void $.ui.toast(text, { timeoutMs: 8000 })
  try {
    const answer = await $.ui.ask(`Clean ${seen.path}?\nbranch ${seen.branch || '(detached)'}, merged, no changes`, ['Clean', 'Cancel']).catch(() => undefined)
    if (answer !== 'Clean') return
    const fresh = await scanWorktrees($)
    const row = fresh.find(r => r.path === seen.path)
    const why = row === undefined ? 'gone' : wtReason(row)
    if (row === undefined || why !== '') return say(`not cleaned: ${why}`)
    const main = fresh.find(r => r.isMain)?.path
    if (main === undefined) return say('not cleaned: main checkout not found')
    const steps: string[] = []
    const src = `${row.path}/.harness-run`
    const names = (await listOf($, src)).map(e => e.name)
    if (names.length > 0) {
      const taken = new Set((await listOf($, `${main}/.harness-run`)).map(e => e.name))
      const clash = names.find(n => taken.has(n))
      if (clash !== undefined) return say(`not cleaned: .harness-run/${clash} already exists in main; nothing removed`)
      const mk = await $.process.run(['mkdir', '-p', `${main}/.harness-run`], { timeoutMs: 5000 }).catch(() => ({ exitCode: 1 }))
      if (mk.exitCode !== 0) return say('not cleaned: could not create .harness-run in main; nothing removed')
      for (const n of names) {
        const cp = await $.process.run(['cp', '-R', `${src}/${n}`, `${main}/.harness-run/${n}`], { timeoutMs: 60000 }).catch(() => ({ exitCode: 1 }))
        if (cp.exitCode !== 0) return say(`not cleaned: copying .harness-run/${n} failed; nothing removed`)
      }
      steps.push(`copied ${names.length} .harness-run`)
    }
    const rm = await gitRun($, ['-C', main, 'worktree', 'remove', row.path], 60000)
    if (rm.code !== 0) return say(`not cleaned: worktree remove refused${steps.length ? ` (${steps.join(', ')})` : ''}`)
    steps.push('worktree removed')
    if (row.branch !== '') {
      const br = await gitRun($, ['-C', main, 'branch', '-d', row.branch])
      steps.push(br.code === 0 ? `branch ${row.branch} deleted` : `branch ${row.branch} kept (-d refused)`)
    }
    say(steps.join(' · '))
  } catch {
    say('not cleaned: something went wrong')
  } finally {
    await refreshWorktrees($).catch(() => {})
  }
}

async function openBoard($: any, to: BoardTab) {
  await update($, boardTab, () => to)
  if (to === 'sessions') await refreshBoard($)
  if (to === 'worktrees') await refreshWorktrees($)
  await $.ui.open(BOARD_OPEN)
}

// After a push to main: one message to each other session of this repo seen in the last 30 min,
// at most one per peer per 2 min. A peer that is gone loses its row.
const lastSent = new Map<string, number>()
async function tellMainMoved($: any) {
  if ((await $.session.surfaces()).length === 0) return
  const me = await heartbeat($)
  if (me === undefined) return
  const now = (await $.clock.now()) as number
  const peers = peersOf(await allRows($), me, now).filter(p => now - (lastSent.get(p.sessionId) ?? 0) >= SEND_GAP_MS)
  if (peers.length === 0) return
  // HEAD is the main just pushed; origin/main is absent when the remote has another name
  const sha = await gitOut($, ['rev-parse', '--short', 'HEAD'])
  const subject = await gitOut($, ['log', '-1', '--format=%s', 'HEAD'])
  const text = mainMovedText(sha, subject, shortId(me.sessionId))
  let told = 0
  for (const p of peers) {
    const sent = await $.session.send({ to: { sessionId: p.sessionId }, text }).catch((err: unknown) => ({ isDelivered: false, reason: String(err) }))
    if (sent.isDelivered) {
      told++
      lastSent.set(p.sessionId, now)
    } else {
      await $.store.delete(rowKey(p.sessionId)).catch(() => {})
    }
  }
  $.ui.toast(`main moved: told ${told} of ${peers.length} other session${peers.length === 1 ? '' : 's'}`)
}

// The ledger never changes what the engine returns: any failure while recording is swallowed.
const track = async ($: any, change: (l: Ledger) => Ledger) => {
  try {
    await update($, ledger, change)
  } catch {}
}

// One hooks module per plugin on this build: the guard registers its hooks from here.
export const register: Register = (on, options) => {

  // Non-interactive sessions (every `claude -p`) get no command and no UI; the ledger still runs below.
  on('session.start', async ($, e, next) => {
    if (!e.isInteractive) return next(e)
    // The guard's log comes back from the store; its command is registered here, as a module may hook an event once.
    try {
      const kept = ((await $.store.get(DENIALS_KEY)) as never[] | undefined) ?? []
      await update($, { plugin: 'session', key: 'guard' } as const, () => ({ denials: kept }))
    } catch {}
    // Each on its own: a name the engine refuses (a built-in took it, as /recap did on 2.1.292) must not drop the rest.
    for (const c of [
      { name: 'memo', description: 'Pin notes the model reads in every conversation of this project' },
      { name: 'session-denials', description: 'Calls the guard or the permission rules denied this session' },
      { name: 'smart-compact', description: 'Deprecated: the built-in auto-compact covers it; /autocompact <size> sets the point' },
      { name: 'auto-clear', description: 'Threshold auto-clear: /auto-clear on|off|<percent>|status|log; hands off, then starts a fresh conversation' },
      { name: 'handoff', description: 'Recap this session now and keep it for the next start; /handoff <session> also sends it there' },
      { name: 'last-recap', description: "Print this project's last recap (from /handoff)" },
      { name: 'lessons', description: 'Corrections collected from recaps; /lessons clear empties them' },
      { name: 'task', description: 'Time a task: /task <name> starts, /task done stops, /task log shows today' },
      { name: 'reap', description: "Stop this session's unfinished agents and claude -p children (asks first)" },
      { name: 'reap-list', description: 'Leftover teams processes and worktrees; Reap stops the finished ones and removes the merged or finished ones (asks first)' },
      { name: 'board', description: 'Open sessions: branch, context %, cost, task, harness/graph/teams runs; tabs for recap, lessons, today' },
    ]) {
      try {
        await $.command.register(c)
      } catch {}
    }
    await heartbeat($)
    try {
      // Offered once: never this session's own recap (a /handoff just wrote it), never one dismissed.
      const root = await $.session.root()
      const r = (await $.store.get(recapKey(root))) as Recap | undefined
      const seen = ((await $.store.get(recapSeenKey(root)).catch(() => undefined)) as number | undefined) ?? 0
      const own = r?.sessionId === (await $.session.id())
      const fresh = isFresh(r, (await $.clock.now()) as number) && !own && r!.ts > seen ? { ts: r!.ts } : null
      await update($, recapAtom, () => fresh)
    } catch {
      await update($, recapAtom, () => null)
    }
    if (await runningTask($)) {
      await paintTask($)
      void tick($).catch(() => {})
    }
    // First start of the session: defaults. A later start (hot reload) keeps what is there.
    await update($, tab, t => t ?? 'retro')
    await update($, band, b => b ?? false)
    try {
      const stored = (await $.store.get(LAST_KEY)) as Summary | undefined
      // Shown once: the key goes as soon as it is read; lastAtom keeps it for /session retro.
      if (stored !== undefined) {
        await update($, lastAtom, () => stored)
        await update($, band, () => true)
        await $.store.delete(LAST_KEY)
      } else {
        await update($, band, () => false)
      }
    } catch {
      await update($, band, () => false)
    }
    await $.command.register({
      name: 'session',
      description: 'What this session left behind: files, commits, denied calls; stray claude -p children',
    })
    return next(e)
  }).catch(($, e, next) => next(e))

  // Every tool call: stamp it for step timing, record edits and commits, count a deny from beneath.
  on('tool.call', async ($, e, next) => {
    let at = 0
    try {
      at = (await $.clock.now()) as number
    } catch {}
    const result = await next(e)
    const r = result as { deny?: string; isError?: boolean; result?: { stdout?: string } }
    await track($, l => {
      let out = at > 0 ? addStep(l, at) : l
      if (r.deny !== undefined) return addDeny(out, e.tool, String(r.deny))
      if (e.tool === 'Edit' || e.tool === 'Write') out = addFile(out, e.file_path)
      else if (e.tool === 'NotebookEdit') out = addFile(out, e.notebook_path)
      else if (e.tool === 'Bash') out = addCommit(out, e.command, r.result?.stdout ?? '', !r.isError)
      return out
    })
    // A push to main that went through: the other sessions of this repo hear of it.
    if (e.tool === 'Bash' && r.deny === undefined && !r.isError && /\bgit\b[^\n]*\bpush\b/.test(e.command)) {
      try {
        if ((await $.session.surfaces()).length > 0 && pushesMain(e.command, await gitOut($, ['rev-parse', '--abbrev-ref', 'HEAD']))) await tellMainMoved($)
      } catch {}
    }
    return result
  }).catch(($, e, next) => next(e))

  // Registered after the ledger, so the ledger wraps the guard and counts its denials too.
  registerGuard(on, options)
  registerMemo(on, options)
  registerCompact(on)
  registerAutoClear(on, options)
  registerHint(on, options)
  registerAgents(on, options)
  registerStatusLine(on, options)

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      await track($, endTurn)
      if ((await $.session.surfaces()).length > 0) {
        await refreshStats($)
        await pollOrphans($)
        // Count of claude -p children below this session, as of this turn end.
        const n = (await read($, orphansAtom)).length
        const usage = await $.session.usage().catch(() => undefined)
        const cost = costText(usage?.cost?.usd, usage?.rateLimits ?? [])
        $.ui.status(statusLine({ agents: aliveCount(await $.agent.list().catch(() => [])), orphans: n, cost, task: taskStatus(await runningTask($), (await $.clock.now()) as number) }))
        await heartbeat($)
        const budget = Number(options.cost_budget_usd ?? 0)
        if (budget > 0 && !isBudgetToasted && (usage?.cost?.usd ?? 0) >= budget) {
          isBudgetToasted = true
          $.ui.toast(`session cost $${usage!.cost!.usd.toFixed(2)} reached the $${budget} budget`)
        }
      }
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'task' }, async ($, e) => {
    const cmd = parseTask(e.args)
    const now = (await $.clock.now()) as number
    const t = await runningTask($)
    if (cmd.op === 'show') return { text: t ? taskStatus(t, now) : 'No task running. /task <name> starts one.' }
    if (cmd.op === 'log') {
      if ((await $.session.surfaces()).length > 0) {
        await openBoard($, 'today')
        return { text: 'Today opened on the board.' }
      }
      const log = ((await $.store.get(TASK_LOG_KEY)) as Done[] | undefined) ?? []
      const lines = todayLines(log, dayOf(now))
      return { text: lines.length > 0 ? lines.join('\n') : 'No finished task today.' }
    }
    let text = ''
    if (t) {
      const log = ((await $.store.get(TASK_LOG_KEY)) as Done[] | undefined) ?? []
      await $.store.set(TASK_LOG_KEY, appendLog(log, { name: t.name, ms: now - t.start, day: dayOf(t.start) }))
      await $.store.delete(TASK_KEY)
      text = `done: ${taskStatus(t, now).slice(2)}`
    }
    if (cmd.op === 'start') {
      await $.store.set(TASK_KEY, { name: cmd.name, start: now })
      text = [text, `started: ${cmd.name}`].filter(Boolean).join(' · ')
      void tick($).catch(() => {})
    }
    await paintTask($)
    return { text: text || 'No task running.' }
  }).catch(($, e, next) => next(e))

  // /board [recap|lessons|today]: the pane interactive; headless, the rows as text.
  on('command.run', { command: 'board' }, async ($, e) => {
    const arg = e.args.trim()
    const to: BoardTab = arg === 'recap' || arg === 'lessons' || arg === 'today' || arg === 'worktrees' || arg === 'clears' ? arg : 'sessions'
    if ((await $.session.surfaces()).length > 0) {
      // bare /board on an open board closes it
      if (!arg && (await $.ui.panes()).some((p: { id: string }) => p.id === BOARD_PANE)) {
        await $.ui.close({ id: BOARD_PANE })
        return { text: 'Board closed.' }
      }
      await openBoard($, to)
      return { text: 'Board opened.' }
    }
    const me = String(await $.session.id())
    const now = (await $.clock.now()) as number
    const rows = liveRows(await allRows($), now, me)
    return { text: rows.length > 0 ? rows.map(r => rowText(r, now, me)).join('\n') : 'No session has written a row yet.' }
  }).catch(($, e, next) => next(e))

  // The pane opens only from its command.
  on('command.run', { command: 'session' }, async ($, e) => {
    if ((await $.session.surfaces()).length === 0) return { text: '/session opens a pane in interactive sessions only.' }
    if (e.args.trim() === 'retro') await update($, tab, () => 'retro')
    await openPane($)
    return { text: 'Session pane opened.' }
  }).catch(($, e, next) => next(e))

  // Save the summary, then reset in place: /clear ends a session with no new session.start.
  // No UI here and no git or ps: the terminal may be gone and the time is short. Headless runs too.
  on('session.end', async ($, e, next) => {
    try {
      await $.store.delete(rowKey(String(await $.session.id())))
    } catch {}
    try {
      const l = await read($, ledger)
      if (!isEmpty(l)) {
        if (leftSomething(l)) {
          const day = new Date((await $.clock.now()) as number).toISOString().slice(0, 10)
          await $.store.set(LAST_KEY, summarize(l, day))
        }
        await update($, ledger, () => emptyLedger())
        await update($, statsAtom, () => ({}))
      }
    } catch {}
    return next(e)
  }).catch(($, e, next) => next(e))

  // One row above the prompt on the first start after a session that left something.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    // start_band (default off): which of the two start rows the person asked for
    const show = String(options.start_band ?? 'off')
    const last = (show === 'retro' || show === 'both') && (await read($, band)) ? await read($, lastAtom) : null
    const recap = show === 'recap' || show === 'both' ? await read($, recapAtom) : null
    if (!last && !recap) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const now = (await $.clock.now()) as number
    return (
      <Box flexDirection="column">
        {recap && (
          <Box borderStyle="round" borderDimColor paddingX={1} gap={1}>
            <Box flexShrink={1}>
              <Text wrap="truncate-end">{`last recap of this project, ${fmtAgo(now - recap.ts)}`}</Text>
            </Box>
            <Box flexShrink={0} gap={1}>
              <Button key="recap" label="Recap" onPress={async () => { await dismissRecap($, recap.ts); await openBoard($, 'recap') }} />
              <Button key="recap-dismiss" label="dismiss" onPress={() => dismissRecap($, recap.ts)} />
            </Box>
          </Box>
        )}
        {last && (
        <Box borderStyle="round" borderDimColor paddingX={1} gap={1}>
          {last.commits > 0 && <Text color="success">✔</Text>}
          {last.denied > 0 && <Text color="error">✘</Text>}
          <Box flexShrink={1}>
            <Text wrap="truncate-end">
              {`last session: ${last.files} files, ${last.commits} commits, ${last.denied} denied, longest gap ${fmtMs(last.longestMs)}`}
            </Text>
          </Box>
          <Box flexShrink={0} gap={1}>
            <Button
              key="retro"
              label="Retro"
              onPress={async () => {
                await update($, tab, () => 'retro')
                await openPane($)
              }}
            />
            <Button
              key="dismiss"
              label="dismiss"
              onPress={async () => {
                await update($, band, () => false)
                await update($, lastAtom, () => null)
                try {
                  await $.store.delete(LAST_KEY)
                } catch {}
              }}
            />
          </Box>
        </Box>
        )}
        {await next(e)}
      </Box>
    )
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Button, Text } = ui
    const section = (key: string, children: unknown) => (
      <Box key={key} flexDirection="column" borderStyle="single" borderDimColor paddingX={1}>{children}</Box>
    )
    const current = await read($, tab)
    const header = (
      <Box borderStyle="round" borderColor="claude" gap={1}>
        <Text key="title" bold>session</Text>
        <Button
          key="tab-retro"
          label="Retro [1]"
          hotkey="1"
          variant={current === 'retro' ? 'primary' : undefined}
          onPress={() => update($, tab, () => 'retro')}
        />
        <Button
          key="tab-orphans"
          label="Orphans [2]"
          hotkey="2"
          variant={current === 'orphans' ? 'primary' : undefined}
          onPress={() => update($, tab, () => 'orphans')}
        />
      </Box>
    )
    if (current === 'orphans') {
      if (await isWindows($)) {
        return (
          <Box flexDirection="column">
            {header}
            {section('off', <Text dimColor>process list is off on Windows</Text>)}
            <Text dimColor>background shells and subagents: see /tasks</Text>
          </Box>
        )
      }
      const rows = await read($, orphansAtom)
      const now = (await $.clock.now()) as number
      const pidW = Math.max(1, ...rows.map(r => String(r.pid).length))
      const ageW = Math.max(1, ...rows.map(r => fmtAge(r.start, now).length))
      return (
        <Box flexDirection="column">
          {header}
          {section('orphans', (
            <Box flexDirection="column">
              <Text bold color="claude">{`claude -p children (${rows.length})`}</Text>
              {rows.length === 0 && <Text dimColor>○ none</Text>}
              {rows.map(r => (
                <Box key={`o-${r.pid}`} gap={1}>
                  <Text color="warning">●</Text>
                  <Box flexShrink={0} width={pidW}><Text>{String(r.pid)}</Text></Box>
                  <Box flexShrink={1}><Text wrap="truncate-end">{r.cmd}</Text></Box>
                  <Box flexShrink={0} width={ageW}><Text dimColor>{fmtAge(r.start, now)}</Text></Box>
                  <Button key={`stop-${r.pid}`} label="stop" onPress={() => stopOrphan($, r)} />
                </Box>
              ))}
            </Box>
          ))}
          <Text dimColor>background shells and subagents: see /tasks</Text>
        </Box>
      )
    }
    const l = await read($, ledger)
    const stats = await read($, statsAtom)
    const last = await read($, lastAtom)
    // the round summary card, tinted: a denied call warns, a commit is a good round, an empty one is dim
    const toneOf = (denied: number, commits: number) => (denied > 0 ? 'warning' : commits > 0 ? 'success' : 'inactive')
    const card = (tone: string, lines: unknown[]) => (
      <Box key="card" flexDirection="column" borderStyle="round" borderColor={tone} borderDimColor={tone === 'inactive'} paddingX={1}>{lines}</Box>
    )
    // Nothing yet this session: show what the previous one left, as `/session retro` promises.
    if (isEmpty(l) && last) {
      return (
        <Box flexDirection="column">
          {header}
          {card(toneOf(last.denied, last.commits), [
            <Text key="day" bold color="claude">{`last session  ${last.day}`}</Text>,
            <Text key="sum">{`${last.commits} commits · ${last.denied} denied · longest gap ${fmtMs(last.longestMs)}`}</Text>,
          ])}
          {section('files', (
            <Box flexDirection="column">
              <Text bold color="claude">{`files (${last.files})`}</Text>
              {last.fileList.map(f => <Text key={`f-${f}`} wrap="truncate-start">{`· ${f}`}</Text>)}
            </Box>
          ))}
        </Box>
      )
    }
    const model = retroModel(stats, l.files, l.steps)
    const hasStats = l.files.some(f => statOf(stats, f))
    const add = model.churn.reduce((n, c) => n + c.add, 0)
    const del = model.churn.reduce((n, c) => n + c.del, 0)
    const top = Math.max(1, ...model.churn.map(c => c.add + c.del))
    const CHURN_W = 10
    const cellsOf = (n: number) => (n > 0 ? Math.max(1, Math.round((n / top) * CHURN_W)) : 0)
    const CARD_ROWS = 4 // two lines and the border
    const chart = l.files.length > 0 && hasStats
      ? chartOf(e, ui, HEAD_ROWS + CARD_ROWS, () => retroSvg(model, { say }), cols => retroRaster(model, cols))
      : null
    return (
      <Box flexDirection="column">
        {header}
        {card(toneOf(l.denied.length, l.commits.length), [
          <Text key="sum" bold>{`${l.files.length} files${hasStats ? `  +${add} -${del}` : ''} · ${l.commits.length} commits · ${l.denied.length} denied`}</Text>,
          <Text key="gap" color="claude">{`longest gap  ${fmtMs(stepSpan(l.steps))}${model.gaps.length > 0 ? `  ${sparkGlyphs(model.gaps, 30)}` : ''}`}</Text>,
        ])}
        {chart}
        {section('files', (
          <Box flexDirection="column">
            <Text bold color="claude">{`files (${l.files.length})`}</Text>
            {l.files.length === 0 && <Text dimColor>○ none</Text>}
            {model.churn.map(c => (
              <Box key={`f-${c.file}`} gap={1}>
                <Box flexShrink={1}><Text wrap="truncate-start">{`· ${c.file}${statOf(stats, c.file) ? `  ${statOf(stats, c.file)}` : ''}`}</Text></Box>
                {statOf(stats, c.file) !== undefined && (
                  <Box flexShrink={0}>
                    <Text color="success">{'█'.repeat(cellsOf(c.add))}</Text>
                    <Text color="error">{'█'.repeat(cellsOf(c.del))}</Text>
                  </Box>
                )}
              </Box>
            ))}
          </Box>
        ))}
        {section('commits', (
          <Box flexDirection="column">
            <Text bold color="claude">{`commits (${l.commits.length})`}</Text>
            {l.commits.length === 0 && <Text dimColor>○ none</Text>}
            {l.commits.map(c => (
              <Box key={`c-${c.hash}`} gap={1}>
                <Text color="success">✔</Text>
                <Text wrap="truncate-end">{`${c.hash} ${c.subject}`}</Text>
              </Box>
            ))}
          </Box>
        ))}
        {section('denied', (
          <Box flexDirection="column">
            <Text bold color="claude">{`denied (${l.denied.length})`}</Text>
            {l.denied.length === 0 && <Text dimColor>○ none</Text>}
            {l.denied.map((d, i) => (
              <Box key={`d-${i}`} gap={1}>
                <Text color="error">✘</Text>
                <Text wrap="truncate-end">{`${d.tool}  ${d.reason}`}</Text>
              </Box>
            ))}
          </Box>
        ))}
      </Box>
    )
  }).catch(($, e, next) => next(e))

  // The board: sessions, and the 0.3.0 views (recap, lessons, today) as tabs.
  on('ui.render', { component: 'Pane', requestId: BOARD_PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Button, Text } = ui
    const section = (key: string, children: unknown) => (
      <Box key={key} flexDirection="column" borderStyle="single" borderDimColor paddingX={1}>{children}</Box>
    )
    const current = await read($, boardTab)
    const now = (await $.clock.now()) as number
    const tabs: [BoardTab, string, string][] = [['sessions', 'Sessions', '1'], ['recap', 'Recap', '2'], ['lessons', 'Lessons', '3'], ['today', 'Today', '4'], ['worktrees', 'Worktrees', '5'], ['clears', 'Clears', '6']]
    const tr = tabRow(tabs, current, Number(e.props.bodyColumns) || 999, current === 'sessions' || current === 'worktrees')
    const header = (
      <Box borderStyle="round" borderColor="claude" gap={tr.gap}>
        {tr.title && <Text key="title" bold>board</Text>}
        {tabs.map(([id, , key], i) => (
          <Button
            key={`tab-${id}`}
            label={tr.labels[i]!}
            hotkey={key}
            variant={current === id ? 'primary' : undefined}
            onPress={async () => {
              await update($, boardTab, () => id)
              if (id === 'sessions') await refreshBoard($)
              if (id === 'worktrees') await refreshWorktrees($)
            }}
          />
        ))}
        {current === 'sessions' && <Button key="refresh" label={tr.refresh} hotkey="r" onPress={() => refreshBoard($)} />}
        {current === 'worktrees' && <Button key="refresh-wt" label={tr.refresh} hotkey="r" onPress={() => refreshWorktrees($)} />}
        <Button key="close" role="dismiss" label={tr.close} hotkey="q" onPress={() => $.ui.close({ id: BOARD_PANE })} />
      </Box>
    )
    const root = String(await $.session.root())

    if (current === 'recap') {
      const r = (await $.store.get(recapKey(root)).catch(() => undefined)) as Recap | undefined
      return (
        <Box flexDirection="column">
          {header}
          {isFresh(r, now) ? (
            section('recap', (
              <Box flexDirection="column">
                <Text bold color="claude">{`recap, ${fmtAgo(now - r.ts)}`}</Text>
                <Text>{r.text}</Text>
              </Box>
            ))
          ) : (
            section('recap', <Text dimColor>○ no recap for this project in the last 7 days; /handoff makes one</Text>)
          )}
        </Box>
      )
    }

    if (current === 'lessons') {
      const kept = ((await $.store.get(lessonsKey(root)).catch(() => undefined)) as string[] | undefined) ?? []
      return (
        <Box flexDirection="column">
          {header}
          {section('lessons', (
            <Box flexDirection="column">
              <Text bold color="claude">{`lessons (${kept.length})`}</Text>
              {kept.length === 0 && <Text dimColor>○ none yet: they come from each recap's Corrections</Text>}
              {kept.map((l, i) => <Text key={`l-${i}`}>{`${i + 1}. ${l}`}</Text>)}
            </Box>
          ))}
          {kept.length > 0 && <Text dimColor>worth keeping? move it to CLAUDE.md · /lessons clear empties the list</Text>}
        </Box>
      )
    }

    if (current === 'today') {
      const log = ((await $.store.get(TASK_LOG_KEY).catch(() => undefined)) as Done[] | undefined) ?? []
      const lines = todayLines(log, dayOf(now))
      const t = await runningTask($)
      const model = todayModel(log, dayOf(now))
      const top = Math.max(1, ...model.rows.map(r => r.ms))
      const chart = model.rows.length > 0 ? chartOf(e, ui, HEAD_ROWS + 2, () => todaySvg(model, { say }), cols => todayRaster(model, cols)) : null
      return (
        <Box flexDirection="column">
          {header}
          {t && <Text color="claude">{taskStatus(t, now)}</Text>}
          {chart}
          {section('today', (
            <Box flexDirection="column">
              <Text bold color="claude">finished today</Text>
              {lines.length === 0 && <Text dimColor>○ none</Text>}
              {lines.map((l, i) => {
                const r = model.rows[i]
                return r === undefined ? (
                  <Text key={`t-${i}`} dimColor>{l}</Text>
                ) : (
                  <Box key={`t-${i}`} gap={1}>
                    <Box flexShrink={1}><Text wrap="truncate-end">{l}</Text></Box>
                    <Box flexShrink={0}><Text color="claude">{barText(r.ms, top, 12)}</Text></Box>
                  </Box>
                )
              })}
            </Box>
          ))}
        </Box>
      )
    }

    if (current === 'clears') {
      const log = asLog(await $.store.get(LOG_KEY).catch(() => undefined)).slice(-LOG_SHOWN).reverse()
      const hold = (await $.store.get(holdKey(String(await $.session.id()))).catch(() => undefined)) as Hold | undefined
      const lines = log.map(l => clearLine(l, now))
      const w = (k: 'age' | 'pct' | 'what' | 'ctx') => Math.max(...lines.map(l => l[k].length))
      // the token figures give way first: shown only when every row has room (section border 4, icon 1, gaps 4, 'ctx ' 4)
      const showCtx = lines.length > 0 && (Number(e.props.bodyColumns) || 999) >= 13 + w('age') + w('pct') + w('what') + w('ctx')
      return (
        <Box flexDirection="column">
          {header}
          {section('clears', (
            <Box flexDirection="column">
              <Text bold color="claude">{`clears (${log.length})`}</Text>
              {lines.length === 0 && <Text dimColor>○ no checks logged yet: /auto-clear on arms it</Text>}
              {lines.map((l, i) => (
                <Box key={`c-${log[i]!.id}`} gap={1}>
                  <Box flexShrink={0}><Text color={l.tone}>{l.icon}</Text></Box>
                  <Box flexShrink={0} width={w('age')}><Text dimColor>{l.age}</Text></Box>
                  <Box flexShrink={0} width={w('pct')}><Text>{l.pct}</Text></Box>
                  <Box flexShrink={1} width={w('what')}><Text color={l.tone === 'inactive' ? undefined : l.tone} dimColor={l.tone === 'inactive'} wrap="truncate-end">{l.what}</Text></Box>
                  {showCtx && l.ctx !== '' && <Box flexShrink={0}><Text dimColor>{`ctx ${l.ctx}`}</Text></Box>}
                </Box>
              ))}
              {hold && <Text color="warning" wrap="truncate-end">{`⏸ ${holdHead(hold)}`}</Text>}
              {hold && <Text dimColor wrap="truncate-end">{'  /auto-clear shows how it releases'}</Text>}
            </Box>
          ))}
        </Box>
      )
    }

    if (current === 'worktrees') {
      const wts = await read($, boardWorktrees)
      return (
        <Box flexDirection="column">
          {header}
          {section('worktrees', (
          <Box flexDirection="column">
          <Text bold color="claude">{`worktrees (${wts.length})`}</Text>
          {wts.length === 0 && <Text dimColor>○ none</Text>}
          {wts.map(w => {
            const why = wtReason(w)
            return (
              <Box key={`w-${w.path}`} flexDirection="column" marginBottom={1}>
                <Box gap={1}>
                  <Text color={why === '' ? 'success' : 'inactive'}>{why === '' ? '●' : '○'}</Text>
                  <Box flexShrink={1}><Text wrap="truncate-end">{wtText(w, now)}</Text></Box>
                  {why === '' ? (
                    <Button key={`clean-${w.path}`} label="Clean" onPress={() => cleanWorktree($, w)} />
                  ) : (
                    <Box flexShrink={0}><Text dimColor>{why}</Text></Box>
                  )}
                </Box>
                <Text dimColor wrap="truncate-start">{`  ${w.path}`}</Text>
              </Box>
            )
          })}
          </Box>
          ))}
        </Box>
      )
    }

    const rows = await read($, boardRows)
    const me = String(await $.session.id())
    const TINT: Record<string, string> = { running: 'claude', finished: 'success', failed: 'error' }
    const smodel = sessionsModel(rows)
    const schart = rows.length > 0 ? chartOf(e, ui, HEAD_ROWS + 2, () => sessionsSvg(smodel, { say }), cols => sessionsRaster(smodel, cols)) : null
    return (
      <Box flexDirection="column">
        {header}
        {schart}
        {section('sessions', (
        <Box flexDirection="column">
        <Text bold color="claude">{`sessions (${rows.length})`}</Text>
        {rows.length === 0 && <Text dimColor>○ none</Text>}
        {rows.map(r => {
          const isIdle = now - r.ts > IDLE_MS
          const live = (['harness', 'graph', 'teams'] as const).filter(k => r.runs[k]?.live)
          return (
            <Box key={`s-${r.sessionId}`} flexDirection="column" marginBottom={1}>
              <Box gap={1}>
                <Text color={r.sessionId === me ? 'claude' : undefined} bold={r.sessionId === me}>{r.sessionId === me ? '● this' : `○ ${shortId(r.sessionId)}`}</Text>
                <Box flexShrink={1}><Text wrap="truncate-end">{r.branch || '?'}</Text></Box>
                <Box flexShrink={0}><Text color={levelTone(r.percent)}>{barText(r.percent, 100, 8)}</Text></Box>
                <Box flexShrink={0} width={4}><Text>{`${r.percent}%`}</Text></Box>
                <Box flexShrink={0}><Text>{`$${r.usd.toFixed(2)}`}</Text></Box>
                {r.task !== '' && <Box flexShrink={0}><Text>{`⏱ ${r.task}`}</Text></Box>}
                {isIdle && <Text dimColor>{`idle ${fmtAgo(now - r.ts)}`}</Text>}
              </Box>
              <Box gap={2} paddingLeft={2}>
                {(['harness', 'graph', 'teams'] as const).map(k => (
                  <Box key={`${r.sessionId}-${k}`} gap={1}>
                    <Text color={r.runs[k] ? TINT[r.runs[k]!.state] : undefined} dimColor={!r.runs[k]}>
                      {`${k} ${cellText(r.runs[k])}`}
                    </Text>
                    {r.runs[k] && r.runs[k]!.total > 0 && <Text color={TINT[r.runs[k]!.state]}>{barText(r.runs[k]!.done, r.runs[k]!.total, 4)}</Text>}
                  </Box>
                ))}
              </Box>
              {live.length > 0 && <Text dimColor>{`  detail: ${live.map(k => DETAIL[k]).join(', ')}${r.sessionId === me ? '' : ' (in that session)'}`}</Text>}
              <Text dimColor wrap="truncate-start">{`  ${r.root}`}</Text>
            </Box>
          )
        })}
        </Box>
        ))}
      </Box>
    )
  }).catch(($, e, next) => next(e))
}
