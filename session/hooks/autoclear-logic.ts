// Pure logic of auto-clear: settings, the decision, the hold, the log. No engine calls.

export const ENABLED_FIELD = 'auto_clear_enabled'
export const THRESHOLD_FIELD = 'auto_clear_threshold'
export const DEFAULT_THRESHOLD = 30
export const MIN = 5
export const MAX = 95
export const LOG_KEY = 'auto-clear.log'
export const LOG_CAP = 50
export const LOG_SHOWN = 10
export const HANDOFF_HEADER =
  'This conversation was cleared automatically at the context threshold. The handoff below is its start; continue from it.\n\n'

// Holds and claims are one store key per session: another session's turn end never touches them.
export const HOLD_PREFIX = 'auto-clear.hold:'
export const CLAIM_PREFIX = 'auto-clear.claim:'
export const holdKey = (session: string) => HOLD_PREFIX + session
export const claimKey = (session: string) => CLAIM_PREFIX + session
export const HOLDS_MAX = 50
export const HOLDS_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

// The claim of a run in progress, kept in the store so it outlasts a module reload. A recap fork takes far less than this.
export const CLAIM_TTL_MS = 5 * 60 * 1000
export type Claim = { owner: string; ts: number }
export const claimLive = (claim: Claim | undefined, now: number) => !!claim && now - claim.ts < CLAIM_TTL_MS

// Why a clear must wait: running work counted by kind, then what could not be read. Idle teammates do not count.
export function deferReason(work: { items: { kind: string }[]; unknown: string[] }): string | undefined {
  const count = new Map<string, number>()
  for (const { kind } of work.items) count.set(kind, (count.get(kind) ?? 0) + 1)
  const parts = [...count].map(([kind, n]) => `${n} ${kind}${n > 1 ? 's' : ''}`)
  if (work.unknown.length) parts.push(`unknown ${work.unknown.join(', ')}`)
  return parts.length ? parts.join(', ') : undefined
}

export type Settings = { enabled: boolean; threshold: number }

// One hold: a latch after a run that did not clear, a floor after a clear whose new context is still over the threshold.
export type Hold = { kind: 'latch' | 'floor'; session: string; threshold: number; percent: number; outcome?: string; ts?: number }

export type LogEntry = {
  id: string
  ts: number
  session: string
  percent: number
  threshold: number
  decision: string
  outcome: string
  tokensBefore?: number
  tokensAfter?: number
  newSession?: string
  handoffChars?: number
  stopped?: string[]
}

export type Parsed =
  | { kind: 'status' }
  | { kind: 'log' }
  | { kind: 'on' }
  | { kind: 'off' }
  | { kind: 'set'; value: number }
  | { kind: 'invalid'; arg: string }

const validThreshold = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= MIN && v <= MAX

export function parseAutoClearArgs(args: string | undefined): Parsed {
  const a = (args ?? '').trim().toLowerCase()
  if (a === '' || a === 'status') return { kind: 'status' }
  if (a === 'log' || a === 'on' || a === 'off') return { kind: a }
  const m = /^(\d+(?:\.\d+)?)%?$/.exec(a)
  if (m) {
    const value = Number(m[1])
    if (validThreshold(value)) return { kind: 'set', value }
  }
  return { kind: 'invalid', arg: (args ?? '').trim() }
}

// The /config row is the only setting; /auto-clear writes that row. An invalid value falls to the default.
export function effectiveSettings(options: unknown): Settings {
  const raw = (options && typeof options === 'object' ? options : {}) as Record<string, unknown>
  // /config delivers typed values; a string form ("true", "40") is read the same.
  const en = raw[ENABLED_FIELD]
  const th = raw[THRESHOLD_FIELD]
  const value = typeof th === 'string' && th.trim() !== '' ? Number(th) : th
  return { enabled: en === true || en === 'true', threshold: validThreshold(value) ? value : DEFAULT_THRESHOLD }
}

