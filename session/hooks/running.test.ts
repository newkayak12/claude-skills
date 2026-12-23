import { test, expect } from 'claude-code/testing'

import { discardStop, noteSession, noteSessionEnd, noteStop, runningWork, SESSION_IDS_MAX, SESSIONS_MAX, SESSIONS_MAX_AGE_MS } from './running.ts'

// running.ts takes `$` from its callers, so these tests hand it one and record the script's argv.
const NOW = Date.parse('2026-12-23T09:00:00Z')

type World = {
  id?: string
  agents?: Record<string, unknown>[] | Error
  script?: { exitCode: number; stdout: string; stderr: string } | Error
  store?: Record<string, unknown>
}

const world = async (w: World = {}) => {
  const store = new Map<string, unknown>(Object.entries(w.store ?? {}))
  const s = { store, id: w.id ?? 'A', argv: [] as string[][], broken: false, $: undefined as any }
  const guard = () => {
    if (s.broken) throw new Error('store is gone')
  }
  s.$ = {
    clock: { now: async () => NOW },
    plugin: { root: '/plug' },
    store: {
      get: async (k: string) => (guard(), store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) : undefined),
      set: async (k: string, v: unknown) => (guard(), void store.set(k, JSON.parse(JSON.stringify(v)))),
      delete: async (k: string) => (guard(), void store.delete(k)),
      keys: async () => (guard(), [...store.keys()]),
    },
    session: { id: async () => s.id },
    agent: {
      list: async () => {
        if (w.agents instanceof Error) throw w.agents
        return w.agents ?? []
      },
    },
    process: {
      run: async (argv: string[]) => {
        s.argv.push(argv)
        if (w.script instanceof Error) throw w.script
        return w.script ?? { exitCode: 0, stdout: '[]\n', stderr: '' }
      },
    },
  }
  // the module's own variables, as a fresh load has them
  await noteSessionEnd(s.$, 'none', 'other')
  noteStop({})
  discardStop()
  return s
}
const asked = (s: { argv: string[][] }) => s.argv.at(-1)!.at(-1)!.split(',')
const bg = (...tasks: Record<string, unknown>[]) => noteStop({ background_tasks: tasks } as never)
const task = (id: string, type: string, description: string, rest: Record<string, unknown> = {}) => ({ id, type, status: 'running', description, ...rest })
const agent = (id: string, status: string, rest: Record<string, unknown> = {}) => ({ id, status, type: 'general-purpose', description: `job ${id}`, ...rest })

for (const status of ['pending', 'running', 'waiting']) {
  test(`a ${status} subagent is running work`, async () => {
    const s = await world({ agents: [agent('a1', status)] })
    bg()
    expect(await runningWork(s.$)).toEqual({ items: [{ kind: 'subagent', id: 'a1', label: 'job a1' }], idle: [], unknown: [] })
  })
}

test('a background shell and a monitor in the Stop snapshot are running work, on one line each', async () => {
  const s = await world()
  bg(task('b1', 'shell', 'dev server\nsecond line', { command: 'npm run dev' }), task('m1', 'monitor', '', { command: undefined }))
  expect((await runningWork(s.$)).items).toEqual([{ kind: 'shell', id: 'b1', label: 'dev server' }, { kind: 'monitor', id: 'm1', label: 'm1' }])
})

test('an open teams task is running work, asked for through the plugin script', async () => {
  const s = await world({ script: { exitCode: 0, stdout: '[{"id":"t1","name":"card 9"}]\n', stderr: '' } })
  bg()
  expect((await runningWork(s.$)).items).toEqual([{ kind: 'teams task', id: 't1', label: 'card 9' }])
  expect(s.argv).toEqual([['node', '/plug/scripts/open-tasks.mjs', '--sessions', 'A']])
})

test('an agent in both the list and the snapshot is counted once', async () => {
  const s = await world({ agents: [agent('a1', 'running')] })
  bg(task('a1', 'subagent', 'job a1'))
  expect((await runningWork(s.$)).items).toHaveLength(1)
})

