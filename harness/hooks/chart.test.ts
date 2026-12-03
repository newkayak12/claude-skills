import { expect, test } from 'claude-code/testing'

import { DEFAULT_COLOR, TONE_HEX, chartKind, harnessModel, harnessRaster, harnessSvg, rasterCells, sparkGlyphs } from './harness-chart'
import { DEMO_SCENARIOS, demoRows } from './harness-draw'
import type { HarnessRow } from '../types'

const WORDS: Record<string, string> = { chartLanes: '{done} of {total} steps done', chartRounds: '{n} critique rounds' }
const say = (k: string, v?: Record<string, string | number>) => (WORDS[k] ?? k).replace(/\{(\w+)\}/g, (_m, n: string) => String(v?.[n] ?? ''))

const rows = DEMO_SCENARIOS.flatMap(s => demoRows(s))
const row = (over: Partial<HarnessRow> = {}): HarnessRow => ({ ...rows[0]!, ...over })
const critique2: HarnessRow = row({
  slug: 'a <b> & "c" \'d\'', stage: 'critique', round: 2,
  rounds: [{ round: 1, sound: false, problems: [{ severity: 'major', text: 'x' }, { severity: 'nit', text: 'y' }, { severity: 'major', text: 'z' }] }],
})
const bytes = (cells: string) => {
  const raw = atob(cells)
  const b = Array.from(raw, c => c.charCodeAt(0))
  return { length: b.length, readUInt32LE: (o: number) => (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0 }
}

test('harness-chart: chartKind picks svg, raster, text; svg first', () => {
  expect(chartKind({ Svg: 1 })).toBe('svg')
  expect(chartKind({ Raster: 1 })).toBe('raster')
  expect(chartKind({})).toBe('text')
  expect(chartKind({ Svg: 1, Raster: 1 })).toBe('svg')
})

test('harness-chart: sparkGlyphs length, extremes, zeros, NaN, resampling', () => {
  expect(sparkGlyphs([0, 8])).toBe('▁█')
  expect(sparkGlyphs([0, 0, 0])).toBe('▁▁▁')
  expect(sparkGlyphs([NaN, -3, 4])).toBe('▁▁█')
  expect(sparkGlyphs([])).toBe('')
  expect(sparkGlyphs([1, 2, 3, 4], 2)).toHaveLength(2)
  expect(sparkGlyphs([1, 2], 7)).toHaveLength(7)
  expect(sparkGlyphs([NaN, NaN], 3)).toBe('▁▁▁')
  expect(sparkGlyphs([1, 2], 0)).toBe('')
})

test('harness-chart: harnessModel lanes in rail order with tones, critique round 2 after a rejected round 1', () => {
  const m = harnessModel(critique2)
  expect(m.title).toBe(critique2.slug)
  expect(m.lanes.map(l => l.short)).toEqual(['Plan', 'SetGoal', 'Critique', 'SetGoal', 'Critique', 'Subgoals', 'Gate', 'Report'])
  expect(m.lanes.map(l => l.tone)).toEqual(['success', 'success', 'error', 'success', 'claude', 'inactive', 'inactive', 'inactive'])
  expect(m.lanes.map(l => l.mark)).toEqual(['done', 'done', 'failed', 'done', 'current', 'pending', 'pending', 'pending'])
  expect(new Set(m.lanes.map(l => l.key)).size).toBe(m.lanes.length)
  expect(m.rounds).toEqual([{ round: 1, sound: false, counts: { blocker: 0, major: 2, minor: 0, nit: 1 } }])
})

test('harness-chart: a row with no rounds has no round bars', () => {
  const m = harnessModel(row({ stage: 'plan', rounds: [] }))
  expect(m.rounds).toEqual([])
  const { source } = harnessSvg(m, { say })
  expect(source).not.toContain('critique rounds')
  expect(source).toContain('height="78"')
})

test('harness-chart: harnessSvg is an escaped svg with a one-line alt', () => {
  const m = harnessModel(critique2)
  const { source, alt } = harnessSvg(m, { say })
  expect(source.startsWith('<svg')).toBe(true)
  expect(source.endsWith('</svg>')).toBe(true)
  expect(source).toContain('a &lt;b&gt; &amp; &quot;c&quot; &#39;d&#39;')
  expect(source).not.toContain('<b>')
  expect(source).toContain('✘')
  expect(alt.length).toBeGreaterThan(0)
  expect(alt.includes('\n')).toBe(false)
  expect(alt).toContain('3 of 8 steps done')
  expect(alt).toContain('1 critique rounds')
  for (const r of rows) {
    const a = harnessSvg(harnessModel(r), { say })
    expect(a.alt.length).toBeGreaterThan(0)
    expect(a.alt.includes('\n')).toBe(false)
    expect(a.source.startsWith('<svg')).toBe(true)
  }
})

test('harness-chart: harnessRaster clamps columns to 1..512, 2 rows, 12 bytes a cell', () => {
  for (const cols of [40, 106, 186]) {
    for (const r of rows) {
      const g = harnessRaster(harnessModel(r), cols)
      expect(g).toMatchObject({ key: 'harness-rail', columns: cols, rows: 2 })
      expect(bytes(g.cells).length).toBe(cols * 2 * 12)
    }
  }
  const m = harnessModel(rows[0]!)
  expect(harnessRaster(m, 0).columns).toBe(1)
  expect(harnessRaster(m, -5).columns).toBe(1)
  expect(harnessRaster(m, NaN).columns).toBe(1)
  expect(harnessRaster(m, 9999).columns).toBe(512)
  expect(bytes(harnessRaster(m, 9999).cells).length).toBe(512 * 2 * 12)
  expect(harnessRaster({ title: '', lanes: [], rounds: [] }, 5).columns).toBe(5)
})

test('harness-chart: rasterCells pads short rows; wide glyphs become spaces; TONE_HEX are hex', () => {
  const r = rasterCells([[{ ch: 'a', fg: 1, bg: 2 }, { ch: '한', fg: 1, bg: 2 }], []])
  expect(r).toMatchObject({ columns: 2, rows: 2 })
  const b = bytes(r.cells)
  expect(b.readUInt32LE(0)).toBe(0x61)
  expect(b.readUInt32LE(12)).toBe(0x20)
  expect(b.readUInt32LE(2 * 12 + 4)).toBe(DEFAULT_COLOR)
  for (const h of Object.values(TONE_HEX)) expect(h).toMatch(/^#[0-9a-f]{6}$/)
})
