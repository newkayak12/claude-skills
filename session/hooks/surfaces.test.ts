// Every pane, band and toast of the session mod on terminal, desktop, mobile and vscode (mod.md rule 8): the tree holds only
// Box, Text, Button, Link, Code, Markdown; headless (surfaces: []) opens and toasts nothing.
import { test, expect } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { rowKey } from './board.ts'
import { lessonsKey, recapKey } from './recap.ts'
import { bash, guardWorld, onlyRich, onlyShared, ran, SURFACES, texts } from './testkit.ts'
import type { GuardWorld, Surface } from './testkit.ts'

const NOW = Date.parse('2026-10-08T09:00:00Z')
const TURN = { reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false, turnId: 't' } as never
const USAGE = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
const settle = () => new Promise(res => (globalThis as any).setTimeout(res, 30))

const PANE = (title: string) =>
  ({ title, isFocused: true, bodyColumns: 80, placement: 'inline', scroll: { bodyRows: 30 }, view: {} }) as any
const BAND = { hasSurvey: false, isWorking: false, maxRows: 5, bodyColumns: 80 } as any
const mountPane = ($: any, surface: Surface, requestId: string, title: string) =>
  $.ui.mount({ plugin: 'session', surface, component: 'Pane', requestId, props: PANE(title) })
const mountBand = ($: any, surface: Surface) => $.ui.mount({ plugin: 'session', surface, component: 'AbovePrompt', props: BAND })
const start = ($: any, surface: Surface) => $.session.start({ cwd: '/w', surface, isInteractive: true })
const run = ($: Engine, command: string, args = '') => $.command.run({ command, args } as never) as Promise<{ text?: string }>

const REPO = '/repo/.git'
const LEDGER = { files: ['/w/a.ts'], commits: [{ hash: 'abc1234', subject: 'feat: a' }], denied: [{ tool: 'Bash', reason: 'rm blocked' }], steps: [1000, 373000] }
const LAST = { day: '2026-10-07', files: 4, commits: 2, denied: 1, longestMs: 372000, fileList: ['/w/a.ts', '/w/b.ts'] }
const ORPHAN = { pid: 4301, ppid: 4300, start: 'Wed Oct  8 10:09:00 2026', cmd: 'claude -p job one' }
const DENIALS = [
  { id: 'a', ts: 1000, tool: 'Bash', call: 'git push -f origin main', reason: 'why a', source: 'guard', rule: 'force-push-protected' },
  { id: 'b', ts: 2000, tool: 'Bash', call: 'curl http://x', reason: 'why b', source: 'native' },
  { id: 'c', ts: 3000, tool: 'Bash', call: 'git reset --hard', reason: 'why c', source: 'declined' },
]
const RECAP = { text: '1. Goal: ship\n6. Corrections:\n- verify before saying done', ts: NOW - 3600e3, sessionId: 'other' }
const peer = { sessionId: 'a', root: '/w/a', branch: 'feat', repo: REPO, percent: 10, usd: 0.5, task: '', runs: {}, ts: NOW }
const LISTING = [
  { type: 'proc', pid: 531542, ppid: 1, start: 'x', cmd: 'node /p/teams/mcp/daemon.mjs --task 99931019', age: '26d13h', kind: 'daemon', task: '99931019', state: 'finished', reapable: true },
  { type: 'worktree', path: '/r/.claude/worktrees/w', branch: 'worktree-agent-b', head: 'h', task: 't', merged: true, dirty: false, removable: true, state: 'removable', reason: 'merged into main' },
]
const PORCELAIN = 'worktree /repo\nHEAD m1\nbranch refs/heads/main\n\nworktree /wt/a\nHEAD a1\nbranch refs/heads/feat-a\n'

type W = GuardWorld & { percent?: number; cost?: number; agents?: { id: string; description: string; status: string }[]; panes?: unknown[] }

