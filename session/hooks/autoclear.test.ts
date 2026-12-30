import { test, expect } from 'claude-code/testing'

import { register } from './autoclear.tsx'
import { recapNow } from './compact.tsx'
import { CLAIM_TTL_MS, claimKey, HANDOFF_HEADER, holdKey, LOG_KEY } from './autoclear-logic.ts'
import { SURFACES } from './testkit.ts'
import type { Surface } from './testkit.ts'

// autoclear.tsx is not a hooks module the engine scans until mod.tsx wires it, so these tests drive its
// handlers with a hand-made `$` (as statusline.test.ts does) and count every call.
const TURN = { reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false, turnId: 't' } as never
const CUT = { ...(TURN as object), reason: 'interrupted', isAborted: true } as never
const AGENT_TURN = { ...(TURN as object), agentId: 'a1' } as never
const RECAP_KEY = 'recap.project:/proj'
const OLD = { text: 'OLD', ts: 1, sessionId: 's1' }
const ENABLED_ROW = 'session.auto_clear_enabled'
const THRESHOLD_ROW = 'session.auto_clear_threshold'
const START = Date.parse('2026-12-23T09:00:00Z')
const settle = () => new Promise(r => setTimeout(r, 30))

type Task = { type: string; id: string; command?: string; description?: string }
type World = {
  surfaces?: readonly Surface[]
  percent?: number
  tokens?: number
  rawMaxTokens?: number
  breakdownFail?: 'reject' | 'sync' | 'nocontext' | 'empty'
  plainFail?: boolean
  fork?: { isAnswered: boolean; text?: string; reason?: string }
  load?: 'ok' | 'skip' | 'reject'
  status?: string
  forkMs?: number
  store?: Record<string, unknown>
  options?: Record<string, unknown>
}

const SHELL: Task = { type: 'shell', id: 'b1', command: 'npm test' }
const MONITOR: Task = { type: 'monitor', id: 'm1', description: 'watch the log' }

// guardWorld's engine plus the calls the watcher makes; counts every fork and load.
const world = (w: World = {}) => {
  const options = w.options ?? { auto_clear_enabled: true }
  const store = Object.assign(
    new Map<string, unknown>(Object.entries({ [RECAP_KEY]: OLD, ...w.store })),
    { writes: 0 },
  )
  const cells = new Map<string, unknown>()
  const rows = new Map<string, unknown>([
    [ENABLED_ROW, options.auto_clear_enabled ?? false],
    [THRESHOLD_ROW, options.auto_clear_threshold ?? 30],
  ])
  const s = {
    store, cells, rows, forks: 0, loads: [] as any[], toasts: [] as string[], opened: [] as unknown[], rowCount: 5, id: 's1',
    rawMaxTokens: w.rawMaxTokens, breakdownFail: w.breakdownFail, plainFail: w.plainFail, usageCalls: [] as unknown[],
    now: START, percent: w.percent ?? 40, tokens: w.tokens ?? 400, status: w.status ?? ('idle' as string),
    fork: w.fork ?? { isAnswered: true, text: 'HANDOFF TEXT' }, load: w.load ?? 'ok',
    // what happens while the recap is being written
    duringFork: undefined as undefined | (() => unknown),
    agents: [] as { id: string; type: string; status: string; description: string }[], agentsFail: false,
    tasks: [] as { id: string; name: string; session: string }[], tasksFail: false,
    sets: [] as { key: string; value: unknown }[], deny: undefined as string | undefined, keep: false,
    // store writes and config writes in the order they happened
    order: [] as string[],
    // TaskStop calls, and how it answers: ok, deny, isError or throw
    stops: [] as any[], stopMode: 'ok' as 'ok' | 'deny' | 'isError' | 'throw',
    $: undefined as any,
    handlers: new Map<string, (...a: any[]) => Promise<any>>(),
    register: () => {},
    stop: (tasks: Task[] = []) => s.handlers.get('classic.Stop')!(s.$, { background_tasks: tasks }, async () => ({})),
    call: (e: any, result: any = {}) => s.handlers.get('tool.call')!(s.$, e, async () => result),
    // the engine raises classic.Stop before turn.complete on a main turn; null = it raised none
    turn: async (e: any = TURN, tasks: Task[] | null = []) => {
      if (tasks && e.agentId === undefined) await s.stop(tasks)
      return s.handlers.get(e.reason === 'answer' ? 'turn.complete' : 'turn.complete:other')!(s.$, e, async (x: any) => ({ text: x.answer }))
    },
    end: (reason = 'clear') => s.handlers.get('session.end')!(s.$, { reason, sessionId: s.id }, async (x: any) => ({ sessionId: x.sessionId })),
    run: async (args?: string) =>
      (await s.handlers.get('command.run:auto-clear')!(s.$, { args: args ?? '' }, async () => undefined)) as { text?: string },
  }
  const surfaces = w.surfaces ?? ['terminal']
  s.$ = {
    plugin: { name: 'session', root: '/plugin' },
    clock: { now: async () => s.now },
    store: {
      get: async (k: string) => (store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) : undefined),
      set: async (k: string, v: unknown) => void (store.writes++, s.order.push(`set ${k}`), store.set(k, JSON.parse(JSON.stringify(v)))),
      delete: async (k: string) => void (s.order.push(`delete ${k}`), store.delete(k)),
      keys: async () => [...store.keys()],
    },
    state: {
      get: async (a: any) => ({ value: cells.get(`${a.plugin}.${a.key}`), version: 1 }),
      set: async (a: any, value: unknown) => (cells.set(`${a.plugin}.${a.key}`, value), { isSet: true, version: 2 }),
    },
    config: {
      list: async () => [...rows].map(([key, value]) => ({ key, value })),
      set: async ({ key, value }: { key: string; value: unknown }) => {
        s.order.push(`config ${key}`)
        s.sets.push({ key, value })
        if (s.deny) return { deny: s.deny }
        if (!s.keep) rows.set(key, value)
        return { value }
      },
    },
    agent: {
      list: async () => {
        if (s.agentsFail) throw new Error('no agent list')
        return s.agents
      },
    },
    process: {
      run: async (argv: string[]) => {
        if (s.tasksFail) return { exitCode: 1, stdout: '', stderr: 'EACCES' }
        const ids = argv[argv.indexOf('--sessions') + 1]!.split(',')
        const open = s.tasks.filter(t => ids.includes(t.session)).map(({ id, name }) => ({ id, name }))
        return { exitCode: 0, stdout: JSON.stringify(open), stderr: '' }
      },
    },
    tool: {
      call: async (a: any) => {
        s.stops.push(a)
        if (s.stopMode === 'throw') throw new Error('stop blew up')
        if (s.stopMode === 'deny') return { deny: 'nope' }
        if (s.stopMode === 'isError') return { isError: true, text: 'cannot stop' }
        return { result: {}, text: 'stopped' }
      },
    },
    ui: {
      toast: (t: string) => void s.toasts.push(t),
      open: async (o: unknown) => void s.opened.push(o),
      resolve: () => ({ Box: 'Box', Text: 'Text' }),
    },
    model: {
      fork: async () => {
        s.forks++
        if (w.forkMs) await new Promise(r => setTimeout(r, w.forkMs))
        await s.duringFork?.()
        return s.fork
      },
    },
    session: {
      surfaces: async () => surfaces,
      id: async () => s.id,
      root: async () => '/proj',
      usage: (a?: { breakdown?: string }) => {
        s.usageCalls.push(a)
        if (a?.breakdown) {
          if (s.breakdownFail === 'sync') throw new Error('bad argument')
          if (s.breakdownFail === 'reject') return Promise.reject(new Error('no breakdown'))
          if (s.breakdownFail === 'nocontext') return Promise.resolve({})
          if (s.breakdownFail === 'empty') return Promise.resolve({ context: { window: 1000 } })
          return Promise.resolve({
            context: {
              tokens: s.tokens, window: 1000000, percent: s.percent,
              ...(s.rawMaxTokens === undefined ? {} : { breakdown: { rawMaxTokens: s.rawMaxTokens, totalTokens: s.tokens, categories: [] } }),
            },
          })
        }
        if (s.plainFail) throw new Error('plain failed')
        return Promise.resolve({ context: { window: 1000, tokens: s.tokens, percent: s.percent } })
      },
      messages: async () => Array.from({ length: s.rowCount }, () => ({ role: 'user' })),
      info: async () => ({ state: { status: s.status } }),
      load: async (e: unknown) => {
        s.loads.push(e)
        if (s.load === 'reject') throw new Error('load refused\nsecond line')
        if (s.load === 'skip') return { skip: 'vetoed' }
        return { id: 'new1' }
      },
    },
  }
  const on: any = (event: string, m: any, h?: any) => {
    const suffix = m?.command ? `:${m.command}` : event === 'turn.complete' && m?.reason !== 'answer' ? ':other' : ''
    s.handlers.set(event + suffix, h ?? m)
    return { catch: () => undefined }
  }
  // a new copy of the module over the same store, as a reload makes
  s.register = () => register(on, options as never)
  s.register()
  return s
}
const log = (s: { store: Map<string, unknown> }) => (s.store.get(LOG_KEY) ?? []) as any[]
const hold = (s: { store: Map<string, unknown> }, session = 's1') => s.store.get(holdKey(session)) as any
const LATCH = { kind: 'latch', session: 's1', threshold: 30, percent: 40, outcome: 'clear-failed:x' }

