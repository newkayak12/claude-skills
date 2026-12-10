import { test, expect } from 'claude-code/testing'
import type { On } from 'claude-code'

import { memoryStore, sessionAt } from './testkit.ts'

const MARKETPLACE = JSON.stringify({
  plugins: [
    { name: 'develop', source: './develop', version: '1.10.3' },
    { name: 'knowledge', source: './knowledge' },
    { name: 'database', source: './database' },
  ],
})
const SKILLS: Record<string, string[]> = { develop: ['clean-code', 'bug-diagnoser'], knowledge: [], database: [] }
const SERVERS: Record<string, string[]> = { knowledge: ['knowledge-local'], database: ['mysql'] }
const DMCP = 'mcp__plugin_database_mysql__query'
const SECRET = 'SECRET-free-text'

const start = (isInteractive: boolean) => ({
  cwd: '/work',
  surface: isInteractive ? ('terminal' as const) : null,
  isInteractive,
})

type World = { skill?: unknown; bash?: unknown; write?: unknown; mcp?: unknown }
const BOOM = { ref: 1, result: 'Error: boom', text: 'boom', isError: true }
const KMCP = 'mcp__plugin_knowledge_knowledge-local__knowledge_get'
const OMCP = 'mcp__plugin_teams_other__x'

// The engine's own answers beneath the plugin; `w` picks what the tools answer.
const bottom = (on: On, w: World = {}) => {
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('fs.read', (_$, e) => {
    if (e.path.endsWith('/.claude-plugin/marketplace.json')) return { value: MARKETPLACE } as never
    const m = /\/([a-z]+)\/\.mcp\.json$/.exec(e.path)
    if (m && SERVERS[m[1]!]) return { value: JSON.stringify({ mcpServers: { [SERVERS[m[1]!]![0]!]: {} } }) } as never
    throw new Error('ENOENT')
  })
  on('fs.list', (_$, e) => {
    const m = /\/([a-z]+)\/skills$/.exec(e.path)
    return { value: (SKILLS[m?.[1] ?? ''] ?? []).map(name => ({ name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false })) } as never
  })
  on('session.version', () => ({ value: { version: '2.1.293', base: '2.1.293' } }) as never)
  on('ui.toast', () => ({ value: undefined }))
  on('fs.write', () => ({ value: undefined }))
  on('tool.call', { tool: KMCP }, () => (w.mcp ?? { result: 'ok', text: 'ok' }) as never)
  on('tool.call', { tool: OMCP }, () => (w.mcp ?? { result: 'ok', text: 'ok' }) as never)
  on('tool.call', { tool: DMCP }, () => (w.mcp ?? { result: 'ok', text: 'ok' }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  on('tool.call', { tool: 'Skill' }, () => (w.skill ?? { result: { success: true, commandName: 'x' } }) as never)
  on('tool.call', { tool: 'Write' }, () => (w.write ?? { result: { type: 'create' } }) as never)
  on('tool.call', { tool: 'Bash' }, () => (w.bash ?? { result: { stdout: '', stderr: '' } }) as never)
}

type Logged = {
  reason: string; kind: string; plugin?: string; skill?: string; tool?: string; version?: string; cc?: string
  local: Record<string, string>; error_class?: string
}
const log = (store: Map<string, unknown>) => (store.get('trophy.failures') ?? []) as Logged[]

const boot = async ($: any, on: On, interactive = true, w: World = {}) => {
  const store = memoryStore(on)
  sessionAt(on).surfaces = interactive ? ['terminal'] : []
  bottom(on, w)
  await $.session.start(start(interactive))
  return store
}

test('S1a owned skill failure is recorded once, with the plugin and Claude Code versions', async ($, on) => {
  const store = await boot($, on, true, { skill: BOOM })
  await $.tool.call({ tool: 'Skill', skill: 'develop:clean-code' })
  await $.tool.call({ tool: 'Skill', skill: 'develop:clean-code' })
  expect(log(store).map(e => [e.kind, e.reason, e.plugin, e.skill, e.version, e.cc, e.local])).toEqual([
    ['bug', 'is_error', 'develop', 'clean-code', '1.10.3', '2.1.293', { text: 'boom' }],
  ])
})

test('S1b unsuccessful and forked unsuccessful skill are recorded', async ($, on) => {
  const w: World = { skill: { result: { success: false, commandName: 'develop:clean-code' } } }
  const store = await boot($, on, true, w)
  await $.tool.call({ tool: 'Skill', skill: 'develop:clean-code' })
  w.skill = { result: { success: false, commandName: 'x', status: 'forked', agentId: 'a1', result: 'forked failed' } }
  await $.tool.call({ tool: 'Skill', skill: 'develop:bug-diagnoser' })
  expect(log(store).map(e => [e.kind, e.reason, e.skill, e.local.text])).toEqual([
    ['bug', 'unsuccessful', 'clean-code', undefined],
    ['bug', 'forked_unsuccessful', 'bug-diagnoser', 'forked failed'],
  ])
})

test('S5 owned mcp failure is recorded with raw text only under local', async ($, on) => {
  const store = await boot($, on, true, { mcp: { ref: 1, result: 'Error: mcp down ' + SECRET, text: 'mcp down ' + SECRET, isError: true } })
  await $.tool.call({ tool: KMCP, q: SECRET } as any)
  const e = log(store)[0]!
  expect([e.kind, e.reason, e.plugin, e.tool]).toEqual(['bug', 'mcp_error', 'knowledge', 'knowledge_get'])
  expect(e.local.text).toBe('mcp down ' + SECRET)
  expect(JSON.stringify({ ...e, local: undefined })).not.toContain(SECRET)
})

test('a database failure is classed from the uncut text, past the local cut', async ($, on) => {
  // no head code, so the phrase at the end is what decides
  const text = 'error: ' + 'x'.repeat(3000) + ' is not connected'
  const store = await boot($, on, true, { mcp: { ref: 1, result: text, text, isError: true } })
  await $.tool.call({ tool: DMCP } as any)
  const e = log(store)[0]!
  expect([e.plugin, e.tool, e.error_class]).toEqual(['database', 'query', 'connection'])
  expect(e.local.text).toBe(text.slice(0, 2000))
})

test('another plugin\'s mcp failure records no error class', async ($, on) => {
  const store = await boot($, on, true, { mcp: BOOM })
  await $.tool.call({ tool: KMCP } as any)
  expect(log(store)[0]!.error_class).toBeUndefined()
})

test('S4 trophy-bug records the note under local with the last skill', async ($, on) => {
  const store = await boot($, on)
  const usage = await $.command.run({ command: 'trophy-bug', args: '' } as never)
  expect((usage as { text: string }).text).toMatch(/^usage: \/trophy-bug <note>/)
  expect(log(store)).toEqual([])
  await $.tool.call({ tool: 'Skill', skill: 'develop:clean-code' })
  await $.command.run({ command: 'trophy-bug', args: 'it hangs ' + SECRET } as never)
  const e = log(store)[0]!
  expect([e.kind, e.reason, e.plugin, e.skill, e.local.note]).toEqual(['report', 'user_report', 'develop', 'clean-code', 'it hangs ' + SECRET])
  expect(JSON.stringify({ ...e, local: undefined })).not.toContain(SECRET)
})

test('typed /plugin:free text never becomes the last skill or any sent field', async ($, on) => {
  const store = await boot($, on)
  await $.prompt.submit({ text: `/develop:${SECRET} please`, wait: false, origin: { kind: 'composer' } } as never)
  await $.command.run({ command: 'trophy-bug', args: 'n1' } as never)
  await $.prompt.submit({ text: '/develop:clean-code', wait: false, origin: { kind: 'composer' } } as never)
  await $.command.run({ command: 'trophy-bug', args: 'n2' } as never)
  const [a, b] = log(store) as [Logged, Logged]
  expect([a.skill, a.plugin]).toEqual([undefined, undefined])
  expect([b.skill, b.plugin]).toEqual(['clean-code', 'develop'])
  expect(JSON.stringify(log(store).map(e => ({ ...e, local: undefined })))).not.toContain(SECRET)
})

test('interrupted call records nothing', async ($, on) => {
  const stop = { ref: 1, result: 'The user doesn\'t want to proceed with this tool use.', text: 'The user doesn\'t want to proceed with this tool use.', isError: true }
  const w: World = { skill: stop, mcp: stop }
  const store = await boot($, on, true, w)
  await $.tool.call({ tool: 'Skill', skill: 'develop:clean-code' })
  await $.tool.call({ tool: KMCP } as any)
  expect(log(store)).toEqual([])
})

test('non-owned, foreign, successful and denied calls record nothing', async ($, on) => {
  const w: World = { skill: BOOM, mcp: BOOM }
  const store = await boot($, on, true, w)
  await $.tool.call({ tool: 'Skill', skill: 'clean-code' })
  await $.tool.call({ tool: 'Skill', skill: 'superpowers:brainstorming' })
  await $.tool.call({ tool: 'Skill', skill: `develop:${SECRET}` })
  await $.tool.call({ tool: OMCP } as any)
  w.skill = undefined
  w.mcp = undefined
  await $.tool.call({ tool: 'Skill', skill: 'develop:clean-code' }) // success
  w.skill = { result: { success: false, commandName: 'x' } }
  await $.tool.call({ tool: 'Skill', skill: 'superpowers:brainstorming' }) // foreign
  await $.tool.call({ tool: 'Skill', skill: 'clean-code' }) // bare
  w.skill = { deny: 'no' }
  await $.tool.call({ tool: 'Skill', skill: 'develop:clean-code' }) // denied
  expect(log(store)).toEqual([])
})

test('non-interactive session records nothing', async ($, on) => {
  const w: World = { skill: { result: { success: false, commandName: 'x' } } }
  const store = await boot($, on, false, w)
  await $.tool.call({ tool: KMCP } as any)
  await $.tool.call({ tool: 'Skill', skill: 'develop:clean-code' })
  expect([...store.keys()]).toEqual([])
})

// The engine copies a result across its own boundary, so identity cannot be observed from `$`;
// a deep-frozen answer makes any mutation or replacement by the hook throw or show as a diff.
const frozen = <T extends object>(v: T): T => {
  for (const k of Object.values(v)) if (k && typeof k === 'object') frozen(k)
  return Object.freeze(v)
}

test('result is returned unchanged by reference', async ($, on) => {
  const failed = frozen({ result: { success: false, commandName: 'x' } })
  const store = await boot($, on, true, { skill: failed })
  const out = await $.tool.call({ tool: 'Skill', skill: 'develop:clean-code' })
  expect(log(store).length).toBe(1)
  expect(out).toEqual(failed)
})

test('a throwing store does not change the result', async ($, on) => {
  const failed = frozen({ result: { success: false, commandName: 'x' } })
  const store = await boot($, on, true, { skill: failed })
  store.broken = true
  const out = await $.tool.call({ tool: 'Skill', skill: 'develop:clean-code' })
  expect(out).toEqual(failed)
})