// The % is context tokens over the compaction window (rawMaxTokens, /context's figure); the model-window percent only when that is unreadable.
export function contextPercent(context: { tokens?: unknown; percent?: unknown } | undefined, rawMaxTokens: unknown): number | undefined {
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  const t = context?.tokens
  if (num(t) && t >= 0 && num(rawMaxTokens) && rawMaxTokens > 0) return (t * 100) / rawMaxTokens
  const p = context?.percent
  return num(p) ? p : undefined
}

export type Reading = { percent: number; threshold: number; session: string; explicitOn?: boolean }

// true = the hold is released and the turn is decided as normal
export function releaseHold(hold: Hold, r: Reading): boolean {
  return r.percent < hold.threshold || r.threshold !== hold.threshold || r.session !== hold.session || r.explicitOn === true
}

export type DecideInput = {
  enabled: boolean
  agentId?: string
  surfaces: string[]
  running: boolean
  percent: number
  threshold: number
  session: string
  hold?: Hold
}

export function decide(i: DecideInput): string {
  if (i.agentId) return 'skipped:agent'
  if (i.surfaces.length === 0) return 'skipped:headless'
  if (!i.surfaces.includes('terminal')) return 'skipped:surface'
  if (!i.enabled) return 'skipped:off'
  if (i.running) return 'skipped:running'
  if (i.hold && !releaseHold(i.hold, i)) return i.hold.kind === 'floor' ? 'skipped:floor' : 'skipped:latched'
  return i.percent >= i.threshold ? 'clear' : 'below'
}

// ---- log ------------------------------------------------------------------------------------

export const asLog = (v: unknown): LogEntry[] =>
  Array.isArray(v)
    ? v.filter((e): e is LogEntry => !!e && typeof e === 'object' && typeof e.id === 'string' && typeof e.ts === 'number')
    : []

export const appendLog = (list: LogEntry[], entry: LogEntry): LogEntry[] => [...list, entry].slice(-LOG_CAP)

export const patchLog = (list: LogEntry[], id: string, patch: Partial<LogEntry>): LogEntry[] =>
  list.map(e => (e.id === id ? { ...e, ...patch } : e))

function age(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

// A check that never ran has one word for both.
const what = (e: LogEntry) => (e.decision === e.outcome ? e.outcome : `${e.decision} → ${e.outcome}`)

export function fmtLog(list: LogEntry[], now: number): string {
  if (list.length === 0) return 'auto-clear: no checks logged yet'
  return list
    .slice(-LOG_SHOWN)
    .reverse()
    .map(e => {
      const ctx = e.tokensBefore !== undefined ? `  ctx ${e.tokensBefore} → ${e.tokensAfter ?? '?'}` : ''
      return `${age(now - e.ts)}  ${e.percent}% vs ${e.threshold}%  ${what(e)}${ctx}`
    })
    .join('\n')
}

export function holdHead(hold: Hold): string {
  return hold.kind === 'floor'
    ? `held by floor (${hold.percent}% ≥ ${hold.threshold}%)`
    : `held after ${hold.outcome ?? 'a failed run'}`
}

export function holdRelease(hold: Hold): string {
  return `released by a reading under ${hold.threshold}%, a new threshold, a new session or /auto-clear on`
}

export function fmtHold(hold: Hold): string {
  return `${holdHead(hold)}, ${holdRelease(hold)}`
}

export function fmtStatus(s: { enabled: boolean; threshold: number; percent?: number; last?: LogEntry; hold?: Hold; now: number }): string {
  const lines = [
    `auto-clear: ${s.enabled ? 'on' : 'off'}, threshold ${s.threshold}%`,
    `context: ${s.percent === undefined ? '?' : `${s.percent}%`}`,
    s.last ? `last check: ${age(s.now - s.last.ts)}, ${s.last.percent}%, ${what(s.last)}` : 'last check: none',
  ]
  if (s.hold) lines.push(fmtHold(s.hold))
  return lines.join('\n')
}