test('AC-1 at or over the threshold: one fork, one load with the handoff row, log cleared, tokensAfter on the next turn', async () => {
  const s = world()
  await s.turn()
  await settle()
  expect(s.forks).toBe(1)
  expect(s.loads).toHaveLength(1)
  const msgs = s.loads[0].messages
  expect(msgs).toHaveLength(1)
  expect(msgs[0].role).toBe('user')
  expect(msgs[0].text.startsWith(HANDOFF_HEADER)).toBe(true)
  expect(msgs[0].text).toContain('HANDOFF TEXT')
  expect(msgs[0].toolUses).toEqual([])
  expect(log(s)[0]).toMatchObject({ decision: 'clear', outcome: 'cleared', tokensBefore: 400, newSession: 'new1', handoffChars: 12 })
  expect(log(s)[0].tokensAfter).toBeUndefined()
  expect(s.toasts.some(t => t.includes('context cleared'))).toBe(true)
  expect(s.store.has(claimKey('s1'))).toBe(false)
  // the new conversation's first answer turn: its context is the "after"
  s.id = 'new1'
  s.percent = 3
  s.tokens = 30
  await s.turn()
  await settle()
  expect(log(s)[0].tokensAfter).toBe(30)
  expect(log(s)[1]).toMatchObject({ decision: 'below' })
  expect(hold(s, 'new1')).toBeUndefined()
  expect(s.forks).toBe(1)
})

test('floor: the new context is still over the threshold → floor hold, the next turn is skipped:floor', async () => {
  const s = world()
  await s.turn()
  await settle()
  s.id = 'new1'
  s.percent = 35
  await s.turn()
  await s.turn()
  await settle()
  expect(hold(s, 'new1')).toMatchObject({ kind: 'floor', session: 'new1', threshold: 30, percent: 35 })
  expect(log(s).map(e => e.decision)).toEqual(['clear', 'skipped:floor', 'skipped:floor'])
  expect(s.forks).toBe(1)
})

test('below the threshold: no fork, no load, logged below', async () => {
  const s = world({ percent: 10 })
  await s.turn()
  await settle()
  expect(s.forks).toBe(0)
  expect(s.loads).toHaveLength(0)
  expect(log(s)).toMatchObject([{ decision: 'below', outcome: 'below' }])
})

test('AC-2 handoff-failed: no load, recap and lessons unchanged, latch', async () => {
  const s = world({ fork: { isAnswered: false, reason: 'aborted' }, store: { 'lessons.project:/proj': ['keep'] } })
  await s.turn()
  await settle()
  expect(s.loads).toHaveLength(0)
  expect(log(s)[0].outcome).toBe('handoff-failed:aborted')
  expect(s.store.get(RECAP_KEY)).toEqual(OLD)
  expect(s.store.get('lessons.project:/proj')).toEqual(['keep'])
  expect(hold(s)).toMatchObject({ kind: 'latch', session: 's1', outcome: 'handoff-failed:aborted' })
  expect(s.toasts.some(t => t.includes('handoff-failed') && t.includes('/auto-clear on'))).toBe(true)
})