// guardWorld, plus what a turn end, a recap, a reap and a board read beneath the plugin.
const world = (on: any, w: W = {}) => {
  const seen = guardWorld(on, {
    ...w,
    proc: w.proc ?? (argv => {
      const a = argv.join(' ')
      if (a.includes('reap.mjs')) return ran(argv.includes('--list') ? JSON.stringify(LISTING) : 'stopped: pid 531542 node daemon\n')
      if (a === 'git worktree list --porcelain') return ran(PORCELAIN)
      if (argv.includes('--abbrev-ref')) return ran('feat\n')
      if (argv.includes('--git-common-dir')) return ran(`${REPO}\n`)
      if (argv.includes('--short')) return ran('abc1234\n')
      if (argv.includes('--format=%s')) return ran('session: surfaces\n')
      if (argv[0] === 'git' && argv[1] === '-C' && argv[3] === 'status') return ran('')
      if (argv[0] === 'git' && argv[1] === '-C' && argv[3] === 'log') return ran(`${NOW / 1000 - 3 * 86400}\n`)
      if (a.startsWith('git merge-base --is-ancestor')) return ran('', 0)
      if (argv[0] === 'test') return ran('', 0)
      if (argv[0] === 'ps') return ran('')
      return ran('')
    }),
    answer: w.answer ?? 'Run',
  } as never)
  const sends: string[] = []
  on('turn.complete', (_$: any, e: any) => ({ text: e.answer }))
  on('prompt.submit', (_$: any, e: any) => ({ text: e.text }))
  on('session.id', () => ({ value: 'me' }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 100, tokens: w.percent ?? 0, percent: w.percent ?? 0 }, rateLimits: [], cost: { usd: w.cost ?? 0.5 } },
  }) as never)
  on('model.fork', () => ({ value: { isAnswered: true, text: '1. Goal: ship\n6. Corrections:\n- none', usage: USAGE } }) as never)
  on('session.send', (_$: any, e: any) => {
    sends.push(e.text)
    return { isDelivered: true } as never
  })
  on('agent.list', () => ({ value: (w.agents ?? []).map(a => ({ type: 'general-purpose', ...a })) }) as never)
  on('fs.list', () => ({ value: [] }) as never)
  on('ui.render', ($: any, e: any) => {
    const { Box } = $.ui.resolve(e)
    return Box({}) as never
  })
  return { seen, sends }
}

