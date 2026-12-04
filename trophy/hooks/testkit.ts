// Shared by the *.test.ts files only; the module never imports it.
import type { On } from 'claude-code'
import { expect, mock } from 'claude-code/testing'

// Every surface a pane, band or toast draws on (mod.md rule 8).
export type Surface = 'terminal' | 'desktop' | 'mobile' | 'vscode'
export const SURFACES = ['terminal', 'desktop', 'mobile', 'vscode'] as const satisfies readonly Surface[]

const SHARED = new Set(['Box', 'Text', 'Button', 'Link', 'Code', 'Markdown'])
// Fails if a drawn tree holds a node type the four surfaces do not all carry; `allow` names extra types a test lets through
// (a chart's Svg or Raster, drawn only where the host has them).
export const onlyShared = (tree: any, allow: readonly string[] = []) => {
  const types = new Set<string>()
  const walk = (n: any): void => {
    if (Array.isArray(n)) return n.forEach(walk)
    if (n === null || typeof n !== 'object') return
    if (n.type === 'engine') return // core's own drawing (the band's next(e) answer), not the plugin's tree
    if (typeof n.type === 'string') types.add(n.type)
    walk(n.children)
  }
  walk(tree)
  expect([...types].filter(t => !SHARED.has(t) && !allow.includes(t))).toEqual([])
}

// An in-memory $.store the test can read: a test's `$` has no `store` of its own.
// `broken = true` makes every set fail, as a full or locked store would.
export const memoryStore = (on: On, initial: Record<string, unknown> = {}) => {
  const map = Object.assign(new Map<string, unknown>(Object.entries(initial)), { broken: false })
  on('store.get', (_$, e) => ({ value: map.get(e.key) }))
  on('store.set', (_$, e) => {
    if (map.broken) return { deny: 'store is broken' }
    map.set(e.key, JSON.parse(JSON.stringify(e.value)))
    return { value: undefined }
  })
  on('store.delete', (_$, e) => {
    map.delete(e.key)
    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...map.keys()] }))
  return map
}

// Claude Code's `language` setting, as `$.settings.read()` returns it.
export const language = (on: On, value: string) => on('settings.read', () => ({ value: { language: value } }))

// Session id, clock and attached surfaces, which every recording hook reads. Set `.denyId` to make the id lookup fail,
// `.surfaces = []` for a headless run (rule 2: the module starts nothing without a surface).
export const sessionAt = (on: On, now = Date.parse('2026-10-07T09:00:00Z'), id = 'session-1') => {
  const clock = mock.clock(on, { now })
  const session = {
    denyId: undefined as string | undefined,
    surfaces: ['terminal'] as Surface[],
    advance: clock.advance,
    now: clock.now,
  }
  on('session.id', () => (session.denyId === undefined ? { value: id } : { deny: session.denyId }))
  on('session.surfaces', () => ({ value: session.surfaces }) as never)
  return session
}

// Fictional store the render tests share (emoji achievement titles, failures, triggers).
export const NOW = Date.parse('2026-11-12T09:00:00Z')
const bug = (n: number) => ({
  ts: NOW - 1000 * n, day: `2026-11-${String(12 - Math.min(n, 3)).padStart(2, '0')}`, kind: 'bug', reason: 'mcp_error', plugin: 'teams', tool: 'tm_open',
  session: 's', local: {},
})
export const FAILURES = [
  ...[1, 1, 2, 2, 3, 3, 3].map(bug),
  { ts: NOW - 5000, day: '2026-11-11', kind: 'outcome', reason: 'goal_failed', session: 's', local: { path: '/work/demo-app' } },
  { ts: NOW - 6000, day: '2026-11-11', kind: 'outcome', reason: 'subgoal_failed', session: 's', local: { path: '/work/demo-app' } },
  { ts: NOW - 7000, day: '2026-11-10', kind: 'bug', reason: 'is_error', plugin: 'develop', skill: 'clean-code', session: 's', local: { text: 'demo error text' } },
  { ts: NOW - 9000, day: '2026-11-02', kind: 'outcome', reason: 'goal_failed', session: 's', local: { slug: 'demo-run' } },
]
export const SEED = {
  'trophy.unlocked': { 'first-blood': '2026-11-09', 'first-develop': '2026-11-09', 'first-think': '2026-11-10', 'first-write': '2026-11-10', 'first-agents': '2026-11-10' },
  'trophy.uses': [
    ['think:grill', 'think'], ['think:brainstorming', 'think'], ['develop:clean-code', 'develop'], ['develop:sql-pro', 'develop'],
    ['write:adr', 'write'], ['agents:use-codex', 'agents'],
  ].map(([skill, plugin], i) => ({ skill, plugin, day: '2026-11-10', session: 's', ts: i + 1 })),
  'trophy.triggers': { '2026-11-10': { 'think:brainstorming': { hit: 2, miss: 4, unmatched: 0 }, 'develop:clean-code': { hit: 3, miss: 1, unmatched: 1 } } },
  'trophy.failures': FAILURES,
}