test('AC-3 skipped:agent: no fork, no log entry', async () => {
  const s = world()
  await s.turn(AGENT_TURN)
  await settle()
  expect(s.forks).toBe(0)
  expect(log(s)).toEqual([])
})

test('AC-3 skipped:headless: no fork, no log entry, nothing written', async () => {
  const s = world({ surfaces: [] })
  await s.turn()
  await s.turn(CUT)
  await settle()
  expect(s.forks).toBe(0)
  expect(log(s)).toEqual([])
  expect(s.store.writes).toBe(0)
})

test('AC-3 skipped:surface: surfaces without terminal → no fork, logged', async () => {
  const s = world({ surfaces: ['desktop', 'mobile'] })
  await s.turn()
  await settle()
  expect(s.forks).toBe(0)
  expect(log(s)[0].decision).toBe('skipped:surface')
})

test('AC-3 skipped:off: off is the default', async () => {
  const s = world({ options: {} })
  await s.turn()
  await settle()
  expect(s.forks).toBe(0)
  expect(log(s)[0].decision).toBe('skipped:off')
})

test('the /config options are the only setting: threshold 50, a reading of 40 is below', async () => {
  const s = world({ options: { auto_clear_enabled: true, auto_clear_threshold: 50 } })
  await s.turn()
  await settle()
  expect(log(s)[0]).toMatchObject({ decision: 'below', threshold: 50 })
})

test('off in /config with a leftover stored auto-clear.config that says on: skipped:off, no fork', async () => {
  const s = world({ options: { auto_clear_enabled: false }, store: { 'auto-clear.config': { auto_clear_enabled: true } } })
  await s.turn()
  await settle()
  expect(s.forks).toBe(0)
  expect(s.loads).toHaveLength(0)
  expect(log(s)[0].decision).toBe('skipped:off')
})

test('AC-3 skipped:running: a second crossing while the first runs forks once', async () => {
  const s = world({ forkMs: 20 })
  await Promise.all([s.turn(), s.turn()])
  await settle()
  await settle()
  expect(s.forks).toBe(1)
  expect(s.loads).toHaveLength(1)
  expect(log(s).map(e => e.decision).sort()).toEqual(['clear', 'skipped:running'])
  expect(log(s).map(e => e.outcome).sort()).toEqual(['cleared', 'skipped:running'])
})

test('AC-3 skipped:floor and skipped:latched come from a stored hold', async () => {
  const floor = { kind: 'floor', session: 's1', threshold: 30, percent: 35 }
  const a = world({ store: { [holdKey('s1')]: floor } })
  await a.turn()
  await settle()
  expect(a.forks).toBe(0)
  expect(log(a)[0].decision).toBe('skipped:floor')
})

test('AC-3 skipped:latched from a stored latch', async () => {
  const s = world({ store: { [holdKey('s1')]: LATCH } })
  await s.turn()
  await settle()
  expect(s.forks).toBe(0)
  expect(log(s)[0].decision).toBe('skipped:latched')
})

test('AC-6 a reading under the threshold releases the hold', async () => {
  const s = world({ percent: 10, store: { [holdKey('s1')]: LATCH } })
  await s.turn()
  await settle()
  expect(hold(s)).toBeUndefined()
  expect(log(s)[0].decision).toBe('below')
})

// ---- holds are per session ----

test('two sessions on one store: A has a floor, B ends a turn, A is still skipped:floor', async () => {
  const floor = { kind: 'floor', session: 's1', threshold: 30, percent: 35 }
  const s = world({ store: { [holdKey('s1')]: floor } })
  s.id = 'B'
  s.percent = 10
  await s.turn()
  s.percent = 40
  await s.turn()
  await settle()
  expect(s.forks).toBe(1)
  expect(hold(s, 's1')).toEqual(floor)
  s.id = 's1'
  await s.turn()
  await settle()
  expect(s.forks).toBe(1)
  expect(log(s).at(-1)).toMatchObject({ session: 's1', decision: 'skipped:floor' })
})

test('old holds are bounded: writing one drops those over 30 days old and keeps at most 50', async () => {
  const day = 24 * 60 * 60 * 1000
  const store: Record<string, unknown> = { [holdKey('ancient')]: { ...LATCH, session: 'ancient', ts: START - 31 * day } }
  for (let i = 0; i < 60; i++) store[holdKey(`x${i}`)] = { ...LATCH, session: `x${i}`, ts: START - (i + 1) * 1000 }
  const s = world({ load: 'reject', store })
  await s.turn()
  await settle()
  const keys = [...s.store.keys()].filter(k => k.startsWith(holdKey('')))
  expect(keys).toHaveLength(50)
  expect(keys).toContain(holdKey('s1'))
  expect(keys).toContain(holdKey('x0'))
  expect(keys).not.toContain(holdKey('ancient'))
})

// ---- running work defers ----

const KINDS: { kind: string; label: string; start: (s: ReturnType<typeof world>) => Task[]; finish: (s: ReturnType<typeof world>) => void }[] = [
  {
    kind: 'subagent', label: '1 subagent',
    start: s => { s.agents = [{ id: 'a1', type: 'general-purpose', status: 'running', description: 'build' }]; return [] },
    finish: s => { s.agents = [{ id: 'a1', type: 'general-purpose', status: 'completed', description: 'build' }] },
  },
  { kind: 'shell', label: '1 shell', start: () => [SHELL], finish: () => {} },
  { kind: 'monitor', label: '1 monitor', start: () => [MONITOR], finish: () => {} },
  { kind: 'teams task', label: '1 teams task', start: s => { s.tasks = [{ id: 't1', name: 'ship it', session: 's1' }]; return [] }, finish: s => { s.tasks = [] } },
]

for (const k of KINDS) {
  test(`${k.kind} running → deferred:${k.label}, no fork, no load, no hold; finished → exactly one clear`, async () => {
    const s = world()
    const tasks = k.start(s)
    await s.turn(TURN, tasks)
    await settle()
    expect(s.forks).toBe(0)
    expect(s.loads).toHaveLength(0)
    expect(hold(s)).toBeUndefined()
    expect(s.store.has(claimKey('s1'))).toBe(false)
    expect(log(s)).toMatchObject([{ decision: `deferred:${k.label}`, outcome: `deferred:${k.label}` }])
    k.finish(s)
    await s.turn()
    await settle()
    expect(s.forks).toBe(1)
    expect(s.loads).toHaveLength(1)
    expect(log(s)[1]).toMatchObject({ outcome: 'cleared' })
  })
}

