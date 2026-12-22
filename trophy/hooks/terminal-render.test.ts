// The Achievements pane on the terminal surface, as the live host draws it (Claude Code 2.1.336 in tmux): glyphs only, never a
// Raster or Svg strip, and every framed row exactly the column width, counted with the mod's own width function.
// Fictional data only (testkit.ts).
import { test, expect } from 'claude-code/testing'
import type { On } from 'claude-code'

import { cells, draw, frame } from './demo-frames.ts'
import { language, memoryStore, NOW, SEED, sessionAt } from './testkit.ts'
import { sparkGlyphs } from './trophy-chart.ts'

const bottom = (on: On) => {
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('tool.call', { tool: 'Skill' }, () => ({ result: 'ran' }) as never)
  on('ui.toast', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } as any }))
}

const types = (node: any): string[] =>
  Array.isArray(node) ? node.flatMap(types) : node && typeof node === 'object' ? [String(node.type), ...types(node.children ?? [])] : []

const flat = (node: any): string =>
  Array.isArray(node) ? node.map(flat).join('') : typeof node === 'string' ? node : node?.children ? flat(node.children) : ''

// the text of every Text element, nested Text included
const texts = (node: any): string[] =>
  Array.isArray(node)
    ? node.flatMap(texts)
    : node && typeof node === 'object'
      ? [...(node.type === 'Text' ? [flat(node)] : []), ...texts(node.children ?? [])]
      : []

// the 14 days ending on NOW's day: 2026-11-09 holds 2 unlocks, 2026-11-10 holds 3
const DAYS = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 3, 0, 0]

for (const [lang, ko] of [['English', false], ['Korean', true]] as const) {
  for (const width of [190, 186, 110]) {
    test(`terminal render: Achievements ${lang} at ${width} columns draws no Raster or Svg and every row is ${width} cells`, async ($, on) => {
      memoryStore(on, SEED)
      sessionAt(on, NOW)
      language(on, lang)
      bottom(on)
      await $.session.start({ cwd: '/work/demo-app', surface: 'terminal', isInteractive: true })
      const ui = await $.ui.mount({
        plugin: 'trophy', surface: 'terminal', component: 'Pane', requestId: 'trophy',
        props: { title: 'Achievements', isFocused: true, bodyColumns: width - 4, placement: 'dock', scroll: { bodyRows: 40 }, view: {} },
      } as any)
      const tree: any = await ui.drawn()

      expect(types(tree).filter(t => t === 'Raster' || t === 'Svg')).toEqual([])

      // the exact width: a row short of the border is as wrong as one past it
      const lines = frame(tree, ko ? '업적' : 'Achievements', width)
      for (const l of lines) expect(cells(l)).toBe(width)

      const line = texts(tree).find(t => t.startsWith(ko ? '해금 · 14일' : 'Unlocks · 14 days'))
      expect(line).toBeDefined()
      expect(line!.endsWith(`${sparkGlyphs(DAYS)} 5`)).toBe(true)
      expect(Array.from(sparkGlyphs(DAYS))).toHaveLength(14)
    })
  }
}

test('terminal render: the double throws on a rich node the surface does not carry, and draws it as no text rows where carried', () => {
  const tree = { type: 'Box', props: { flexDirection: 'column' }, children: [{ type: 'Svg', props: { alt: 'chart' }, children: [] }] }
  expect(() => draw(tree, 40)).toThrow(/does not carry/)
  expect(() => draw({ type: 'Raster', props: { columns: 3, rows: 2 } }, 40, ['Svg'])).toThrow(/does not carry/)
  expect(draw(tree, 40, ['Svg'])).toEqual([])
})

test('terminal render: width counts emoji and Hangul as two cells and ▰ ▱ ✔ ○ ▁ █ as one, as the host does', () => {
  expect(cells('🏆🔒한')).toBe(6)
  expect(cells('▰▱✔○▁█·')).toBe(7)
})

