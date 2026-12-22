import { test, expect } from 'claude-code/testing'
import type { On } from 'claude-code'

import { HOOK_LABELS } from './logic.ts'
import { register } from './mod.tsx'
import { sessionAt } from './testkit.ts'

// Each recording hook is made to fail; its own label must be what `trophy.errors` holds afterwards.

const START = { cwd: '/w', surface: 'terminal', isInteractive: true } as const
const TURN = { answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as const
const PANE_PROPS = { title: 't', isFocused: true, bodyColumns: 80, placement: 'inline', scroll: { bodyRows: 20 }, view: {} } as any
const BAND_PROPS = { hasSurvey: false, isWorking: false, maxRows: 5, bodyColumns: 80 } as any

// One key at a time, so the `.catch` can still read and write `trophy.errors`.
type Fault = { get?: string; set?: string; state?: string }

const fixture = (on: On) => {
  const fault: Fault = {}
  const store = new Map<string, unknown>()
  on('store.get', (_$, e) => (e.key === fault.get ? { deny: 'fault' } : { value: store.get(e.key) }))
  on('store.set', (_$, e) => {
    if (e.key === fault.set) return { deny: 'fault' }
    store.set(e.key, JSON.parse(JSON.stringify(e.value)))
    return { value: undefined }
  })
  on('state.get', (_$, e, next) => (e.key === fault.state ? { deny: 'fault' } : next(e)))
  sessionAt(on)
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ deny: 'no usage' }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('command.run', () => ({ text: 'beneath' }))
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  on('turn.complete', () => ({ text: 'done' }))
  on('tool.call', () => ({ result: 'ran' }))
  on('ui.render', () => ({ type: 'Box', props: {}, children: [] }) as never)
  on('ui.toast', () => ({ value: undefined }))
  on('fs.write', () => ({ value: undefined }))
  return { fault, store }
}

const submit = ($: any, text: string) => $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })
const command = ($: any, name: string, args = '') => $.command.run({ command: name, args, presentation: { isFullscreen: false, columns: 80 } })
const pane = ($: any, requestId: string) => $.ui.mount({ plugin: 'trophy', surface: 'terminal', component: 'Pane', requestId, props: PANE_PROPS })

type Row = { label: string; fault: Fault; fire: ($: any) => Promise<unknown>; prepare?: ($: any) => Promise<unknown>; noStart?: boolean }

const ENGINE: Row[] = [
  { label: 'session.start', fault: { set: 'trophy.installId' }, noStart: true, fire: $ => $.session.start(START) },
  { label: 'tool.call.skill', fault: { set: 'trophy.uses' }, fire: $ => $.tool.call({ tool: 'Skill', skill: 'think:grill' }) },
  { label: 'tool.call.mcp', fault: { state: 'active' }, fire: $ => $.tool.call({ tool: 'mcp__plugin_graph_x__y' }) },
  { label: 'command.run.trophy-bug', fault: { state: 'lang' }, fire: $ => command($, 'trophy-bug') },
  { label: 'command.run.achievements', fault: { state: 'tab' }, fire: $ => command($, 'achievements') },
  { label: 'command.run.trophy-telemetry', fault: { set: 'trophy.consent' }, fire: $ => command($, 'trophy-telemetry', 'off') },
  { label: 'prompt.submit', fault: { set: 'trophy.uses' }, fire: $ => submit($, '/think:grill') },
  { label: 'turn.complete', fault: { set: 'trophy.triggers' }, prepare: $ => submit($, 'grill me'), fire: $ => $.turn.complete(TURN) },
  { label: 'ui.render.pane', fault: { get: 'trophy.unlocked' }, fire: $ => pane($, 'trophy') },
  { label: 'ui.render.band', fault: { state: 'active' }, fire: $ => $.ui.mount({ plugin: 'trophy', surface: 'terminal', component: 'AbovePrompt', props: BAND_PROPS }) },
  { label: 'ui.render.batch-pane', fault: { get: 'trophy.installId' }, fire: $ => pane($, 'trophy-batch') },
]

const STATE_SET = ['graph', 'teams', 'harness']
const LABELS = [...ENGINE.map(r => r.label), ...STATE_SET.map(p => `state.set.${p}`)]

const recorded = (label: string) => [{ day: '2026-10-07', hook: label, reason: 'error' }]

for (const row of ENGINE) {
  test(`hook label: ${row.label}`, async ($, on) => {
    const f = fixture(on)
    if (!row.noStart) await $.session.start(START)
    await row.prepare?.($)
    expect(f.store.get('trophy.errors')).toBeUndefined()

    Object.assign(f.fault, row.fault)
    await row.fire($)

    expect(f.store.get('trophy.errors')).toEqual(recorded(row.label))
  })
}

// The hooks `register` puts on a fake `on`, each with its own `.catch` handler.
const captured = () => {
  const hooks: { event: string; filter: any; body: any; handler: any }[] = []
  register(
    ((event: string, ...rest: any[]) => {
      const hook = { event, filter: rest.length > 1 ? rest[0] : undefined, body: rest[rest.length - 1], handler: undefined as any }
      hooks.push(hook)
      return { catch: (h: any) => (hook.handler = h) }
    }) as never,
    {} as never,
  )
  return hooks
}

// Just what a `.catch` handler uses.
const catchWorld = () => {
  const store = new Map<string, unknown>()
  const $ = {
    store: { get: async (k: string) => store.get(k), set: async (k: string, v: unknown) => void store.set(k, v) },
    clock: { now: async () => Date.parse('2026-10-07T09:00:00Z') },
  }
  return { store, $ }
}

// These three skip the engine's own dispatch (the test `$` cannot set another plugin's state): the body and the
// `.catch` handler of one registration are run by hand, so a wrong event filter or routing is not seen here.
for (const plugin of STATE_SET) {
  test(`hook label: state.set.${plugin}`, async () => {
    const hook = captured().find(h => h.event === 'state.set' && h.filter?.plugin === plugin)!
    const { store, $ } = catchWorld()
    expect(store.get('trophy.errors')).toBeUndefined()

    const error = await hook.body($, { plugin, key: 'outcome', value: null }, async () => {
      throw new Error('fault')
    }).then(() => undefined, (e: unknown) => e)
    await hook.handler($, {}, Object.assign(async () => ({}), { error }))

    expect(store.get('trophy.errors')).toEqual(recorded(`state.set.${plugin}`))
  })
}

test('the table names every hook label that records, and only 14 handlers record, each its own', async () => {
  const silent = ['session.attach', 'session.measure']
  expect([...LABELS].sort()).toEqual(HOOK_LABELS.filter(l => !silent.includes(l)).sort())

  // Catches a further hook that reuses a label, which no row above would fire.
  const stored: string[] = []
  for (const hook of captured()) {
    const { store, $ } = catchWorld()
    await hook.handler?.($, {}, Object.assign(async () => ({}), { error: new Error('fault') }))
    const errors = store.get('trophy.errors') as { hook: string }[] | undefined
    if (errors) stored.push(errors[0]!.hook)
  }
  expect(stored).toHaveLength(14)
  expect(new Set(stored).size).toBe(14)
})