// ---- panes, on every surface ----
for (const surface of SURFACES) {
  const here = (w: W = {}) => world(guardOn, { ...w, surfaces: [surface] })
  let guardOn: any

  const pane = (name: string, requestId: string, title: string, w: W, before: ($: Engine, seen: ReturnType<typeof world>['seen']) => Promise<void>, expectLine: string, check: (tree: any) => void = onlyShared) =>
    test(`${surface}: ${name}`, async ($, on) => {
      guardOn = on
      const { seen } = here(w)
      await start($, surface)
      await before($, seen)
      const tree = await (await mountPane($, surface, requestId, title)).drawn()
      check(tree)
      expect(texts(tree).join('\n')).toContain(expectLine)
    })

  pane('session pane, Retro tab', 'session', 'Session', {}, async (_$, seen) => { seen.cells.set('session.ledger', LEDGER) }, 'files (1)', onlyRich)
  pane('session pane, Retro tab with only the last session', 'session', 'Session', {}, async (_$, seen) => { seen.cells.set('session.last', LAST) }, 'last session  2026-10-07', onlyRich)
  pane('session pane, Orphans tab', 'session', 'Session', {}, async (_$, seen) => {
    seen.cells.set('session.tab', 'orphans')
    seen.cells.set('session.orphans', [ORPHAN])
  }, 'claude -p children (1)')
  pane('session pane, Orphans tab empty', 'session', 'Session', {}, async (_$, seen) => { seen.cells.set('session.tab', 'orphans') }, 'claude -p children (0)')
  pane('memo pane', 'memo', 'Memo', { store: { 'memo.global': [{ text: 'reply in Korean', ts: NOW }] } }, async $ => { await run($, 'memo') }, 'reply in Korean', onlyRich)
  pane('memo pane, no notes', 'memo', 'Memo', {}, async $ => { await run($, 'memo') }, 'no notes')
  pane('guard pane', 'guard-denials', 'Denied calls', { store: { 'session.denials': DENIALS } }, async () => {}, 'git reset --hard', onlyRich)
  pane('guard pane, empty', 'guard-denials', 'Denied calls', {}, async () => {}, 'no denials')
  pane('board, Sessions tab', 'board', 'Board', { store: { [rowKey('a')]: peer } }, async $ => { await run($, 'board') }, 'sessions (', onlyRich)
  pane('board, Recap tab (/handoff and /last-recap land here)', 'board', 'Board', { store: { [recapKey('/proj')]: RECAP } }, async $ => { await run($, 'last-recap') }, 'Goal: ship')
  pane('board, Recap tab with no recap', 'board', 'Board', {}, async $ => { await run($, 'last-recap') }, 'no recap for this project')
  pane('board, Lessons tab', 'board', 'Board', { store: { [lessonsKey('/proj')]: ['verify before saying done'] } }, async $ => { await run($, 'lessons') }, 'verify before saying done')
  pane('board, Today tab', 'board', 'Board', {}, async $ => { await run($, 'task', 'log') }, 'finished today', onlyRich)
  pane('board, Worktrees tab', 'board', 'Board', {}, async $ => { await run($, 'board', 'worktrees') }, 'worktrees (')
  const CLEARS = [
    { id: 'c1', ts: NOW - 120e3, session: 's1', percent: 41, threshold: 30, decision: 'clear', outcome: 'cleared', tokensBefore: 410000, tokensAfter: 12000 },
    { id: 'c2', ts: NOW - 300e3, session: 's1', percent: 33, threshold: 30, decision: 'clear', outcome: 'handoff-failed', tokensBefore: 330000 },
    { id: 'c3', ts: NOW - 900e3, session: 's1', percent: 12, threshold: 30, decision: 'below', outcome: 'below' },
  ]
  const heldBy = (session: string, outcome: string) => ({ kind: 'latch', session, threshold: 30, percent: 33, outcome })
  pane('Clears tab, drawn on every surface (log and hold)', 'board', 'Board', {
    store: { 'auto-clear.log': CLEARS, 'auto-clear.hold:me': heldBy('me', 'handoff-failed') },
  }, async $ => { await run($, 'board', 'clears') }, 'held after handoff-failed')
  pane("Clears tab with two sessions' holds: only this session's hold line", 'board', 'Board', {
    store: { 'auto-clear.log': CLEARS, 'auto-clear.hold:other': heldBy('other', 'clear-failed'), 'auto-clear.hold:me': heldBy('me', 'handoff-failed') },
  }, async $ => { await run($, 'board', 'clears') }, 'held after handoff-failed', tree => {
    onlyShared(tree)
    expect(texts(tree).filter(t => t.includes('held '))).toHaveLength(1)
    expect(texts(tree).join('\n')).not.toContain('held after clear-failed')
  })
  pane('Clears tab when only another session is held: no hold line', 'board', 'Board', {
    store: { 'auto-clear.log': CLEARS, 'auto-clear.hold:other': heldBy('other', 'clear-failed') },
  }, async $ => { await run($, 'board', 'clears') }, 'clears (3)', tree => {
    onlyShared(tree)
    expect(texts(tree).filter(t => t.includes('held '))).toEqual([])
  })
  const DEFERRED = 'deferred:1 subagent, 1 shell'
  // deferred before the recap, and after it (decision clear)
  for (const [when, decision, what] of [['a deferred row', DEFERRED, DEFERRED], ['a row deferred after the recap', 'clear', DEFERRED]] as const) {
    pane(`Clears tab, ${when}: held icon, warning colour, one line`, 'board', 'Board', {
      store: { 'auto-clear.log': [{ id: 'd1', ts: NOW - 60e3, session: 'me', percent: 41, threshold: 30, decision, outcome: DEFERRED }] },
    }, async $ => { await run($, 'board', 'clears') }, what, tree => {
      onlyShared(tree)
      const warned: any[] = []
      const walk = (n: any): void => {
        if (Array.isArray(n)) return n.forEach(walk)
        if (n === null || typeof n !== 'object') return
        if (n.type === 'Text' && n.props?.color === 'warning') warned.push(n)
        walk(n.children)
      }
      walk(tree)
      expect(warned.map(n => texts(n).join(''))).toEqual(['⏸', what])
      expect(warned[1].props.wrap).toBe('truncate-end')
    })
  }
  pane('Clears tab, empty, drawn on every surface', 'board', 'Board', {}, async $ => { await run($, 'board', 'clears') }, 'no checks logged yet')
  pane('Clears tab rows, drawn on every surface', 'board', 'Board', { store: { 'auto-clear.log': CLEARS } }, async $ => { await run($, 'board', 'clears') }, '✓')
  pane('reap-list pane', 'reap-list', 'Reap list', {}, async $ => { await run($, 'reap-list') }, 'daemon.mjs')
  pane(
    'reap-result pane',
    'reap-result',
    'Reap',
    { answer: 'Reap', agents: [{ id: 'a1', description: 'build thing', status: 'running' }] },
    async $ => { await run($, 'reap') },
    'stopped: build thing',
  )

  // ---- charted panes with a stand-in Svg and Raster (a Box): the text card, no chart, no error ----
  const standIn = (name: string, requestId: string, title: string, w: W, before: ($: Engine, seen: ReturnType<typeof world>['seen']) => Promise<void>, expectLine: string) =>
    test(`${surface}: ${name} with a stand-in Svg and Raster (a Box) draws the text card`, async ($, on) => {
      guardOn = on
      const { seen } = here(w)
      on('ui.resolve', { component: 'Pane' }, async (_$$: any, e: any, next: any) => {
        const t: any = await next(e)
        const stand = (p: any) => t.Box({ key: p?.key })
        return { ...t, Svg: stand, Raster: stand } as never
      })
      await start($, surface)
      await before($, seen)
      const tree = await (await mountPane($, surface, requestId, title)).drawn()
      onlyShared(tree)
      expect(texts(tree).join('\n')).toContain(expectLine)
    })

  standIn('Retro', 'session', 'Session', {}, async (_$, seen) => { seen.cells.set('session.ledger', LEDGER) }, 'files (1)')
  standIn('board Sessions', 'board', 'Board', { store: { [rowKey('a')]: peer } }, async $ => { await run($, 'board') }, 'sessions (')
  standIn('board Today', 'board', 'Board', {}, async $ => { await run($, 'task', 'log') }, 'finished today')
  standIn('guard pane', 'guard-denials', 'Denied calls', { store: { 'session.denials': DENIALS } }, async () => {}, 'git reset --hard')
  standIn('memo pane', 'memo', 'Memo', { store: { 'memo.global': [{ text: 'reply in Korean', ts: NOW }] } }, async $ => { await run($, 'memo') }, 'reply in Korean')

  // ---- bands ----
  test(`${surface}: start band, retro and recap rows`, { options: { start_band: 'both' } }, async ($, on) => {
    guardOn = on
    here({ store: { 'session.last': LAST, [recapKey('/proj')]: RECAP } })
    await start($, surface)
    const tree = await (await mountBand($, surface)).drawn()
    onlyShared(tree)
    const lines = texts(tree)
    expect(lines.some(l => l.includes('last session: 4 files, 2 commits, 1 denied'))).toBe(true)
    expect(lines.some(l => l.includes('last recap of this project'))).toBe(true)
  })

  // ---- toasts: interactive, each draws on this surface ----
  test(`${surface}: toast, guard deny`, async ($, on) => {
    guardOn = on
    const { seen } = here({ answer: 'Cancel' })
    await start($, surface)
    await bash($, 'rm -rf /')
    expect(seen.toasts.filter(t => t.startsWith('guard:'))).toHaveLength(1)
  })

  test(`${surface}: toast, agent without a model`, async ($, on) => {
    guardOn = on
    const { seen } = here()
    await start($, surface)
    await $.tool.call({ tool: 'Agent', prompt: 'x', description: 'x' } as never)
    expect(seen.toasts.filter(t => /no model: "x"/.test(t))).toHaveLength(1)
  })

  test(`${surface}: toast, memo refusal`, async ($, on) => {
    guardOn = on
    const { seen } = here()
    await start($, surface)
    await run($, 'memo', `add ${'x'.repeat(281)}`)
    expect(seen.toasts.filter(t => t.startsWith('memo:'))).toHaveLength(1)
  })

  test(`${surface}: toast, cost budget`, { options: { cost_budget_usd: 1 } }, async ($, on) => {
    guardOn = on
    const { seen } = here({ cost: 2 })
    await start($, surface)
    await $.turn.complete(TURN)
    expect(seen.toasts.filter(t => /budget/.test(t))).toHaveLength(1)
  })

  test(`${surface}: toast, short task prompt`, { options: { prompt_hint: true } }, async ($, on) => {
    guardOn = on
    const { seen } = here()
    await start($, surface)
    await $.prompt.submit({ text: '고쳐줘', origin: { kind: 'composer' }, wait: false } as never)
    expect(seen.toasts.filter(t => /short task prompt/.test(t))).toHaveLength(1)
  })

  test(`${surface}: toast, reap`, async ($, on) => {
    guardOn = on
    const { seen } = here({ answer: 'Reap', agents: [{ id: 'a1', description: 'build thing', status: 'running' }] })
    await start($, surface)
    await run($, 'reap')
    expect(seen.toasts.filter(t => t.startsWith('⧗ reap:'))).toHaveLength(1)
  })

  test(`${surface}: toast, main moved`, async ($, on) => {
    guardOn = on
    const { seen, sends } = here({ store: { [rowKey('a')]: peer } })
    await start($, surface)
    await bash($, 'git push origin main')
    expect(sends).toHaveLength(1)
    expect(seen.toasts.filter(t => t.startsWith('main moved:'))).toHaveLength(1)
  })

  test(`${surface}: toast, stop a claude -p child`, async ($, on) => {
    guardOn = on
    const { seen } = here()
    await start($, surface)
    seen.cells.set('session.tab', 'orphans')
    seen.cells.set('session.orphans', [ORPHAN])
    const ui = await mountPane($, surface, 'session', 'Session')
    await ui.drawn()
    await ui.press({ key: 'stop-4301' })
    await settle()
    expect(seen.toasts.filter(t => t.startsWith('not stopped:'))).toHaveLength(1)
  })

  test(`${surface}: toast, clean a worktree`, async ($, on) => {
    guardOn = on
    const { seen } = here({ answer: 'Clean' })
    await start($, surface)
    await run($, 'board', 'worktrees')
    const ui = await mountPane($, surface, 'board', 'Board')
    await ui.drawn()
    await ui.press({ key: 'clean-/wt/a' })
    await settle()
    expect(seen.toasts).toHaveLength(1)
  })

  // the handoff journal band after an auto-clear: dim rows above the prompt, gone on the first submit
  const JOURNAL = {
    goal: 'ship the band',
    lines: [
      { mark: '!', text: 'never sed' }, { mark: '!', text: 'verify first' }, { mark: '•', text: 'run tests' },
      { mark: '•', text: 'fix flaky' }, { mark: '×', text: 'parser in 4608837a' }, { mark: '×', text: 'types committed' },
      { mark: '–', text: 'keep atoms' }, { mark: '–', text: '1012 pass' },
    ],
    more: 3,
  }
  const journalRows = (tree: any) => texts(tree).filter(t => t.startsWith('handoff') || /^[!•×–] /.test(t) || t.startsWith('… '))
  const dimRows = (n: any, out: any[] = []): any[] => {
    if (n && typeof n === 'object') {
      if (n.type === 'Text' && journalRows({ type: 'Box', children: [n] }).length) out.push(n)
      for (const c of [n.children ?? []].flat(3)) dimRows(c, out)
    }
    return out
  }

  test(`${surface}: handoff band, rows dim, capped, gone on the first submit`, { options: { start_band: 'both' } }, async ($, on) => {
    guardOn = on
    const { seen } = here({ store: { 'session.last': LAST, [recapKey('/proj')]: RECAP } })
    await start($, surface)
    seen.cells.set('session.handoff', JOURNAL)
    const tree = await (await mountBand($, surface)).drawn()
    onlyShared(tree)
    const rows = journalRows(tree)
    expect(rows[0]).toBe('handoff: ship the band')
    for (const mark of ['! ', '• ', '× ', '– ']) expect(rows.some(r => r.startsWith(mark)), mark).toBe(true)
    expect(rows).toContain('… 3 more · /last-recap')
    expect(rows.length).toBeLessThanOrEqual(10)
    const dim = dimRows(tree)
    expect(dim).toHaveLength(rows.length)
    expect(dim.every(t => t.props?.dimColor === true)).toBe(true)
    const other = texts(tree).filter(t => !rows.includes(t))
    expect(other.some(l => l.includes('last session: 4 files, 2 commits, 1 denied'))).toBe(true)
    expect(other.some(l => l.includes('last recap of this project'))).toBe(true)
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false } as never)
    const after = await (await mountBand($, surface)).drawn()
    onlyShared(after)
    expect(journalRows(after)).toEqual([])
    const left = texts(after)
    expect(left.some(l => l.includes('last session: 4 files, 2 commits, 1 denied'))).toBe(true)
    expect(left.some(l => l.includes('last recap of this project'))).toBe(true)
    expect(left).toEqual(other)
  })

  test(`${surface}: handoff band, null value shows nothing`, async ($, on) => {
    guardOn = on
    const { seen } = here()
    await start($, surface)
    seen.cells.set('session.handoff', null)
    const tree = await (await mountBand($, surface)).drawn()
    onlyShared(tree)
    expect(journalRows(tree)).toEqual([])
  })
}