test('a subagent only the snapshot knows is still running work', async () => {
  const s = await world()
  bg(task('a9', 'subagent', 'late one'))
  expect((await runningWork(s.$)).items).toEqual([{ kind: 'subagent', id: 'a9', label: 'late one' }])
})

test('finished agents are ignored, also when the snapshot still lists them', async () => {
  const s = await world({ agents: [agent('a1', 'completed'), agent('a2', 'failed'), agent('a3', 'killed')] })
  bg(task('a1', 'subagent', 'job a1'))
  expect(await runningWork(s.$)).toEqual({ items: [], idle: [], unknown: [] })
})

test('an idle teammate is returned apart and is not running work', async () => {
  const s = await world({ agents: [agent('x', 'idle', { type: 'teammate', teammateId: 'rev@team' })] })
  bg(task('other-id', 'in_process_teammate', 'rev'))
  expect(await runningWork(s.$)).toEqual({ items: [], idle: [{ kind: 'idle teammate', id: 'x', label: 'rev@team' }], unknown: [] })
})

test('no Stop snapshot is unknown, never nothing running', async () => {
  const s = await world()
  expect((await runningWork(s.$)).unknown).toEqual(['background tasks'])
})

test('a Stop event without background_tasks is unknown', async () => {
  const s = await world()
  noteStop({})
  expect((await runningWork(s.$)).unknown).toEqual(['background tasks'])
})

test('a failing agent list is unknown', async () => {
  const s = await world({ agents: new Error('no list') })
  bg()
  expect((await runningWork(s.$)).unknown).toEqual(['agent list'])
})

for (const [name, script] of [
  ['exits non-zero', { exitCode: 1, stdout: '', stderr: 'open-tasks: boom' }],
  ['cannot run', new Error('spawn node ENOENT')],
  ['prints no JSON', { exitCode: 0, stdout: 'oops', stderr: '' }],
  ['prints no array', { exitCode: 0, stdout: '{}', stderr: '' }],
] as const) {
  test(`a tasks script that ${name} is unknown`, async () => {
    const s = await world({ script })
    bg()
    expect((await runningWork(s.$)).unknown).toEqual(['teams tasks'])
  })
}

test('a store that cannot give the session ids is unknown, and the current id is still asked for', async () => {
  const s = await world()
  bg()
  s.broken = true
  expect((await runningWork(s.$)).unknown).toEqual(['session ids'])
  expect(asked(s)).toEqual(['A'])
})

test('a Stop event of a subagent does not replace the main loop snapshot', async () => {
  const s = await world()
  bg(task('b1', 'shell', 'mine'))
  noteStop({ agent_id: 'a1', background_tasks: [] } as never)
  expect((await runningWork(s.$)).items.map(i => i.id)).toEqual(['b1'])
})

test('a discarded snapshot is unknown to the gate, still listed by last, and left out by skip', async () => {
  const s = await world()
  bg(task('b1', 'shell', 'dev'))
  discardStop()
  expect(await runningWork(s.$)).toEqual({ items: [], idle: [], unknown: ['background tasks'] })
  expect((await runningWork(s.$, { stop: 'last' })).items.map(i => i.id)).toEqual(['b1'])
  expect(await runningWork(s.$, { stop: 'skip' })).toEqual({ items: [], idle: [], unknown: [] })
})

test('ids A then B recorded, module state lost: the script is still asked for A and B', async () => {
  const s = await world()
  await noteSession(s.$, 'A')
  await noteSession(s.$, 'B', 'A')
  await noteSessionEnd(s.$, 'B', 'other')
  discardStop()
  s.id = 'B'
  bg()
  await runningWork(s.$)
  expect(asked(s)).toEqual(['A', 'B'])
})

test('a /clear: the next id takes the ended one, and not another session, ended or not', async () => {
  const s = await world()
  await noteSession(s.$, 'C')
  await noteSession(s.$, 'A')
  s.store.set('running.session:D', { ids: ['D'], ts: NOW, ended: true })
  await noteSessionEnd(s.$, 'A', 'clear')
  expect(await noteSession(s.$, 'B')).toEqual(['A', 'B'])
})