test('two kinds running, one finished: it still defers', async () => {
  const s = world()
  s.agents = [{ id: 'a1', type: 'general-purpose', status: 'running', description: 'build' }]
  await s.turn(TURN, [SHELL])
  await settle()
  expect(log(s)[0].outcome).toBe('deferred:1 subagent, 1 shell')
  s.agents = []
  await s.turn(TURN, [SHELL])
  await settle()
  expect(log(s)[1].outcome).toBe('deferred:1 shell')
  expect(s.forks).toBe(0)
  expect(s.loads).toHaveLength(0)
})

test('work is asked only when the decision would be clear', async () => {
  const s = world({ percent: 10 })
  let asked = 0
  const list = s.$.agent.list
  s.$.agent.list = async () => (asked++, list())
  await s.turn(TURN, [SHELL])
  await settle()
  expect(asked).toBe(0)
  expect(log(s)[0].decision).toBe('below')
})

test('AC-2 no Stop ever and nothing recorded → clear, one load, no TaskStop', async () => {
  const s = world()
  await s.turn(TURN, null)
  await settle()
  expect(log(s)[0].outcome).toBe('cleared')
  expect(s.loads).toHaveLength(1)
  expect(s.stops).toHaveLength(0)
})

const LAUNCH = { tool: 'Bash', command: 'npm test' }
const LAUNCHED = { result: { backgroundTaskId: 'b1', stdout: '', stderr: '', interrupted: false }, text: '' }
const bg = (s: { store: Map<string, unknown> }) => (s.store.get('running.bg:s1') as any)?.tasks ?? []

test('AC-3 no Stop ever and a recorded Bash b1 → TaskStop before the load, logged, named in the handoff', async () => {
  const s = world()
  await s.call(LAUNCH, LAUNCHED)
  expect(bg(s)).toHaveLength(1)
  const order: string[] = []
  const stop = s.$.tool.call
  s.$.tool.call = async (a: any) => (order.push('stop'), stop(a))
  const load = s.$.session.load
  s.$.session.load = async (a: any) => (order.push('load'), load(a))
  await s.turn(TURN, null)
  await settle()
  expect(s.stops).toEqual([{ tool: 'TaskStop', task_id: 'b1' }])
  expect(order).toEqual(['stop', 'load'])
  expect(log(s)[0].outcome).toBe('cleared')
  expect(log(s)[0].stopped).toContain('b1')
  const text = s.loads[0].messages[0].text as string
  expect(text).toContain('Stopped before this clear')
  expect(text).toContain('npm test')
  expect(text).toContain('HANDOFF TEXT')
  expect(bg(s)).toHaveLength(0)
})

test('AC-3c status not idle at the stale check → no TaskStop, no load, outcome stale, b1 still recorded', async () => {
  const s = world()
  await s.call(LAUNCH, LAUNCHED)
  s.duringFork = () => void (s.status = 'running')
  await s.turn(TURN, null)
  await settle()
  expect(s.stops).toHaveLength(0)
  expect(s.loads).toHaveLength(0)
  expect(log(s)[0].outcome).toBe('stale')
  expect(bg(s)).toHaveLength(1)
})

for (const mode of ['deny', 'isError', 'throw'] as const) {
  test(`AC-4 TaskStop ${mode} → deferred:stop-failed, no load, no hold, claim released, next quiet turn clears`, async () => {
    const s = world()
    await s.call(LAUNCH, LAUNCHED)
    s.stopMode = mode
    await s.turn(TURN, null)
    await settle()
    expect(s.loads).toHaveLength(0)
    expect(log(s)[0].outcome).toBe('deferred:stop-failed:shell b1')
    expect(hold(s)).toBeUndefined()
    expect(s.store.has(claimKey('s1'))).toBe(false)
    s.stopMode = 'ok'
    s.now += 60_000
    await s.turn(TURN, null)
    await settle()
    expect(log(s)[1].outcome).toBe('cleared')
    expect(s.stops.at(-1)).toEqual({ tool: 'TaskStop', task_id: 'b1' })
    expect(s.loads).toHaveLength(1)
  })
}

test('AC-1 a Stop snapshot present and a recorded b1 → no TaskStop, load text unchanged', async () => {
  const s = world()
  await s.call(LAUNCH, LAUNCHED)
  await s.turn(TURN, [])
  await settle()
  expect(s.stops).toHaveLength(0)
  expect(s.loads).toHaveLength(1)
  expect(s.loads[0].messages[0].text).toBe(HANDOFF_HEADER + 'HANDOFF TEXT')
})

test('a subagent background Bash (agentId set) is not recorded', async () => {
  const s = world()
  await s.call({ ...LAUNCH, agentId: 'a1' }, LAUNCHED)
  expect(bg(s)).toHaveLength(0)
})

test('a failing agent list → deferred:unknown agent list, no fork, no load', async () => {
  const s = world()
  s.agentsFail = true
  await s.turn()
  await settle()
  expect(log(s)[0].outcome).toBe('deferred:unknown agent list')
  expect(s.forks).toBe(0)
  expect(s.loads).toHaveLength(0)
})

test('a failing open-tasks script → deferred:unknown teams tasks, no fork, no load', async () => {
  const s = world()
  s.tasksFail = true
  await s.turn()
  await settle()
  expect(log(s)[0].outcome).toBe('deferred:unknown teams tasks')
  expect(s.forks).toBe(0)
  expect(s.loads).toHaveLength(0)
})

test('a snapshot serves one turn: Stop on turn 1 (below), none on turn 2 (over) → deferred:unknown', async () => {
  const s = world({ percent: 10 })
  await s.turn()
  s.percent = 40
  await s.turn(TURN, null)
  await settle()
  expect(log(s)[1].outcome).toBe('deferred:unknown background tasks')
  expect(s.forks).toBe(0)
})

test('the same when turn 1 ends for a reason other than answer', async () => {
  const s = world()
  await s.turn(CUT)
  await s.turn(TURN, null)
  await settle()
  expect(log(s)[0].outcome).toBe('deferred:unknown background tasks')
  expect(s.forks).toBe(0)
})