// ---- headless: surfaces [] opens nothing and toasts nothing ----
test('headless: no ui.open and no toast from any command, guard, hint, budget or push', {
  options: { cost_budget_usd: 1, prompt_hint: true },
}, async ($, on) => {
  const { seen, sends } = world(on, {
    surfaces: [], percent: 90, cost: 2, store: { [rowKey('a')]: peer }, answer: 'Cancel',
    agents: [{ id: 'a1', description: 'build thing', status: 'running' }],
  })
  for (const [command, args] of [
    ['session', ''], ['session', 'retro'], ['session-denials', ''], ['memo', ''], ['memo', 'list'], ['memo', `add ${'x'.repeat(281)}`],
    ['board', ''], ['board', 'worktrees'], ['task', 'log'], ['reap', ''], ['reap-list', ''], ['last-recap', ''], ['lessons', ''], ['handoff', ''],
    ['smart-compact', ''],
  ] as const) {
    const out = await run($, command, args)
    expect(typeof out.text, `${command} ${args} answers in text`).toBe('string')
  }
  await bash($, 'rm -rf /')
  await bash($, 'git push origin main')
  await $.tool.call({ tool: 'Agent', prompt: 'x', description: 'x' } as never)
  await $.prompt.submit({ text: '고쳐줘', origin: { kind: 'composer' }, wait: false } as never)
  await $.turn.complete(TURN)
  await settle()
  expect(seen.opened).toEqual([])
  expect(seen.toasts).toEqual([])
  expect(sends).toEqual([])
})
