import { test, expect } from 'claude-code/testing'
import type { On } from 'claude-code'

import { CONSENT_VERSION } from './logic.ts'
import * as logic from './logic.ts'
import { memoryStore, sessionAt } from './testkit.ts'

const START = { cwd: '/w', surface: 'terminal', isInteractive: true } as const
const PROMPT = { wait: false, origin: { kind: 'composer' } } as any
const TURN = { answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as const

// What the engine answers a register in a process with no session bound.
const UNBOUND =
  'is not available in this mode: no session is bound in this process (the REPL has not mounted and no headless session is built); catch it and carry on'

const SEED = {
  'trophy.consent': 'yes',
  'trophy.consentVersion': CONSENT_VERSION,
  'trophy.uses': [{ skill: 'think:grill', plugin: 'think', day: '2026-10-01', session: 's', ts: 1 }],
}

// `refuse` names the commands whose register the engine refuses.
const fixture = (on: On, refuse: (name: string) => boolean) => {
  const store = memoryStore(on, SEED)
  sessionAt(on)
  const seen = { fetch: 0, toast: 0 }
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('command.register', (_$, e) =>
    refuse(e.name) ? { deny: `$.command.register (${e.name}) ${UNBOUND}` } : { value: { command: e.name } },
  )
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  on('turn.complete', () => ({ text: 'done' }))
  on('tool.call', { tool: 'Skill' }, () => ({ result: 'ran' }))
  on('ui.toast', () => {
    seen.toast += 1
    return { value: undefined }
  })
  on('http.fetch', () => {
    seen.fetch += 1
    return { value: { status: 200, ok: true, headers: {}, text: '' } }
  })
  on('fs.write', () => ({ value: undefined }))
  on('session.usage', () => ({ deny: 'no usage' }))
  return { store, seen, before: JSON.stringify([...store]) }
}

const idleAfterStart = async ($: any, f: ReturnType<typeof fixture>) => {
  expect(await $.session.start(START)).toEqual({ cwd: '/w' })
  expect(f.store.get('trophy.errors') ?? []).toEqual([])
  expect(f.seen.fetch).toBe(0)
  expect(JSON.stringify([...f.store])).toBe(f.before)

  expect(await $.tool.call({ tool: 'Skill', skill: 'think:grill' })).toEqual({ result: 'ran' })
  expect(await $.prompt.submit({ text: 'brainstorm this', ...PROMPT })).toEqual({ text: 'brainstorm this' })
  expect(await $.turn.complete(TURN)).toEqual({ text: 'done' })
  expect(f.store.get('trophy.triggers')).toBeUndefined()
  expect(f.seen.toast).toBe(0)
  expect(JSON.stringify([...f.store])).toBe(f.before)
}

test('a start with no session bound throws nothing, writes nothing and fetches nothing', async ($, on) => {
  const f = fixture(on, () => true)
  await idleAfterStart($, f)
})

test('one refused register still leaves the mod idle', async ($, on) => {
  const f = fixture(on, name => name === 'trophy-bug')
  await idleAfterStart($, f)
})

test('a hook that fails is kept as a hook label and a fixed code, never a message', async ($, on) => {
  const map = new Map<string, unknown>(Object.entries({ 'trophy.consent': 'no', 'trophy.consentVersion': CONSENT_VERSION }))
  on('store.get', (_$, e) => ({ value: map.get(e.key) }))
  on('store.set', (_$, e) => {
    if (e.key === 'trophy.uses') return { deny: 'disk full at /home/alice/secret' }
    map.set(e.key, JSON.parse(JSON.stringify(e.value)))
    return { value: undefined }
  })
  on('store.delete', () => ({ value: undefined }))
  on('store.keys', () => ({ value: [...map.keys()] }))
  sessionAt(on)
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('tool.call', { tool: 'Skill' }, () => ({ result: 'ran' }))
  on('fs.write', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.usage', () => ({ deny: 'no usage' }))

  await $.session.start(START)
  expect(await $.tool.call({ tool: 'Skill', skill: 'think:grill' })).toEqual({ result: 'ran' })

  expect(map.get('trophy.errors')).toEqual([{ day: '2026-10-07', hook: 'tool.call.skill', reason: 'error' }])
  expect(JSON.stringify(map.get('trophy.errors'))).not.toContain('alice')
})

const NAMES = [
  'session.start', 'tool.call.skill', 'tool.call.mcp', 'state.set.graph', 'state.set.teams', 'state.set.harness',
  'command.run.trophy-bug', 'command.run.achievements', 'command.run.trophy-telemetry', 'prompt.submit', 'turn.complete',
  'session.attach', 'session.measure', 'ui.render.pane', 'ui.render.band', 'ui.render.batch-pane',
]

test('HOOK_LABELS names all 16 hook sites, each once', () => {
  const labels = (logic as any).HOOK_LABELS as readonly string[]
  expect([...labels].sort()).toEqual([...NAMES].sort())
  expect(new Set(labels).size).toBe(16)
})

test('buildBatch turns a hook label outside the set into unknown and never sends a message', () => {
  const DAY = '2026-10-12'
  const { batch } = logic.buildBatch(
    {
      installId: 'i', uses: [], triggers: {}, unlocked: {}, plugins: {}, failures: [],
      errors: [
        { day: DAY, message: 'boom at /home/alice/secret is not available in this mode' },
        { day: DAY, hook: 'session.start', reason: 'unavailable' },
        { day: DAY, hook: 'session.start', reason: 'unavailable' },
        { day: DAY, hook: 'bogus', reason: 'x' },
      ],
    },
    DAY,
  )
  expect(batch.map(e => e.event)).not.toContain('$exception')
  const props = batch.filter(e => e.event === 'diag_hook_error').map(e => e.properties)
  expect(props).toContainEqual({ hook: 'unknown', reason: 'unavailable', count: 1, day: DAY, $process_person_profile: false })
  expect(props).toContainEqual({ hook: 'session.start', reason: 'unavailable', count: 2, day: DAY, $process_person_profile: false })
  expect(props).toContainEqual({ hook: 'unknown', reason: 'error', count: 1, day: DAY, $process_person_profile: false })
  expect(props).toHaveLength(3)
  const raw = JSON.stringify(batch)
  for (const s of ['alice', 'secret', 'not available', 'bogus']) expect(raw).not.toContain(s)
})
