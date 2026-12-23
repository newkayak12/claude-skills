import { test, expect } from 'claude-code/testing'

import { register } from './autoclear.tsx'
import { recapNow } from './compact.tsx'
import { HANDOFF_HEADER, CONFIG_KEY, HOLD_KEY, LOG_KEY } from './autoclear-logic.ts'
import { SURFACES } from './testkit.ts'
import type { Surface } from './testkit.ts'

// autoclear.tsx is not a hooks module the engine scans until mod.tsx wires it, so these tests drive its
// handlers with a hand-made `$` (as statusline.test.ts does) and count every call.
const TURN = { reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false, turnId: 't' } as never
const AGENT_TURN = { ...(TURN as object), agentId: 'a1' } as never
const RECAP_KEY = 'recap.project:/proj'
const OLD = { text: 'OLD', ts: 1, sessionId: 's1' }
const settle = () => new Promise(r => setTimeout(r, 30))

type World = {
  surfaces?: readonly Surface[]
  percent?: number
  tokens?: number
  fork?: { isAnswered: boolean; text?: string; reason?: string }
  load?: 'ok' | 'skip' | 'reject'
  status?: string
  forkMs?: number
  store?: Record<string, unknown>
  options?: Record<string, unknown>
}

// guardWorld's engine plus the calls the watcher makes; counts every fork and load.
const world = (w: World = {}) => {
  const store = Object.assign(
    new Map<string, unknown>(Object.entries({ [RECAP_KEY]: OLD, [CONFIG_KEY]: { auto_clear_enabled: true }, ...w.store })),
    { writes: 0 },
  )
  const cells = new Map<string, unknown>()
  const s = {
    store, forks: 0, loads: [] as any[], toasts: [] as string[], opened: [] as unknown[], rows: 5, id: 's1',
    percent: w.percent ?? 40, tokens: w.tokens ?? 400, status: w.status ?? ('idle' as string),
    fork: w.fork ?? { isAnswered: true, text: 'HANDOFF TEXT' }, load: w.load ?? 'ok', changeRowsOnFork: false,
    $: undefined as any, turn: undefined as unknown as (e: unknown) => Promise<unknown>,
    run: undefined as unknown as (args?: string) => Promise<{ text?: string }>,
  }
  const surfaces = w.surfaces ?? ['terminal']
  s.$ = {
    clock: { now: async () => Date.parse('2026-12-23T09:00:00Z') },
    store: {
      get: async (k: string) => (store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) : undefined),
      set: async (k: string, v: unknown) => void (store.writes++, store.set(k, JSON.parse(JSON.stringify(v)))),
      delete: async (k: string) => void store.delete(k),
    },
    state: {
      get: async (a: any) => ({ value: cells.get(`${a.plugin}.${a.key}`), version: 1 }),
      set: async (a: any) => (cells.set(`${a.plugin}.${a.key}`, a.value), { isSet: true, version: 2 }),
    },
    ui: { toast: (t: string) => void s.toasts.push(t), open: async (o: unknown) => void s.opened.push(o) },
    model: {
      fork: async () => {
        s.forks++
        if (w.forkMs) await new Promise(r => setTimeout(r, w.forkMs))
        if (s.changeRowsOnFork) s.rows++
        return s.fork
      },
    },
    session: {
      surfaces: async () => surfaces,
      id: async () => s.id,
      root: async () => '/proj',
      usage: async () => ({ context: { window: 1000, tokens: s.tokens, percent: s.percent } }),
      messages: async () => Array.from({ length: s.rows }, () => ({ role: 'user' })),
      info: async () => ({ state: { status: s.status } }),
      load: async (e: unknown) => {
        s.loads.push(e)
        if (s.load === 'reject') throw new Error('load refused\nsecond line')
        if (s.load === 'skip') return { skip: 'vetoed' }
        return { id: 'new1' }
      },
    },
  }
  const handlers = new Map<string, (...a: any[]) => Promise<any>>()
  const on: any = (event: string, m: any, h?: any) => {
    handlers.set(event + (typeof m === 'object' && m.command ? `:${m.command}` : ''), h ?? m)
    return { catch: () => undefined }
  }
  register(on, (w.options ?? {}) as never)
  s.turn = e => handlers.get('turn.complete')!(s.$, e, async (x: any) => ({ text: x.answer }))
  s.run = async args => handlers.get('command.run:auto-clear')!(s.$, { args: args ?? '' }, async () => undefined)
  return s
}
const log = (s: { store: Map<string, unknown> }) => (s.store.get(LOG_KEY) ?? []) as any[]
const hold = (s: { store: Map<string, unknown> }) => s.store.get(HOLD_KEY) as any

test('AC-1 at or over the threshold: one fork, one load with the handoff row, log cleared, tokensAfter on the next turn', async () => {
  const s = world()
  await s.turn(TURN)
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
  // the new conversation's first answer turn: its context is the "after"
  s.id = 'new1'
  s.percent = 3
  s.tokens = 30
  await s.turn(TURN)
  await settle()
  expect(log(s)[0].tokensAfter).toBe(30)
  expect(log(s)[1]).toMatchObject({ decision: 'below' })
  expect(hold(s)).toBeUndefined()
  expect(s.forks).toBe(1)
})