test("a subagent's turn end leaves the main turn's snapshot alone", async () => {
  const s = world()
  await s.stop([])
  await s.turn(AGENT_TURN)
  await s.turn(TURN, null)
  await settle()
  expect(s.forks).toBe(1)
})

test('a Stop entry with no type → deferred:unknown background tasks; the next quiet turn clears', async () => {
  const s = world()
  await s.turn(TURN, [{ id: 'x1' } as never])
  await settle()
  expect(log(s)[0].outcome).toBe('deferred:unknown background tasks')
  expect(s.forks).toBe(0)
  await s.turn()
  await settle()
  expect(s.loads).toHaveLength(1)
})

test('a throw from the running-work check leaves neither running nor gathering set', async () => {
  const s = world()
  // a list that throws when walked: whatever makes runningWork throw, the claim must be given back
  const broken: Task[] = []
  Object.defineProperty(broken, Symbol.iterator, { value: () => { throw new Error('unreadable list') } })
  await s.turn(TURN, broken).catch(() => {})
  // a turn that claims nothing still discards its snapshot
  s.percent = 10
  await s.turn()
  s.percent = 40
  await s.turn(TURN, null)
  expect(log(s).at(-1).outcome).toBe('deferred:unknown background tasks')
  await s.turn()
  await settle()
  expect(s.loads).toHaveLength(1)
})

// ---- session ids ----

test('a teams task opened under id A still defers after /clear and a reload under id B', async () => {
  const s = world({ percent: 10 })
  s.id = 'A'
  s.tasks = [{ id: 't1', name: 'ship it', session: 'A' }]
  await s.turn()
  await s.end('clear')
  s.id = 'B'
  s.register()
  s.percent = 40
  await s.turn()
  await settle()
  expect(log(s).at(-1).outcome).toBe('deferred:1 teams task')
  expect(s.forks).toBe(0)
  expect(s.loads).toHaveLength(0)
})

test('session.end records the chain even when no turn had ended', async () => {
  const s = world()
  s.id = 'A'
  s.tasks = [{ id: 't1', name: 'ship it', session: 'A' }]
  await s.end('clear')
  s.id = 'B'
  s.register()
  await s.turn()
  await settle()
  expect(log(s)[0].outcome).toBe('deferred:1 teams task')
})

test('after its own swap the old id is the parent of the new one', async () => {
  const s = world()
  await s.turn()
  await settle()
  s.id = 'new1'
  s.tasks = [{ id: 't1', name: 'ship it', session: 's1' }]
  s.percent = 3
  await s.turn()
  expect((s.store.get('running.session:new1') as any).ids).toEqual(['s1', 'new1'])
})

test('a turn that ends for another reason records its session id', async () => {
  const s = world()
  await s.turn(CUT)
  expect(s.store.has('running.session:s1')).toBe(true)
})

test('/auto-clear on records the session id before the config write', async () => {
  const s = world()
  await s.run('on')
  const chain = s.order.indexOf('set running.session:s1')
  expect(chain).toBeGreaterThanOrEqual(0)
  expect(s.order.indexOf(`config ${ENABLED_ROW}`)).toBeGreaterThan(chain)
})

// ---- while the recap is being written ----

test('an agent starts during the fork → deferred, no load, no hold; the next quiet turn clears', async () => {
  const s = world()
  s.duringFork = () => { s.agents = [{ id: 'a1', type: 'general-purpose', status: 'running', description: 'late' }] }
  await s.turn()
  await settle()
  expect(s.loads).toHaveLength(0)
  expect(hold(s)).toBeUndefined()
  expect(s.store.has(claimKey('s1'))).toBe(false)
  expect(log(s)[0].outcome).toBe('deferred:1 subagent')
  s.duringFork = undefined
  s.agents = []
  await s.turn()
  await settle()
  expect(s.loads).toHaveLength(1)
})

test('a teams script that fails after the fork → deferred:unknown teams tasks, no load', async () => {
  const s = world()
  s.duringFork = () => { s.tasksFail = true }
  await s.turn()
  await settle()
  expect(s.loads).toHaveLength(0)
  expect(log(s)[0].outcome).toBe('deferred:unknown teams tasks')
  expect(hold(s)).toBeUndefined()
})

test('AC-4 rows change during the fork → stale, no load, no hold, recap kept; the next quiet turn clears', async () => {
  const s = world()
  s.duringFork = () => { s.rowCount++ }
  await s.turn()
  await settle()
  expect(s.loads).toHaveLength(0)
  expect(log(s)[0].outcome).toBe('stale')
  expect(s.store.get(RECAP_KEY)).toMatchObject({ text: 'HANDOFF TEXT' })
  expect(hold(s)).toBeUndefined()
  expect(s.toasts.some(t => t.includes('stale'))).toBe(true)
  s.duringFork = undefined
  await s.turn()
  await settle()
  expect(s.loads).toHaveLength(1)
})

test('AC-4 stale: the session is not idle after the fork → no load, no hold', async () => {
  const s = world({ status: 'busy' })
  await s.turn()
  await settle()
  expect(s.loads).toHaveLength(0)
  expect(log(s)[0].outcome).toBe('stale')
  expect(hold(s)).toBeUndefined()
})

test('the /config row turned off during the fork → off-during-run, no load, no hold', async () => {
  const s = world()
  s.duringFork = () => { s.rows.set(ENABLED_ROW, false) }
  await s.turn()
  await settle()
  expect(s.loads).toHaveLength(0)
  expect(log(s)[0].outcome).toBe('off-during-run')
  expect(hold(s)).toBeUndefined()
  expect(s.store.has(claimKey('s1'))).toBe(false)
})

// A later turn runs to its end while the first run's fork is out, on the same row count.
for (const [name, newId] of [['after a /clear, under a new id', 'B'], ['under the same id (rewind, then a new turn)', 's1']] as const) {
  test(`a turn during the fork ${name} reports a shell → deferred, no load; the next quiet turn clears`, async () => {
    const s = world()
    s.duringFork = async () => {
      if (newId !== s.id) {
        await s.end('clear')
        s.id = newId
      }
      await s.turn(TURN, [SHELL])
    }
    await s.turn()
    await settle()
    expect(s.loads).toHaveLength(0)
    expect(log(s).map(e => [e.session, e.outcome])).toEqual([['s1', 'deferred:1 shell'], [newId, 'skipped:running']])
    expect(hold(s)).toBeUndefined()
    // the shell has finished: the old list does not hold the next turn, which brings its own
    s.duringFork = undefined
    await s.turn()
    await settle()
    expect(s.forks).toBe(2)
    expect(s.loads).toHaveLength(1)
    expect(log(s).at(-1)).toMatchObject({ session: newId, outcome: 'cleared' })
  })
}

