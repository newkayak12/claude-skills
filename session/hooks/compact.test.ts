import { test, expect } from 'claude-code/testing'

import { clockAt, guardWorld, memoryState, memoryStore } from './testkit.ts'

const NOTICE = 'smart-compact is deprecated on Claude Code 2.1.356: the built-in auto-compact covers it; /autocompact <size> sets the point.'
const NOW = Date.parse('2026-10-08T09:00:00Z')
const TURN = { reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false, turnId: 't' } as never
const ARGS = ['', '60', '60%', 'log', 'on', 'off', 'abc', '  60  ', '\t']

const run = ($: any, command: string, args = '') => $.command.run({ command, args } as never) as Promise<{ text?: string }>

test('/smart-compact is registered at session start and says it is deprecated', async ($, on) => {
  const described = new Map<string, string>()
  memoryStore(on)
  memoryState(on)
  clockAt(on)
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  on('session.surfaces', () => ({ value: ['terminal'] }))
  on('command.register', (_$: any, e: any) => {
    described.set(e.name, e.description)
    return { value: { command: e.name } }
  })
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true } as never)
  expect(described.get('smart-compact')).toMatch(/[Dd]eprecated.*\/autocompact/)
})

for (const surfaces of [['terminal'], []] as 'terminal'[][]) {
  test(`/smart-compact with any args only prints the notice (${surfaces.length ? 'interactive' : 'headless'})`, async ($, on) => {
    const store = memoryStore(on)
    on('session.surfaces', () => ({ value: surfaces }))
    let configSets = 0
    on('config.set', (_$: any, e: any) => {
      configSets++
      return { value: e.value }
    })
    for (const args of ARGS) expect((await run($, 'smart-compact', args)).text).toBe(NOTICE)
    expect(configSets).toBe(0)
    expect(store.writes).toBe(0)
  })
}

test('at 90% context a tool call and an answered turn start no handoff or compaction', async ($, on) => {
  const seen = guardWorld(on, { surfaces: ['terminal'] })
  let forks = 0
  let compacts = 0
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 100, tokens: 90, percent: 90 }, rateLimits: [] } }) as never)
  on('model.fork', () => {
    forks++
    return { value: { isAnswered: false, reason: 'unexpected' } } as never
  })
  on('command.run', { command: 'compact' }, () => {
    compacts++
    return { value: undefined } as never
  })
  on('turn.complete', (_$: any, e: any) => ({ text: e.answer }))
  await $.tool.call({ tool: 'Read', file_path: '/x' } as never)
  await $.turn.complete(TURN)
  await new Promise(r => setTimeout(r, 30))
  expect(forks).toBe(0)
  expect(compacts).toBe(0)
  expect([...seen.store.keys()].filter(k => /smart-compact|^recap\.|^lessons\./.test(k))).toEqual([])
  expect(seen.toasts.filter(t => t.includes('smart-compact'))).toEqual([])
})

test('/handoff with an unanswered fork says why and leaves the stored recap and lessons alone', async ($, on) => {
  const recap = { text: 'OLD', ts: NOW, sessionId: 's' }
  const store = memoryStore(on, { 'recap.project:/proj': recap, 'lessons.project:/proj': ['keep me'] })
  clockAt(on)
  on('session.surfaces', () => ({ value: [] }))
  on('session.root', () => ({ value: '/proj' }))
  on('session.id', () => ({ value: 'sid' }))
  on('model.fork', () => ({ value: { isAnswered: false, reason: 'aborted' } }) as never)
  expect((await run($, 'handoff')).text).toBe('no recap: aborted')
  expect(store.get('recap.project:/proj')).toEqual(recap)
  expect(store.get('lessons.project:/proj')).toEqual(['keep me'])
  expect(store.writes).toBe(0)
})

test('/handoff still answers with the recap when storing it fails', async ($, on) => {
  const store = memoryStore(on)
  store.broken = true
  clockAt(on)
  on('session.surfaces', () => ({ value: [] }))
  on('session.root', () => ({ value: '/proj' }))
  on('session.id', () => ({ value: 'sid' }))
  on('model.fork', () => ({ value: { isAnswered: true, text: 'GOAL: ship' } }) as never)
  expect((await run($, 'handoff')).text).toBe('GOAL: ship')
  expect(store.size).toBe(0)
})

const RECAP = 'GOAL: ship\n6. Corrections\n- use tabs'
// /handoff headless: the answer is the recap text, the store holds what was kept
const handoff = async ($: any, on: any, agents: unknown[], tasks: unknown[]) => {
  const store = memoryStore(on)
  clockAt(on)
  on('session.surfaces', () => ({ value: [] }))
  on('session.root', () => ({ value: '/proj' }))
  on('session.id', () => ({ value: 'sid' }))
  on('model.fork', () => ({ value: { isAnswered: true, text: RECAP } }) as never)
  on('agent.list', () => ({ value: agents }) as never)
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify(tasks), stderr: '' } }) as never)
  const text = (await run($, 'handoff')).text!
  return { text, kept: (store.get('recap.project:/proj') as { text: string }).text, lessons: store.get('lessons.project:/proj') }
}

test('a recap written while work runs lists it above the recap text, lessons still parsed', async ($, on) => {
  const r = await handoff(
    $,
    on,
    [
      { id: 'a1', status: 'running', type: 'Explore', description: 'map the hooks' },
      { id: 'x', status: 'idle', type: 'teammate', teammateId: 'rev@team', description: 'review' },
    ],
    [{ id: 't1', name: 'card 9' }],
  )
  const list = 'Running when this was written:\n- subagent: map the hooks\n- teams task: card 9\n\nIdle teammates:\n- rev@team'
  expect(r.text).toBe(`${list}\n\n${RECAP}`)
  expect(r.kept).toBe(r.text)
  expect(r.lessons).toEqual(['use tabs'])
})

test('a recap written with nothing running is the fork text unchanged, lessons parsed', async ($, on) => {
  const r = await handoff($, on, [{ id: 'a1', status: 'completed', type: 'Explore', description: 'done' }], [])
  expect(r.text).toBe(RECAP)
  expect(r.kept).toBe(RECAP)
  expect(r.lessons).toEqual(['use tabs'])
})

test('a recap stored with the old key and prewriteId fields still prints through /last-recap',async ($, on) => {
  memoryStore(on, { 'recap.project:/proj': { text: 'OLD', ts: NOW, sessionId: 's', key: '4:zz', prewriteId: 'pw' } })
  clockAt(on)
  on('session.surfaces', () => ({ value: [] }))
  on('session.root', () => ({ value: '/proj' }))
  expect((await run($, 'last-recap')).text).toContain('OLD')
})