for (const parent of [undefined, 'A']) {
  test(`a child chain that cannot be written leaves the parent's ended marker (${parent ? 'known' : 'remembered'} parent)`, async () => {
    const s = await world()
    await noteSessionEnd(s.$, 'A', 'clear')
    const set = s.$.store.set
    s.$.store.set = async (k: string, v: unknown) => {
      if (k === 'running.session:B') throw new Error('disk full')
      return set(k, v)
    }
    expect(await noteSession(s.$, 'B', parent)).toBeUndefined()
    expect(s.store.get('running.session:A')).toMatchObject({ ended: true })
    s.$.store.set = set
    expect(await noteSession(s.$, 'B')).toEqual(['A', 'B'])
  })
}

for (const [name, entry] of [
  ['no type', { id: 'x1', status: 'running' }],
  ['no id', { type: 'shell', status: 'running' }],
  ['a type that is no string', { id: 'x1', type: 7 }],
  ['nothing in it', null],
  ['a description that cannot be printed', { id: 'x1', type: 'shell', description: { toString: 1 } }],
] as const) {
  test(`a Stop entry with ${name} is unknown, and the readable ones are still listed`, async () => {
    const s = await world()
    noteStop({ background_tasks: [entry, task('b1', 'shell', 'dev')] } as never)
    const work = await runningWork(s.$)
    expect(work.unknown).toEqual(['background tasks'])
    expect(work.items.map(i => i.id)).toEqual(['b1'])
  })
}

test('a background_tasks that is no list is unknown', async () => {
  const s = await world()
  noteStop({ background_tasks: { id: 'b1' } } as never)
  expect((await runningWork(s.$)).unknown).toEqual(['background tasks'])
})

test('a known parent leaves unrelated sessions out', async () => {
  const s = await world({ store: { 'running.session:D': { ids: ['D'], ts: NOW, ended: true } } })
  await noteSession(s.$, 'A', 'none-such')
  expect(await noteSession(s.$, 'B', 'A')).toEqual(['none-such', 'A', 'B'])
})

test('a /clear then a reload: the parent is uncertain, so every ended id is included and no live one', async () => {
  const s = await world()
  await noteSession(s.$, 'C')
  await noteSession(s.$, 'A')
  await noteSessionEnd(s.$, 'A', 'clear')
  await noteSessionEnd(s.$, 'none', 'other')
  expect(await noteSession(s.$, 'B')).toEqual(['A', 'B'])
  // still there for the real child, had B been someone else
  expect(await noteSession(s.$, 'B2')).toEqual(['A', 'B2'])
})

test('a chain already claimed by its known child is not handed to a new session', async () => {
  const s = await world()
  await noteSessionEnd(s.$, 'A', 'clear')
  await noteSession(s.$, 'B', 'A')
  expect(await noteSession(s.$, 'Z')).toEqual(['Z'])
})

test('a chain keeps its newest ids up to the cap', async () => {
  const s = await world()
  const ids = Array.from({ length: SESSION_IDS_MAX + 5 }, (_, i) => `s${i}`)
  for (const [i, id] of ids.entries()) await noteSession(s.$, id, ids[i - 1])
  expect(await noteSession(s.$, ids.at(-1)!)).toEqual(ids.slice(-SESSION_IDS_MAX))
})

test('old chains go by age, then the oldest past the count', async () => {
  const s = await world({
    store: {
      'running.session:old': { ids: ['old'], ts: NOW - SESSIONS_MAX_AGE_MS - 1, ended: true },
      ...Object.fromEntries(Array.from({ length: SESSIONS_MAX }, (_, i) => [`running.session:k${i}`, { ids: [`k${i}`], ts: NOW - 1000 + i }])),
      'session.denials': [],
    },
  })
  expect(await noteSession(s.$, 'new')).toEqual(['new'])
  expect(s.store.has('running.session:old')).toBe(false)
  expect(s.store.has('running.session:k0')).toBe(false)
  expect(s.store.has('running.session:k1')).toBe(true)
  expect(s.store.has('session.denials')).toBe(true)
  expect([...s.store.keys()].filter(k => k.startsWith('running.session:'))).toHaveLength(SESSIONS_MAX)
})