test('/clear and a new turn during the fork, nothing running, same row count → stale, no load, no hold', async () => {
  const s = world()
  s.duringFork = async () => {
    await s.end('clear')
    s.id = 'B'
    await s.turn()
  }
  await s.turn()
  await settle()
  expect(s.loads).toHaveLength(0)
  expect(log(s).map(e => [e.session, e.outcome])).toEqual([['s1', 'stale'], ['B', 'skipped:running']])
  expect(hold(s)).toBeUndefined()
  expect(hold(s, 'B')).toBeUndefined()
})

// A rewind and a new turn can land on the very same row count: the turn end itself says the conversation moved.
for (const [name, end] of [['a quiet turn', TURN], ['an interrupted turn', CUT]] as const) {
  test(`rewind to the same row count with ${name} during the fork → stale, no load, no hold; the next quiet turn clears`, async () => {
    const s = world()
    s.duringFork = () => s.turn(end)
    await s.turn()
    await settle()
    expect(s.loads).toHaveLength(0)
    expect(log(s)[0].outcome).toBe('stale')
    expect(hold(s)).toBeUndefined()
    expect(s.store.has(claimKey('s1'))).toBe(false)
    s.duringFork = undefined
    await s.turn()
    await settle()
    expect(s.loads).toHaveLength(1)
  })
}

test("a subagent's turn end during the fork does not make the run stale", async () => {
  const s = world()
  s.duringFork = () => s.turn(AGENT_TURN)
  await s.turn()
  await settle()
  expect(s.loads).toHaveLength(1)
})

// ---- a session that ends with a run a reload killed ----

for (const reason of ['clear', 'other']) {
  test(`session.end (${reason}) after a reload killed the run closes its pending entry as interrupted`, async () => {
    const s = world()
    s.duringFork = () => new Promise(() => {})
    await s.turn()
    await settle()
    s.register()
    await s.end(reason)
    expect(log(s)[0].outcome).toBe('interrupted')
    expect(hold(s)).toBeUndefined()
  })
}

test('session.end leaves another session’s pending entry, and writes no log when none is pending', async () => {
  const peer = { id: 'peer', ts: START, session: 'other', percent: 40, threshold: 30, decision: 'clear', outcome: 'pending' }
  const s = world({ store: { [LOG_KEY]: [peer] } })
  await s.end('other')
  expect(log(s)).toEqual([peer])
  expect(s.order).not.toContain(`set ${LOG_KEY}`)
})

// ---- the claim survives a reload ----

test('the module reloaded during a fork: a second turn end starts no second fork', async () => {
  const s = world()
  let done = () => {}
  s.duringFork = () => new Promise<void>(r => { done = r })
  await s.turn()
  await settle()
  s.register()
  await s.turn()
  await settle()
  expect(s.forks).toBe(1)
  expect(log(s).map(e => e.outcome)).toEqual(['pending', 'skipped:running'])
  done()
  await settle()
  expect(s.loads).toHaveLength(1)
})

test('after the claim expires the orphaned pending entry reads interrupted, with no hold, and a later turn clears', async () => {
  const s = world()
  // the run that never comes back: a reload killed it
  s.duringFork = () => new Promise(() => {})
  await s.turn()
  await settle()
  s.duringFork = undefined
  s.register()
  s.now += CLAIM_TTL_MS
  await s.turn()
  await settle()
  expect(log(s)[0].outcome).toBe('interrupted')
  expect(hold(s)).toBeUndefined()
  expect(s.forks).toBe(2)
  expect(s.loads).toHaveLength(1)
  expect(log(s)[1].outcome).toBe('cleared')
})

test('an orphaned pending entry is closed as interrupted also when the row is off by then', async () => {
  const s = world({
    options: { auto_clear_enabled: false },
    store: {
      [LOG_KEY]: [{ id: 'old', ts: 1, session: 's1', percent: 40, threshold: 30, decision: 'clear', outcome: 'pending' },
        { id: 'peer', ts: 2, session: 'other', percent: 40, threshold: 30, decision: 'clear', outcome: 'pending' }],
    },
  })
  await s.turn()
  await settle()
  expect(log(s).map(e => e.outcome)).toEqual(['interrupted', 'pending', 'skipped:off'])
  expect(hold(s)).toBeUndefined()
})

test('a run whose claim another run took does not load', async () => {
  const s = world()
  s.duringFork = () => { s.store.set(claimKey('s1'), { owner: 'someone else', ts: s.now }) }
  await s.turn()
  await settle()
  expect(s.loads).toHaveLength(0)
  expect(log(s)[0].outcome).toBe('interrupted')
  expect(hold(s)).toBeUndefined()
  expect(s.store.get(claimKey('s1'))).toMatchObject({ owner: 'someone else' })
})

test("another session's live claim does not hold this one", async () => {
  const s = world({ store: { [claimKey('other')]: { owner: 'x', ts: START } } })
  await s.turn()
  await settle()
  expect(s.forks).toBe(1)
})

test('AC-4 clear-skipped: a session.load hook vetoed → conversation kept, recap re-kept, latch', async () => {
  const s = world({ load: 'skip' })
  await s.turn()
  await settle()
  expect(log(s)[0].outcome).toBe('clear-skipped:vetoed')
  expect(s.store.get(RECAP_KEY)).toMatchObject({ text: 'HANDOFF TEXT' })
  expect(hold(s)).toMatchObject({ kind: 'latch', outcome: 'clear-skipped:vetoed' })
})

test('AC-4 clear-failed: load rejects → first line logged, recap re-kept, latch', async () => {
  const s = world({ load: 'reject' })
  await s.turn()
  await settle()
  expect(log(s)[0].outcome).toBe('clear-failed:load refused')
  expect(s.store.get(RECAP_KEY)).toMatchObject({ text: 'HANDOFF TEXT' })
  expect(hold(s)).toMatchObject({ kind: 'latch' })
})

