// The board: one row per live interactive session, written by that session, read by every session.
// The rows live in $.store, shared live across concurrent sessions (spike 2026-10-10). Pure.

export type RunState = 'running' | 'stalled' | 'blocked' | 'finished' | 'failed'
export type Cell = { state: RunState; done: number; total: number; live: boolean }
export type Runs = { harness?: Cell; graph?: Cell; teams?: Cell }

export type BoardRow = {
  sessionId: string
  root: string
  branch: string
  repo: string
  percent: number
  usd: number
  task: string
  runs: Runs
  ts: number
}

export type BoardTab = 'sessions' | 'recap' | 'lessons' | 'today' | 'worktrees' | 'clears'

// One auto-clear log entry as a board row: icon and colour tell the outcome, the columns follow.
export type ClearLine = { icon: string; tone: 'success' | 'error' | 'inactive' | 'warning'; age: string; pct: string; what: string; ctx: string }
export function clearLine(
  e: { ts: number; percent: number; threshold: number; decision: string; outcome: string; tokensBefore?: number; tokensAfter?: number },
  now: number,
): ClearLine {
  const s = Math.max(0, Math.round((now - e.ts) / 1000))
  const age = s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`
  const held = e.outcome === 'skipped:floor' || e.outcome === 'skipped:latched' || e.outcome.startsWith('deferred:')
  const ok = e.outcome === 'cleared'
  const failed = e.decision === 'clear' && !ok && !held && e.outcome !== 'pending'
  return {
    icon: ok ? '✓' : failed ? '✗' : held ? '⏸' : '·',
    tone: ok ? 'success' : failed ? 'error' : held ? 'warning' : 'inactive',
    age,
    pct: `${e.percent}% vs ${e.threshold}%`,
    // `clear → ` says nothing the outcome does not, and a narrow pane has no room for it
    what: e.decision === e.outcome || e.decision === 'clear' ? e.outcome : `${e.decision} → ${e.outcome}`,
    ctx: e.tokensBefore !== undefined ? `${short(e.tokensBefore)} → ${e.tokensAfter !== undefined ? short(e.tokensAfter) : '?'}` : '',
  }
}

const short = (n: number) => (n < 1000 ? `${n}` : `${Math.round(n / 1000)}k`)

// The tab row, fitted to the pane's body width. A Button draws as `[ label ]` (4 more glyphs), the row sits in a
// border (2) with a gap between cells. Four steps, first that fits: full labels; the open tab alone full;
// no title and `q`/`r` keys; no gap and the open tab by name only; bare numbers. The last is the floor and always keeps all six tabs.
export type TabRow = { title: boolean; gap: number; labels: string[]; refresh: string; close: string }
export function tabRow(tabs: readonly (readonly [string, string, string])[], current: string, cols: number, withRefresh: boolean): TabRow {
  const steps: TabRow[] = [
    { title: true, gap: 1, labels: tabs.map(([, n, k]) => `${n} [${k}]`), refresh: 'refresh [r]', close: 'close [q]' },
    { title: true, gap: 1, labels: tabs.map(([id, n, k]) => (id === current ? `${n} [${k}]` : k)), refresh: 'refresh [r]', close: 'close [q]' },
    { title: false, gap: 1, labels: tabs.map(([id, n, k]) => (id === current ? `${n} [${k}]` : k)), refresh: 'r', close: 'q' },
    { title: false, gap: 0, labels: tabs.map(([id, n, k]) => (id === current ? n : k)), refresh: 'r', close: 'q' },
    { title: false, gap: 0, labels: tabs.map(([, , k]) => k), refresh: 'r', close: 'q' },
  ]
  const width = (s: TabRow) => {
    const buttons = [...s.labels, ...(withRefresh ? [s.refresh] : []), s.close]
    const cells = buttons.length + (s.title ? 1 : 0)
    return buttons.reduce((n, l) => n + l.length + 4, s.title ? 5 : 0) + s.gap * (cells - 1) + 2
  }
  return steps.find(s => width(s) <= cols) ?? steps[steps.length - 1]!
}

export const BOARD_PANE = 'board'
// Esc closes it while it has the keys; focus asks for them so [q] and the tab keys work at once.
export const BOARD_OPEN = { id: BOARD_PANE, title: 'Board', focus: true, closeOnEscape: true } as const
export const ROW_PREFIX = 'board.session:'
export const rowKey = (sessionId: string) => `${ROW_PREFIX}${sessionId}`
export const ROW_MAX_AGE_MS = 24 * 60 * 60 * 1000
export const IDLE_MS = 30 * 60 * 1000
// harness/hooks/mod.tsx and graph/hooks/mod.tsx LIVE_MS
export const LIVE_MS = 2 * 60 * 60 * 1000
export const PEER_MS = 30 * 60 * 1000
export const SEND_GAP_MS = 2 * 60 * 1000

// This session first, then the newest; rows past a day are left out (and deleted by the reader).
export function liveRows(rows: readonly BoardRow[], now: number, me: string): BoardRow[] {
  return rows
    .filter(r => now - r.ts < ROW_MAX_AGE_MS)
    .sort((a, b) => (a.sessionId === me ? -1 : b.sessionId === me ? 1 : b.ts - a.ts))
}

// Other sessions of the same repo seen in the last 30 min: who hears that main moved.
export const peersOf = (rows: readonly BoardRow[], me: BoardRow, now: number) =>
  rows.filter(r => r.sessionId !== me.sessionId && r.repo !== '' && r.repo === me.repo && now - r.ts < PEER_MS)

// Copied from graph/hooks/mod.tsx (settled, unmet, readyOf, runState = graph.mjs); copies may drift,
// so change one and diff the other. Read the same way for graph and teams broker runs.
type Node = { node_id: string; stage: string; state: string; deps: string[]; after?: string[]; final?: boolean }
type Run = { nodes?: Node[]; routing_blocked?: boolean }

const settled = (n: Node) =>
  n.state === 'done' || n.state === 'skipped' || n.state === 'unreachable' || (n.state === 'failed' && n.final === true)

function unmet(nodes: Node[], n: Node): string[] {
  const get = (id: string) => nodes.find(x => x.node_id === id)
  const data = n.deps.filter(d => get(d)?.state !== 'done')
  const order = (n.after ?? []).filter(d => {
    const dep = get(d)
    return !dep || !settled(dep)
  })
  const live =
    n.stage === 'report' && data.length === 0 && order.length === 0
      ? nodes.filter(x => x !== n && x.stage !== 'report' && (x.state === 'running' || (x.state === 'pending' && unmet(nodes, x).length === 0)))
      : []
  return [...data, ...order, ...live.map(x => x.node_id)]
}

function runState(run: Run & { nodes: Node[] }): 'running' | 'blocked' | 'complete' {
  if (run.nodes.some(n => n.stage === 'report' && n.state === 'done')) return 'complete'
  const isRunning = run.nodes.some(n => n.state === 'running')
  if (run.routing_blocked && !isRunning) return 'blocked'
  const ready = run.nodes.filter(n => n.state === 'pending' && unmet(run.nodes, n).length === 0)
  return ready.length === 0 && !isRunning ? 'blocked' : 'running'
}

// graph's pane: live = touched within 2 h and not complete; an old unfinished run reads stalled.
export function brokerCell(run: Run, mtimeMs: number, now: number): Cell | undefined {
  if (!Array.isArray(run.nodes)) return undefined
  const s = runState(run as Run & { nodes: Node[] })
  const live = s !== 'complete' && now - mtimeMs <= LIVE_MS
  const state: RunState = s === 'complete' ? 'finished' : !live ? 'stalled' : s
  return { state, done: run.nodes.filter(n => n.state === 'done').length, total: run.nodes.length, live: state === 'running' }
}

// harness/hooks/mod.tsx scanRun(): finished when 05-report.md exists, live when touched within 2 h.
export function harnessCell(r: { finished: boolean; time: number; done: number; total: number }, now: number): Cell {
  const live = !r.finished && now - r.time < LIVE_MS
  return { state: r.finished ? 'finished' : live ? 'running' : 'stalled', done: r.done, total: r.total, live }
}

// The marks of draw.tsx: ● running, ✔ finished, ✘ failed, ○ otherwise.
const MARK: Record<RunState, string> = { running: '●', finished: '✔', failed: '✘', stalled: '○', blocked: '○' }
export const cellText = (c: Cell | undefined) =>
  c === undefined ? '–' : `${MARK[c.state]} ${c.state}${c.total > 0 ? ` ${c.done}/${c.total}` : ''}`

// The command that shows a run's detail, in the session that runs it.
export const DETAIL: Record<keyof Runs, string> = { harness: '/harness-status', graph: '/graph-status', teams: '/teams-status' }

export const shortId = (id: string) => id.replace(/^session_/, '').slice(0, 8)

export function rowText(r: BoardRow, now: number, me: string): string {
  const who = `${r.sessionId === me ? '*' : ' '} ${shortId(r.sessionId)}`
  const idle = now - r.ts > IDLE_MS ? ' (idle)' : ''
  const runs = (['harness', 'graph', 'teams'] as const).map(k => `${k} ${cellText(r.runs[k])}`).join(' · ')
  return `${who} ${r.branch || '?'} ${r.percent}% $${r.usd.toFixed(2)}${r.task ? ` ⏱ ${r.task}` : ''}${idle} | ${runs}`
}

// A Bash command that pushes to main: `git push origin main`, `… HEAD:main`, `… x:main`, or a bare push on main.
export function pushesMain(command: string, branch: string): boolean {
  for (const part of command.split(/&&|\|\||;|\n/)) {
    const words = part.trim().split(/\s+/)
    // `git push …` or `git -C <dir> push …`: git is the command, push its subcommand
    if (words[0] !== 'git') continue
    const at = words[1] === '-C' ? (words[3] === 'push' ? 3 : -1) : words[1] === 'push' ? 1 : -1
    if (at < 0) continue
    const args = words.slice(at + 1).filter(w => !w.startsWith('-'))
    if (args.some(a => a === 'main' || a.endsWith(':main') || a.endsWith(':refs/heads/main'))) return true
    if (args.length <= 1 && branch === 'main') return true
  }
  return false
}

export const mainMovedText = (sha: string, subject: string, from: string) =>
  `main moved to ${sha} (pushed by session ${from}): ${subject}. Fetch before editing or bumping versions.`

// ---- the Worktrees tab: facts per `git worktree list --porcelain` entry, and when Clean is offered ----

export type Worktree = { path: string; head: string; branch: string }
export type WtRow = Worktree & {
  isMain: boolean
  exists: boolean
  // -1: `git status` failed
  uncommitted: number
  merged: boolean
  // ms timestamp of the last commit, 0 when unknown
  lastCommitMs: number
  inUse: boolean
}

// Blocks separated by a blank line: `worktree <path>`, `HEAD <sha>`, `branch refs/heads/<name>` or `detached`.
export function parseWorktrees(porcelain: string): Worktree[] {
  const out: Worktree[] = []
  for (const block of porcelain.split(/\n\s*\n/)) {
    let path = ''
    let head = ''
    let branch = ''
    for (const line of block.split('\n')) {
      if (line.startsWith('worktree ')) path = line.slice('worktree '.length).trim()
      else if (line.startsWith('HEAD ')) head = line.slice('HEAD '.length).trim()
      else if (line.startsWith('branch ')) branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '')
    }
    if (path !== '') out.push({ path, head, branch })
  }
  return out
}

// An open board session whose folder is the worktree or inside it.
export const isInUse = (path: string, roots: readonly string[]) =>
  roots.some(r => r === path || r.startsWith(path.endsWith('/') ? path : `${path}/`))

// Why a row cannot be cleaned, or '' when it can: not the main checkout, path exists, merged, 0 uncommitted, not in use.
export function wtReason(r: WtRow): string {
  if (r.isMain) return 'main'
  if (!r.exists) return 'missing'
  if (r.uncommitted < 0) return 'unreadable'
  if (!r.merged) return 'unmerged'
  if (r.uncommitted > 0) return `${r.uncommitted} change${r.uncommitted === 1 ? '' : 's'}`
  if (r.inUse) return 'in use'
  return ''
}

export const wtText = (r: WtRow, now: number) =>
  `${r.branch || `(detached ${r.head.slice(0, 7)})`} · ${r.uncommitted < 0 ? '? changes' : `${r.uncommitted} changes`} · ${r.merged ? 'merged' : 'unmerged'} · ${
    r.lastCommitMs > 0 ? `${Math.max(0, Math.floor((now - r.lastCommitMs) / 86400e3))}d ago` : 'age ?'
  }${r.inUse ? ' · in use' : ''}`