test('floor: the new context is still over the threshold → floor hold, the next turn is skipped:floor', async () => {
  const s = world()
  await s.turn(TURN)
  await settle()
  s.id = 'new1'
  s.percent = 35
  await s.turn(TURN)
  await s.turn(TURN)
  await settle()
  expect(hold(s)).toMatchObject({ kind: 'floor', session: 'new1', threshold: 30, percent: 35 })
  expect(log(s).map(e => e.decision)).toEqual(['clear', 'skipped:floor', 'skipped:floor'])
  expect(s.forks).toBe(1)
})

test('below the threshold: no fork, no load, logged below', async () => {
  const s = world({ percent: 10 })
  await s.turn(TURN)
  await settle()
  expect(s.forks).toBe(0)
  expect(s.loads).toHaveLength(0)
  expect(log(s)).toMatchObject([{ decision: 'below', outcome: 'below' }])
})

test('AC-2 handoff-failed: no load, recap and lessons unchanged, latch', async () => {
  const s = world({ fork: { isAnswered: false, reason: 'aborted' }, store: { 'lessons.project:/proj': ['keep'] } })
  await s.turn(TURN)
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

test('AC-3 skipped:headless: no fork, no log entry', async () => {
  const s = world({ surfaces: [] })
  await s.turn(TURN)
  await settle()
  expect(s.forks).toBe(0)
  expect(log(s)).toEqual([])
})

test('AC-3 skipped:surface: surfaces without terminal → no fork, logged', async () => {
  const s = world({ surfaces: ['desktop', 'mobile'] })
  await s.turn(TURN)
  await settle()
  expect(s.forks).toBe(0)
  expect(log(s)[0].decision).toBe('skipped:surface')
})

test('AC-3 skipped:off: off is the default', async () => {
  const s = world({ store: { [CONFIG_KEY]: {} } })
  await s.turn(TURN)
  await settle()
  expect(s.forks).toBe(0)
  expect(log(s)[0].decision).toBe('skipped:off')
})

test('options supply enabled and threshold when the store has none', async () => {
  const s = world({ store: { [CONFIG_KEY]: {} }, options: { auto_clear_enabled: true, auto_clear_threshold: 50 }, percent: 40 })
  await s.turn(TURN)
  await settle()
  expect(log(s)[0]).toMatchObject({ decision: 'below', threshold: 50 })
})

test('AC-3 skipped:running: a second crossing while the first runs forks once', async () => {
  const s = world({ forkMs: 20 })
  await Promise.all([s.turn(TURN), s.turn(TURN)])
  await settle()
  await settle()
  expect(s.forks).toBe(1)
  expect(log(s).map(e => e.decision).sort()).toEqual(['clear', 'skipped:running'])
})

test('AC-3 skipped:floor and skipped:latched come from a stored hold', async () => {
  const floor = { kind: 'floor', session: 's1', threshold: 30, percent: 35 }
  const a = world({ store: { [HOLD_KEY]: floor } })
  await a.turn(TURN)
  await settle()
  expect(a.forks).toBe(0)
  expect(log(a)[0].decision).toBe('skipped:floor')
})

test('AC-3 skipped:latched from a stored latch', async () => {
  const s = world({ store: { [HOLD_KEY]: { kind: 'latch', session: 's1', threshold: 30, percent: 40, outcome: 'stale' } } })
  await s.turn(TURN)
  await settle()
  expect(s.forks).toBe(0)
  expect(log(s)[0].decision).toBe('skipped:latched')
})

test('AC-6 a reading under the threshold releases the hold; a different session releases it too', async () => {
  const s = world({ percent: 10, store: { [HOLD_KEY]: { kind: 'latch', session: 's1', threshold: 30, percent: 40, outcome: 'stale' } } })
  await s.turn(TURN)
  await settle()
  expect(hold(s)).toBeUndefined()
  expect(log(s)[0].decision).toBe('below')
  s.store.set(HOLD_KEY, { kind: 'latch', session: 'other', threshold: 30, percent: 40, outcome: 'stale' })
  s.percent = 40
  await s.turn(TURN)
  await settle()
  expect(s.forks).toBe(1)
})

test('AC-4 stale: rows changed during the fork → no load, recap re-kept, latch', async () => {
  const s = world()
  s.changeRowsOnFork = true
  await s.turn(TURN)
  await settle()
  expect(s.loads).toHaveLength(0)
  expect(log(s)[0].outcome).toBe('stale')
  expect(s.store.get(RECAP_KEY)).toMatchObject({ text: 'HANDOFF TEXT' })
  expect(hold(s)).toMatchObject({ kind: 'latch', outcome: 'stale' })
  expect(s.toasts.some(t => t.includes('stale'))).toBe(true)
})

test('AC-4 stale: the session is not idle after the fork → no load', async () => {
  const s = world({ status: 'busy' })
  await s.turn(TURN)
  await settle()
  expect(s.loads).toHaveLength(0)
  expect(log(s)[0].outcome).toBe('stale')
})

test('AC-4 clear-skipped: a session.load hook vetoed → conversation kept, recap re-kept, latch', async () => {
  const s = world({ load: 'skip' })
  await s.turn(TURN)
  await settle()
  expect(log(s)[0].outcome).toBe('clear-skipped:vetoed')
  expect(s.store.get(RECAP_KEY)).toMatchObject({ text: 'HANDOFF TEXT' })
  expect(hold(s)).toMatchObject({ kind: 'latch', outcome: 'clear-skipped:vetoed' })
})

test('AC-4 clear-failed: load rejects → first line logged, recap re-kept, latch', async () => {
  const s = world({ load: 'reject' })
  await s.turn(TURN)
  await settle()
  expect(log(s)[0].outcome).toBe('clear-failed:load refused')
  expect(s.store.get(RECAP_KEY)).toMatchObject({ text: 'HANDOFF TEXT' })
  expect(hold(s)).toMatchObject({ kind: 'latch' })
})

test('AC-5 two consecutive turns above T after clear-failed → exactly one fork', async () => {
  const s = world({ load: 'reject' })
  await s.turn(TURN)
  await settle()
  await s.turn(TURN)
  await s.turn(TURN)
  await settle()
  expect(s.forks).toBe(1)
  expect(log(s).map(e => e.decision)).toEqual(['clear', 'skipped:latched', 'skipped:latched'])
})

test('AC-10 after a clear the stored recap carries the new session id', async () => {
  const s = world()
  await s.turn(TURN)
  await settle()
  expect(s.store.get(RECAP_KEY)).toMatchObject({ text: 'HANDOFF TEXT', sessionId: 'new1' })
})

test('AC-8 /auto-clear on, off, <n>, <n>% write the config; invalid and out of range write nothing', async () => {
  const s = world({ store: { [CONFIG_KEY]: {} } })
  expect((await s.run('60')).text).toBe('auto-clear: threshold 60%')
  expect(s.store.get(CONFIG_KEY)).toEqual({ auto_clear_threshold: 60 })
  await s.run('45%')
  await s.run('on')
  expect(s.store.get(CONFIG_KEY)).toEqual({ auto_clear_threshold: 45, auto_clear_enabled: true })
  await s.run('off')
  expect(s.store.get(CONFIG_KEY)).toMatchObject({ auto_clear_enabled: false })
  const writes = s.store.writes
  for (const bad of ['abc', '4', '96']) expect((await s.run(bad)).text).toMatch(/^auto-clear: not changed/)
  expect(s.store.writes).toBe(writes)
})

test('/auto-clear on clears the hold', async () => {
  const s = world({ store: { [HOLD_KEY]: { kind: 'latch', session: 's1', threshold: 30, percent: 40, outcome: 'stale' } } })
  await s.run('on')
  expect(hold(s)).toBeUndefined()
})

test('/auto-clear reset deletes the stored override so /config applies, and clears the hold', async () => {
  const s = world({
    store: { [CONFIG_KEY]: { auto_clear_enabled: true, auto_clear_threshold: 60 }, [HOLD_KEY]: { kind: 'floor', session: 's1', threshold: 60, percent: 70 } },
    options: { auto_clear_enabled: false, auto_clear_threshold: 25 },
  })
  expect((await s.run('status')).text).toContain('enabled from command, threshold from command')
  const r = await s.run('reset')
  expect(r.text).toContain('auto-clear: off, threshold 25%')
  expect(s.store.has(CONFIG_KEY)).toBe(false)
  expect(hold(s)).toBeUndefined()
  expect((await s.run('status')).text).toContain('enabled from /config, threshold from /config')
  await s.turn(TURN)
  await settle()
  expect(s.forks).toBe(0)
})

test('AC-8 /auto-clear status shows on/off, threshold, context, last check and the hold', async () => {
  const s = world({ store: { [HOLD_KEY]: { kind: 'latch', session: 's1', threshold: 30, percent: 40, outcome: 'clear-failed:x' } } })
  await s.turn(TURN)
  await settle()
  const t = (await s.run('status')).text!
  expect(t).toContain('auto-clear: on, threshold 30%')
  expect(t).toContain('context: 40%')
  expect(t).toContain('skipped:latched')
  expect(t).toContain('held after clear-failed:x')
  expect(s.forks).toBe(0)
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


test('AC-11 /handoff output is unchanged (compact.test.ts holds the rest): recapNow still keeps the text it returns', async () => {
  const s = world({ surfaces: [], fork: { isAnswered: true, text: 'RECAP' } })
  const r = await recapNow(s.$)
  expect(r).toEqual({ text: 'RECAP' })
  expect(s.store.get(RECAP_KEY)).toMatchObject({ text: 'RECAP' })
})