// The host shows the pane's first rows when its overlay is short (190 columns, live): the spark and "Next up" come before the kind meters.
for (const [lang, ko] of [['English', false], ['Korean', true]] as const) {
  for (const width of [190, 110]) {
    test(`terminal render: summary ${lang} at ${width} columns puts the spark and Next up above the first kind meter`, async ($, on) => {
      memoryStore(on, SEED)
      sessionAt(on, NOW)
      language(on, lang)
      bottom(on)
      await $.session.start({ cwd: '/work/demo-app', surface: 'terminal', isInteractive: true })
      const ui = await $.ui.mount({
        plugin: 'trophy', surface: 'terminal', component: 'Pane', requestId: 'trophy',
        props: { title: 'Achievements', isFocused: true, bodyColumns: width - 4, placement: 'dock', scroll: { bodyRows: 40 }, view: {} },
      } as any)
      const tree: any = await ui.drawn()
      expect(types(tree).filter(t => t === 'Raster' || t === 'Svg')).toEqual([])

      const lines = frame(tree, ko ? '업적' : 'Achievements', width)
      for (const l of lines) expect(cells(l)).toBeLessThanOrEqual(width)

      const at = (s: string) => lines.findIndex(l => l.includes(s))
      const spark = at(ko ? '해금 · 14일' : 'Unlocks · 14 days')
      const next = at(ko ? '다음 목표' : 'Next up')
      const meter = at(ko ? '첫 사용' : 'First use')
      expect(spark).toBeGreaterThan(-1)
      expect(next).toBeGreaterThan(-1)
      expect(meter).toBeGreaterThan(-1)
      expect(spark).toBeLessThan(meter)
      expect(next).toBeLessThan(meter)
    })
  }
}

// Live at 190x34 the host's overlay shows 11 lines with the band gone: the kind meters share one wrapping row so the first achievement row is among them.
for (const [lang, ko] of [['English', false], ['Korean', true]] as const) {
  test(`terminal render: Achievements ${lang} at 190 columns shows the first achievement row within the first 11 lines`, async ($, on) => {
    memoryStore(on, SEED)
    sessionAt(on, NOW)
    language(on, lang)
    bottom(on)
    await $.session.start({ cwd: '/work/demo-app', surface: 'terminal', isInteractive: true })
    const ui = await $.ui.mount({
      plugin: 'trophy', surface: 'terminal', component: 'Pane', requestId: 'trophy',
      props: { title: 'Achievements', isFocused: true, bodyColumns: 186, placement: 'dock', scroll: { bodyRows: 40 }, view: {} },
    } as any)
    const lines = frame((await ui.drawn()) as any, ko ? '업적' : 'Achievements', 190)
    const first = lines.findIndex(l => /[✔○]/.test(l))
    expect(first).toBeGreaterThan(-1)
    expect(first).toBeLessThan(11)
  })
}

// Live 190x34 (2026-12-05): the host's overlay is 11 rows = top border + 9 body rows + bottom border (the tab row is among them).
// frame() index 0 is its top border, so frame index <= 9 is the last body row the overlay shows (index 10 is the host's bottom border).
// The whole summary card (spark, Next up, five kind meters, its own bottom border) must sit at index <= 9.
for (const [lang, ko] of [['English', false], ['Korean', true]] as const) {
  test(`terminal render: Achievements ${lang} at 190 columns keeps the whole summary card inside the 11-row overlay (frame index <= 9)`, async ($, on) => {
    memoryStore(on, SEED)
    sessionAt(on, NOW)
    language(on, lang)
    bottom(on)
    await $.session.start({ cwd: '/work/demo-app', surface: 'terminal', isInteractive: true })
    const ui = await $.ui.mount({
      plugin: 'trophy', surface: 'terminal', component: 'Pane', requestId: 'trophy',
      props: { title: 'Achievements', isFocused: true, bodyColumns: 186, placement: 'dock', scroll: { bodyRows: 40 }, view: {} },
    } as any)
    const lines = frame((await ui.drawn()) as any, ko ? '업적' : 'Achievements', 190)
    const at = (s: string) => lines.findIndex(l => l.includes(s))
    const labels = ko ? ['첫 사용', '수집', '콤보', '연속', '반복'] : ['First use', 'Collect', 'Combo', 'Streak', 'Repeat']
    const spark = at(ko ? '해금 · 14일' : 'Unlocks · 14 days')
    expect(spark).toBeGreaterThan(-1)
    for (const s of [ko ? '해금 · 14일' : 'Unlocks · 14 days', ko ? '다음 목표' : 'Next up', ...labels]) {
      expect(at(s)).toBeGreaterThan(-1)
      expect(at(s)).toBeLessThanOrEqual(9)
    }
    const border = lines.findIndex((l, i) => i > spark && l.includes('╰'))
    expect(border).toBeGreaterThan(-1)
    expect(border).toBeLessThanOrEqual(9)
  })
}
