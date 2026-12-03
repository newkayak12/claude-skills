import { test, expect } from 'claude-code/testing'
import type { On } from 'claude-code'

import { clockAt, memoryState, memoryStore, SURFACES, texts } from './testkit.ts'
import type { Surface } from './testkit.ts'

const PANE = {
  title: 'Session', isFocused: true, bodyColumns: 80, placement: 'inline', scroll: { bodyRows: 20 }, view: {},
} as any

const LEDGER = {
  files: ['/w/src/a.ts', '/w/src/b.ts'],
  commits: [{ hash: 'abc1234', subject: 'feat: add a' }],
  denied: [{ tool: 'Bash', reason: 'rm blocked' }],
  steps: [1000, 373000],
}

const NUMSTAT = '12\t3\tsrc/a.ts\n-\t-\tsrc/b.ts\n'

const world = (on: On, seed: Record<string, unknown> = { 'session.ledger': LEDGER }, git: 'ok' | 'none' = 'ok') => {
  memoryStore(on)
  const cells = memoryState(on)
  for (const [k, v] of Object.entries(seed)) cells.set(k, v)
  clockAt(on)
  const procs: string[][] = []
  on('process.run', (_$, e) => {
    procs.push([...e.argv])
    if (e.argv[0] === 'git' && git === 'ok') return { value: { exitCode: 0, stdout: NUMSTAT, stderr: '' } } as never
    if (e.argv[0] === 'git') return { value: { exitCode: 128, stdout: '', stderr: 'not a git repository' } } as never
    return { value: { exitCode: 0, stdout: '', stderr: '' } } as never
  })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('session.surfaces', () => ({ value: ['terminal'] }))
  const opened: string[] = []
  on('ui.open', (_$, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } as any }
  })
  return { cells, procs, opened }
}

const mount = ($: any, surface: Surface) =>
  $.ui.mount({ plugin: 'session', surface, component: 'Pane', requestId: 'session', props: PANE })

// terminal, desktop, mobile and vscode
for (const surface of SURFACES) {
  test(`${surface}: Retro shows files with stats, commit, denied and longest gap`, async ($, on) => {
    const { procs } = world(on)
    await $.session.start({ cwd: '/w', surface, isInteractive: true })
    await $.command.run({ command: 'session', args: '' } as any)

    const lines = texts(await (await mount($, surface)).drawn())

    expect(lines).toContain('files (2)')
    expect(lines.some(l => l.includes('src/a.ts') && l.includes('+12 -3'))).toBe(true)
    expect(lines.some(l => l.includes('src/b.ts') && l.includes('+0 -0'))).toBe(true)
    expect(lines.some(l => l.includes('abc1234') && l.includes('feat: add a'))).toBe(true)
    expect(lines.some(l => l.includes('Bash') && l.includes('rm blocked'))).toBe(true)
    expect(lines.some(l => l.includes('longest gap') && l.includes('6m12s'))).toBe(true)
    expect(procs.some(p => p[0] === 'git' && p.includes('--numstat'))).toBe(true)
  })

  test(`${surface}: pressing the Orphans tab flips tab`, async ($, on) => {
    const { cells } = world(on)
    await $.session.start({ cwd: '/w', surface, isInteractive: true })
    const ui = await mount($, surface)
    await ui.drawn()

    await ui.press({ key: 'tab-orphans' })

    expect(cells.get('session.tab')).toBe('orphans')
  })

  test(`${surface}: no git means no stats text and no throw`, async ($, on) => {
    world(on, { 'session.ledger': LEDGER }, 'none')
    await $.session.start({ cwd: '/w', surface, isInteractive: true })
    await $.command.run({ command: 'session', args: '' } as any)

    const lines = texts(await (await mount($, surface)).drawn())

    expect(lines.some(l => l.includes('src/a.ts'))).toBe(true)
    expect(lines.some(l => /\+\d+ -\d+/.test(l))).toBe(false)
  })

  test(`${surface}: drawing runs no process`, async ($, on) => {
    const { procs } = world(on)
    await $.session.start({ cwd: '/w', surface, isInteractive: true })
    procs.length = 0

    await (await mount($, surface)).drawn()

    expect(procs).toHaveLength(0)
  })
}

