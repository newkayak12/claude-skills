// Pure logic of auto-clear: settings, the decision, the hold, the log. No engine calls.

export const ENABLED_FIELD = 'auto_clear_enabled'
export const THRESHOLD_FIELD = 'auto_clear_threshold'
export const DEFAULT_THRESHOLD = 30
export const MIN = 5
export const MAX = 95
export const LOG_KEY = 'auto-clear.log'
export const CONFIG_KEY = 'auto-clear.config'
export const HOLD_KEY = 'auto-clear.hold'
export const LOG_CAP = 50
export const LOG_SHOWN = 10
export const HANDOFF_HEADER =
  'This conversation was cleared automatically at the context threshold. The handoff below is its start; continue from it.\n\n'

export type Settings = { enabled: boolean; threshold: number }

// One hold: a latch after a run that did not clear, a floor after a clear whose new context is still over the threshold.
export type Hold = { kind: 'latch' | 'floor'; session: string; threshold: number; percent: number; outcome?: string }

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
}

export type Parsed =
  | { kind: 'status' }
  | { kind: 'log' }
  | { kind: 'on' }
  | { kind: 'off' }
  | { kind: 'reset' }
  | { kind: 'set'; value: number }
  | { kind: 'invalid'; arg: string }

const validThreshold = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= MIN && v <= MAX

export function parseAutoClearArgs(args: string | undefined): Parsed {
  const a = (args ?? '').trim().toLowerCase()
  if (a === '' || a === 'status') return { kind: 'status' }
  if (a === 'log' || a === 'on' || a === 'off' || a === 'reset') return { kind: a }
  const m = /^(\d+(?:\.\d+)?)%?$/.exec(a)
  if (m) {
    const value = Number(m[1])
    if (validThreshold(value)) return { kind: 'set', value }
  }
  return { kind: 'invalid', arg: (args ?? '').trim() }
}

// Store (set by /auto-clear) first, then the plugin option, then the default. An invalid value falls through; nothing is clamped.
export function effectiveSettings(store: unknown, options: unknown): Settings {
  const s = (store && typeof store === 'object' ? store : {}) as Record<string, unknown>
  const raw = (options && typeof options === 'object' ? options : {}) as Record<string, unknown>
  // /config delivers typed values; a string form ("true", "40") is read the same.
  const o: Record<string, unknown> = { ...raw }
  const en = raw[ENABLED_FIELD]
  if (en === 'true' || en === 'false') o[ENABLED_FIELD] = en === 'true'
  const th = raw[THRESHOLD_FIELD]
  if (typeof th === 'string' && th.trim() !== '') o[THRESHOLD_FIELD] = Number(th)
  const pick = <T,>(field: string, ok: (v: unknown) => v is T, dflt: T): T => {
    for (const src of [s, o]) if (ok(src[field])) return src[field] as T
    return dflt
  }
  return {
    enabled: pick(ENABLED_FIELD, (v): v is boolean => typeof v === 'boolean', false),
    threshold: pick(THRESHOLD_FIELD, validThreshold, DEFAULT_THRESHOLD),
  }
}

export type Source = 'command' | 'config' | 'default'

// Where each effective value comes from, by the same order effectiveSettings reads.
export function settingSources(store: unknown, options: unknown): { enabled: Source; threshold: Source } {
  const from = (field: 'enabled' | 'threshold'): Source => {
    const key = field === 'enabled' ? ENABLED_FIELD : THRESHOLD_FIELD
    const probe = (src: unknown) => {
      const v = (src && typeof src === 'object' ? (src as Record<string, unknown>)[key] : undefined) as unknown
      return field === 'enabled'
        ? typeof v === 'boolean' || v === 'true' || v === 'false'
        : validThreshold(typeof v === 'string' && v.trim() !== '' ? Number(v) : v)
    }
    // the store is strict: only typed values count
    const strict = store && typeof store === 'object' ? (store as Record<string, unknown>)[key] : undefined
    if (field === 'enabled' ? typeof strict === 'boolean' : validThreshold(strict)) return 'command'
    return probe(options) ? 'config' : 'default'
  }
  return { enabled: from('enabled'), threshold: from('threshold') }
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

export function fmtLog(list: LogEntry[], now: number): string {
  if (list.length === 0) return 'auto-clear: no checks logged yet'
  return list
    .slice(-LOG_SHOWN)
    .reverse()
    .map(e => {
      const ctx = e.tokensBefore !== undefined ? `  ctx ${e.tokensBefore} → ${e.tokensAfter ?? '?'}` : ''
      return `${age(now - e.ts)}  ${e.percent}% vs ${e.threshold}%  ${e.decision} → ${e.outcome}${ctx}`
    })
    .join('\n')
}

export function fmtHold(hold: Hold): string {
  return hold.kind === 'floor'
    ? `held by floor (${hold.percent}% ≥ ${hold.threshold}%), released by a reading under ${hold.threshold}%, a new threshold, a new session or /auto-clear on`
    : `held after ${hold.outcome ?? 'a failed run'}, released by a reading under ${hold.threshold}%, a new threshold, a new session or /auto-clear on`
}

const SRC: Record<Source, string> = { command: 'command', config: '/config', default: 'default' }

export function fmtStatus(s: {
  enabled: boolean; threshold: number; percent?: number; last?: LogEntry; hold?: Hold; now: number
  sources?: { enabled: Source; threshold: Source }
}): string {
  const lines = [
    `auto-clear: ${s.enabled ? 'on' : 'off'}, threshold ${s.threshold}%`,
    `context: ${s.percent === undefined ? '?' : `${s.percent}%`}`,
    s.last ? `last check: ${age(s.now - s.last.ts)}, ${s.last.percent}%, ${s.last.decision} → ${s.last.outcome}` : 'last check: none',
  ]
  if (s.sources) {
    lines.push(`enabled from ${SRC[s.sources.enabled]}, threshold from ${SRC[s.sources.threshold]}${s.sources.enabled === 'command' || s.sources.threshold === 'command' ? ' (/auto-clear reset gives them back to /config)' : ''}`)
  }
  if (s.hold) lines.push(fmtHold(s.hold))
  return lines.join('\n')
}