test('error: a throw inside the run → error outcome and latch', async () => {
  const s = world()
  s.$.session.info = async () => { throw new Error('no info') }
  await s.turn()
  await settle()
  expect(log(s)[0].outcome).toBe('error:no info')
  expect(hold(s)).toMatchObject({ kind: 'latch', outcome: 'error:no info' })
})

test('AC-5 two consecutive turns above T after clear-failed → exactly one fork', async () => {
  const s = world({ load: 'reject' })
  await s.turn()
  await settle()
  await s.turn()
  await s.turn()
  await settle()
  expect(s.forks).toBe(1)
  expect(log(s).map(e => e.decision)).toEqual(['clear', 'skipped:latched', 'skipped:latched'])
})

test('AC-10 after a clear the stored recap carries the new session id', async () => {
  const s = world()
  await s.turn()
  await settle()
  expect(s.store.get(RECAP_KEY)).toMatchObject({ text: 'HANDOFF TEXT', sessionId: 'new1' })
})

test('after a clear the denials atom is refilled from the store', async () => {
  const kept = [{ id: 'd1', ts: 1, tool: 'Bash', call: 'rm -rf x', reason: 'why', source: 'guard' }]
  const s = world({ store: { 'session.denials': kept } })
  await s.turn()
  await settle()
  expect(s.cells.get('session.guard')).toEqual({ denials: kept })
})

// ---- /auto-clear writes the /config row ----

test('on, off and <n> write this plugin’s /config row and no stored value', async () => {
  const s = world({ options: {} })
  expect((await s.run('on')).text).toBe('auto-clear: on, threshold 30%')
  expect((await s.run('60')).text).toBe('auto-clear: on, threshold 60%')
  expect((await s.run('45%')).text).toBe('auto-clear: on, threshold 45%')
  expect((await s.run('off')).text).toBe('auto-clear: off, threshold 45%')
  expect(s.sets).toEqual([
    { key: ENABLED_ROW, value: true },
    { key: THRESHOLD_ROW, value: 60 },
    { key: THRESHOLD_ROW, value: 45 },
    { key: ENABLED_ROW, value: false },
  ])
  expect(s.store.has('auto-clear.config')).toBe(false)
})

test('invalid, out of range and reset write nothing', async () => {
  const s = world()
  for (const bad of ['abc', '4', '96', 'reset']) expect((await s.run(bad)).text).toMatch(/^auto-clear: not changed/)
  expect(s.store.writes).toBe(0)
  expect(s.sets).toEqual([])
})

test('a denied write answers not changed with the reason', async () => {
  const s = world({ options: {} })
  s.deny = 'managed by your organization'
  expect((await s.run('on')).text).toBe('auto-clear: not changed: managed by your organization')
  expect((await s.run('50')).text).toBe('auto-clear: not changed: managed by your organization')
})

test('a row that keeps another value is reported as that value', async () => {
  const s = world({ options: {} })
  s.keep = true
  expect((await s.run('on')).text).toBe('auto-clear: off, threshold 30% (asked for on, /config kept off)')
  expect((await s.run('60')).text).toBe('auto-clear: off, threshold 30% (asked for 60%, /config kept 30%)')
})

test('on releases the hold before the config write, which reloads the module', async () => {
  const s = world({ store: { [holdKey('s1')]: LATCH, [holdKey('other')]: { ...LATCH, session: 'other' } } })
  await s.run('on')
  expect(hold(s)).toBeUndefined()
  expect(hold(s, 'other')).toBeDefined()
  expect(s.order.indexOf(`delete ${holdKey('s1')}`)).toBeGreaterThanOrEqual(0)
  expect(s.order.indexOf(`delete ${holdKey('s1')}`)).toBeLessThan(s.order.indexOf(`config ${ENABLED_ROW}`))
  expect(s.order.slice(s.order.indexOf(`config ${ENABLED_ROW}`) + 1)).toEqual([])
})

test('AC-8 /auto-clear status shows on/off, threshold, context, last check and this session’s hold', async () => {
  const s = world({ store: { [holdKey('s1')]: LATCH } })
  await s.turn()
  await settle()
  const t = (await s.run('status')).text!
  expect(t).toContain('auto-clear: on, threshold 30%')
  expect(t).toContain('context: 40%')
  expect(t).toContain('skipped:latched')
  expect(t).toContain('held after clear-failed:x')
  expect(t).not.toContain('enabled from')
  expect(s.forks).toBe(0)
})

test('context % is tokens over rawMaxTokens: log, toast and status all show 28', async () => {
  const s = world({ percent: 11.2, tokens: 112000, rawMaxTokens: 400000, options: { auto_clear_enabled: true, auto_clear_threshold: 25 } })
  await s.turn()
  await settle()
  expect(log(s)[0]).toMatchObject({ percent: 28, threshold: 25, decision: 'clear' })
  expect(s.toasts.some(t => t.includes('28% ≥ 25%'))).toBe(true)
  expect((await s.run('status')).text).toContain('context: 28%')
})

test('normal path calls usage once, with {breakdown:"summary"}', async () => {
  const s = world({ percent: 11.2, tokens: 112000, rawMaxTokens: 400000, options: { auto_clear_enabled: true, auto_clear_threshold: 25 } })
  await s.turn()
  await settle()
  expect(s.usageCalls).toEqual([{ breakdown: 'summary' }])
})

test('no breakdown in the context: context.percent, one usage call', async () => {
  const s = world({ percent: 11.2, tokens: 112000, options: { auto_clear_enabled: true, auto_clear_threshold: 25 } })
  await s.turn()
  await settle()
  expect(log(s)[0]).toMatchObject({ percent: 11, decision: 'below' })
  expect(s.forks).toBe(0)
  expect(s.usageCalls).toEqual([{ breakdown: 'summary' }])
})

for (const fail of ['reject', 'sync', 'nocontext', 'empty'] as const) {
  test(`breakdown ${fail}: one plain usage() fallback, context.percent, no fork, no error`, async () => {
    const s = world({ percent: 11.2, tokens: 112000, breakdownFail: fail, options: { auto_clear_enabled: true, auto_clear_threshold: 25 } })
    await s.turn()
    await settle()
    expect(log(s)[0]).toMatchObject({ percent: 11, decision: 'below' })
    expect(s.forks).toBe(0)
    expect(s.usageCalls.slice(0, 2)).toEqual([{ breakdown: 'summary' }, undefined])
    expect(s.usageCalls).toHaveLength(2)
  })
}

