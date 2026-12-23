// What this session still has running: agents, background tasks, open teams tasks.
// A source that fails or is missing goes in `unknown`; it is never read as "nothing running".

export type Work = { kind: string; id: string; label: string }
export type RunningWork = { items: Work[]; idle: Work[]; unknown: string[] }
// fresh: the gate's view, a snapshot not yet discarded. last: whatever was seen (a recap). skip: a re-check mid-turn.
export type StopUse = 'fresh' | 'last' | 'skip'

type StopTask = { id: string; type: string; description?: string; command?: string; name?: string }
type Chain = { ids: string[]; ts: number; ended?: boolean }

const PREFIX = 'running.session:'
export const SESSION_IDS_MAX = 100
export const SESSIONS_MAX = 50
export const SESSIONS_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const BUSY = new Set(['pending', 'running', 'waiting'])

// Caches a reload may lose: the last main-loop Stop list, and the id a /clear just ended.
let stop: { tasks: StopTask[] | undefined; fresh: boolean } | undefined
let ended: string | undefined

export function noteStop(e: { agent_id?: string; background_tasks?: StopTask[] }) {
  if (e.agent_id === undefined) stop = { tasks: e.background_tasks, fresh: true }
}

export function discardStop() {
  if (stop) stop.fresh = false
}

// Function declarations: past an import the engine follows `$` only into those.
async function chainOf($: any, id: string) {
  return (await $.store.get(PREFIX + id)) as Chain | undefined
}

// The store is shared by all sessions, so old chains go by age and then by count.
async function prune($: any, now: number, keep: string) {
  try {
    const live: { key: string; ts: number }[] = []
    for (const key of (await $.store.keys()) as string[]) {
      if (!key.startsWith(PREFIX) || key === PREFIX + keep) continue
      const ts = ((await $.store.get(key)) as Chain | undefined)?.ts ?? 0
      if (now - ts > SESSIONS_MAX_AGE_MS) await $.store.delete(key)
      else live.push({ key, ts })
    }
    live.sort((a, b) => b.ts - a.ts)
    for (const { key } of live.slice(SESSIONS_MAX - 1)) await $.store.delete(key)
  } catch {}
}

// Records `id` and answers every id this session has had, oldest first; undefined when the store cannot say.
// Without a known parent, a new id takes every chain a /clear ended and no child claimed: an extra
// deferral is acceptable, a missed teams task is not.
export async function noteSession($: any, id: string, parent?: string): Promise<string[] | undefined> {
  try {
    const now = (await $.clock.now()) as number
    const own = await chainOf($, id)
    const from = parent ?? (own ? undefined : ended)
    let inherited: string[] = []
    let before: Chain | undefined
    if (from !== undefined && from !== id) {
      before = await chainOf($, from)
      inherited = [...(before?.ids ?? []), from]
    } else if (!own) {
      for (const key of (await $.store.keys()) as string[]) {
        if (!key.startsWith(PREFIX)) continue
        const c = (await $.store.get(key)) as Chain | undefined
        if (c?.ended && now - c.ts <= SESSIONS_MAX_AGE_MS) inherited.push(...c.ids)
      }
    }
    const ids = [...new Set([...inherited, ...(own?.ids ?? [])])].filter(x => x !== id).concat(id).slice(-SESSION_IDS_MAX)
    await $.store.set(PREFIX + id, { ids, ts: now, ...(own?.ended ? { ended: true } : {}) } satisfies Chain)
    // the parent is claimed only now that the child's chain holds its ids
    if (from !== undefined && from !== id) {
      if (before?.ended) await $.store.set(PREFIX + from, { ids: before.ids, ts: before.ts })
      if (from === ended) ended = undefined
    }
    if (!own) await prune($, now, id)
    return ids
  } catch {
    return undefined
  }
}

// session.end: after a /clear the process goes on under an id nobody has told us yet.
export async function noteSessionEnd($: any, id: string, reason: string) {
  if (reason !== 'clear') {
    ended = undefined
    return
  }
  const ids = await noteSession($, id)
  if (ids) {
    try {
      await $.store.set(PREFIX + id, { ids, ts: (await $.clock.now()) as number, ended: true } satisfies Chain)
    } catch {}
  }
  ended = id
}

const oneLine = (v: unknown) => {
  const line = String(v).split('\n')[0]!
  return line.length > 80 ? `${line.slice(0, 79)}…` : line
}

async function teamsTasks($: any, ids: string[]): Promise<Work[]> {
  const r = await $.process.run(['node', `${$.plugin.root}/scripts/open-tasks.mjs`, '--sessions', ids.join(',')], { timeoutMs: 10_000 })
  if (r.exitCode !== 0) throw new Error(r.stderr)
  return (JSON.parse(r.stdout) as { id: string; name: string }[]).map(t => ({ kind: 'teams task', id: t.id, label: oneLine(t.name) }))
}

export async function runningWork($: any, opts: { stop?: StopUse } = {}): Promise<RunningWork> {
  const use = opts.stop ?? 'fresh'
  const items: Work[] = []
  const idle: Work[] = []
  const unknown: string[] = []
  // an agent the list knows is judged by the list alone
  const listed = new Set<string>()
  try {
    for (const a of await $.agent.list()) {
      listed.add(a.id)
      if (BUSY.has(a.status)) items.push({ kind: 'subagent', id: a.id, label: oneLine(a.description || a.type) })
      else if (a.status === 'idle') idle.push({ kind: 'idle teammate', id: a.id, label: oneLine(a.teammateId ?? a.description) })
    }
  } catch {
    unknown.push('agent list')
  }
  if (use !== 'skip') {
    if (Array.isArray(stop?.tasks) && (stop.fresh || use === 'last')) {
      let unreadable = false
      for (const t of stop.tasks) {
        try {
          if (typeof t.id !== 'string' || typeof t.type !== 'string') unreadable = true
          // a teammate's task id is not its agent id; the agent list says whether it is running or idle
          else if (!listed.has(t.id) && !t.type.includes('teammate'))
            items.push({ kind: t.type, id: t.id, label: oneLine(t.description || t.name || t.command || t.id) })
        } catch {
          unreadable = true
        }
      }
      if (unreadable) unknown.push('background tasks')
    } else unknown.push('background tasks')
  }
  let ids: string[] | undefined
  let current: string | undefined
  try {
    current = String(await $.session.id())
    ids = await noteSession($, current)
  } catch {}
  if (!ids) unknown.push('session ids')
  try {
    if (current === undefined) throw new Error('no session id')
    items.push(...(await teamsTasks($, ids ?? [current])))
  } catch {
    unknown.push('teams tasks')
  }
  return { items, idle, unknown }
}