test('/session opens the pane', async ($, on) => {
  const { opened } = world(on)
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })

  const out = await $.command.run({ command: 'session', args: '' } as any)

  expect(opened).toEqual(['session'])
  expect(out.text).toMatch(/pane/i)
})

// ---- Retro chart: Svg where the surface carries it, a Raster on a roomy terminal, the card alone otherwise ----
const find = (tree: any, type: string): any[] => {
  const out: any[] = []
  const walk = (n: any): void => {
    if (n === null || typeof n !== 'object') return
    if (n.type === type) out.push(n)
    for (const c of n.children ?? []) walk(c)
  }
  walk(tree)
  return out
}
const sized = ($: any, surface: Surface, bodyColumns: number, bodyRows: number) =>
  $.ui.mount({ plugin: 'session', surface, component: 'Pane', requestId: 'session', props: { ...PANE, bodyColumns, scroll: { bodyRows } } })
const retroTree = async (on: On, $: any, surface: Surface, cols: number, rows: number) => {
  world(on)
  await $.session.start({ cwd: '/w', surface, isInteractive: true })
  await $.command.run({ command: 'session', args: '' } as any)
  return (await (await sized($, surface, cols, rows)).drawn()) as any
}
const RETRO_ROWS = 3 + 4 + 15 // head + card + spare

for (const surface of SURFACES.filter(s => s !== 'terminal')) {
  test(`${surface}: Retro carries an Svg with a one-line alt and no Raster`, async ($, on) => {
    const tree = await retroTree(on, $, surface, 80, 20)
    const svgs = find(tree, 'Svg')
    expect(svgs).toHaveLength(1)
    expect(String(svgs[0].props.source).startsWith('<svg')).toBe(true)
    expect(String(svgs[0].props.alt)).toMatch(/^[^\n]+$/)
    expect(find(tree, 'Raster')).toEqual([])
  })
}

test('terminal: Retro draws a Raster at the threshold (40 columns, head + card + 15 rows)', async ($, on) => {
  const tree = await retroTree(on, $, 'terminal', 40, RETRO_ROWS)
  expect(find(tree, 'Raster')).toHaveLength(1)
  expect(find(tree, 'Svg')).toEqual([])
})

for (const [cols, rows] of [[39, RETRO_ROWS], [80, RETRO_ROWS - 1]] as const) {
  test(`terminal: Retro below the threshold (${cols} columns, ${rows} rows) keeps the text card alone`, async ($, on) => {
    const tree = await retroTree(on, $, 'terminal', cols, rows)
    expect(find(tree, 'Raster')).toEqual([])
    expect(find(tree, 'Svg')).toEqual([])
    expect(texts(tree).some(l => l.includes('2 files'))).toBe(true)
  })
}

for (const surface of SURFACES) {
  test(`${surface}: Retro with a stand-in Svg and Raster (a Box) draws the text card, no chart, no error`, async ($, on) => {
    on('ui.resolve', { component: 'Pane' }, async (_$$, e, next) => {
      const t: any = await next(e)
      const stand = (p: any) => t.Box({ key: p?.key })
      return { ...t, Svg: stand, Raster: stand } as never
    })
    const tree = await retroTree(on, $, surface, 80, 40)
    expect(find(tree, 'Svg')).toEqual([])
    expect(find(tree, 'Raster')).toEqual([])
    expect(texts(tree).some(l => l.includes('2 files') && l.includes('+12 -3'))).toBe(true)
    expect(texts(tree).some(l => l.includes('longest gap'))).toBe(true)
  })
}