test('both usage calls failing reads as unreadable and never throws', async () => {
  const s = world({ breakdownFail: 'reject', plainFail: true, options: { auto_clear_enabled: true, auto_clear_threshold: 25 } })
  await s.turn()
  await settle()
  expect(s.forks).toBe(0)
  expect((await s.run('status')).text).toContain('auto-clear: on')
})

test('status shows a deferral as the last check', async () => {
  const s = world()
  await s.turn(TURN, [SHELL])
  expect((await s.run('status')).text).toContain('40%, deferred:1 shell')
})

test('AC-8 /auto-clear log: headless returns the log text, interactive opens the board and returns one line', async () => {
  const s = world({ surfaces: [], store: { [LOG_KEY]: [{ id: 'a', ts: 1, session: 's', percent: 34, threshold: 30, decision: 'clear', outcome: 'cleared', tokensBefore: 341200, tokensAfter: 18400 }] } })
  expect((await s.run('log')).text).toMatch(/34% vs 30%  clear → cleared  ctx 341200 → 18400/)
  expect(s.opened).toEqual([])
})

for (const surface of SURFACES) {
  test(`AC-8 /auto-clear log on ${surface} opens the board and answers one line`, async () => {
    const s = world({ surfaces: [surface] })
    const r = await s.run('log')
    expect(s.opened).toHaveLength(1)
    expect(r.text).toBe('Clears opened on the board.')
  })
}


const SEVEN = [
  '1. Goal: ship the band', '2. Direction:', '- run tests', '3. In progress: editing', '4. Decisions:', '- parser shipped in 4608837a',
  '- keep atoms', '5. Open:', '- flaky', '6. Corrections:', '- never sed', '7. Facts:', '- 1012 pass',
].join('\n')
const handoffCell = (s: { cells: Map<string, unknown> }) => s.cells.get('session.handoff') as any
// the Text rows of the band, in order, with the next() child left out
const bandRows = async (s: any) => {
  const out: any = await s.handlers.get('ui.render')!(s.$, { props: {} }, async () => 'NEXT')
  if (!out || out === 'NEXT') return out
  const kids = out.children.flat(2)
  return { rows: kids.filter((c: any) => c?.type === 'Text'), tail: kids.at(-1) }
}

test('session.handoff: a successful clear sets the journal band; row and toast unchanged', async () => {
  const s = world({ fork: { isAnswered: true, text: SEVEN } })
  await s.turn()
  await settle()
  const j = handoffCell(s)
  expect(j.goal).toBe('ship the band')
  expect(new Set(j.lines.map((l: any) => l.mark))).toEqual(new Set(['!', '•', '×', '–']))
  expect(s.loads[0].messages[0].text.startsWith(HANDOFF_HEADER)).toBe(true)
  expect(s.loads[0].messages[0].text).toContain(SEVEN)
  expect(s.toasts.some(t => t.includes('context cleared'))).toBe(true)
  const b = await bandRows(s)
  expect(b.rows[0].children).toEqual(['handoff: ship the band'])
  expect(b.rows.every((r: any) => r.props.dimColor === true && r.props.wrap === 'truncate-end')).toBe(true)
  expect(b.rows[1].children).toEqual(['! never sed'])
  expect(b.tail).toBe('NEXT')
})

test('session.handoff: a recap with no recognisable sections shows the dim /last-recap line', async () => {
  const s = world({ fork: { isAnswered: true, text: 'just prose, no numbered sections' } })
  await s.turn()
  await settle()
  const b = await bandRows(s)
  expect(b.rows[0].children).toEqual(['handoff'])
  expect(b.rows).toHaveLength(2)
  expect(b.rows[1].children).toEqual(['/last-recap shows the handoff'])
  expect(b.rows[1].props.dimColor).toBe(true)
})

test('session.handoff: no band on load reject, load skip, fork not answered, stale', async () => {
  for (const w of [
    { load: 'reject' as const },
    { load: 'skip' as const },
    { fork: { isAnswered: false, reason: 'x' } },
  ]) {
    const s = world({ fork: { isAnswered: true, text: SEVEN }, ...w })
    await s.turn()
    await settle()
    expect(handoffCell(s)).toBeUndefined()
  }
  const s = world({ fork: { isAnswered: true, text: SEVEN } })
  s.duringFork = () => void (s.rowCount = 9)
  await s.turn()
  await settle()
  expect(s.loads).toHaveLength(0)
  expect(handoffCell(s)).toBeUndefined()
})

test('session.handoff: no band when no surface is left after the swap', async () => {
  const s = world({ fork: { isAnswered: true, text: SEVEN } })
  s.duringFork = () => void (s.$.session.surfaces = async () => [])
  await s.turn()
  await settle()
  expect(s.loads).toHaveLength(1)
  expect(handoffCell(s)).toBeUndefined()
})

test('session.handoff: prompt.submit and Esc clear it and pass the event on once; no band means no write', async () => {
  for (const [event, e] of [['prompt.submit', { wait: false }], ['ui.key', { key: 'escape' }]] as const) {
    const s = world({ fork: { isAnswered: true, text: SEVEN } })
    await s.turn()
    await settle()
    expect(handoffCell(s)).toBeTruthy()
    let calls = 0
    const r = await s.handlers.get(event)!(s.$, e, async (x: unknown) => (calls++, x))
    expect(calls).toBe(1)
    expect(r).toBe(e)
    expect(handoffCell(s)).toBeNull()
    expect(await bandRows(s)).toBe('NEXT')
  }
  const s = world()
  const set = s.$.state.set
  let writes = 0
  s.$.state.set = async (...a: any[]) => (writes++, set(...a))
  await s.handlers.get('prompt.submit')!(s.$, { wait: true }, async (x: unknown) => x)
  expect(writes).toBe(0)
})

test('AC-11 /handoff output is unchanged (compact.test.ts holds the rest): recapNow still keeps the text it returns', async () => {
  const s = world({ surfaces: [], fork: { isAnswered: true, text: 'RECAP' } })
  // nothing running: the module keeps the last Stop list it saw
  await s.stop([])
  const r = await recapNow(s.$)
  expect(r).toEqual({ text: 'RECAP' })
  expect(s.store.get(RECAP_KEY)).toMatchObject({ text: 'RECAP' })
})
