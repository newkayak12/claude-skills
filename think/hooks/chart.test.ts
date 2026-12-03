import { expect, test } from 'claude-code/testing'

import { DEFAULT_COLOR, TONE_HEX, chartKind, optionsModel, optionsRaster, optionsSvg, rasterCells, sparkGlyphs } from './think-chart'
import type { Debate, Option } from '../types'

const WORDS: Record<string, string> = { chartOptions: '{n} options', chartLeader: 'leading {id} {title}', chartCut: '{n} cut' }
const say = (k: string, v?: Record<string, string | number>) => (WORDS[k] ?? k).replace(/\{(\w+)\}/g, (_m, n: string) => String(v?.[n] ?? ''))

const opt = (id: string, title: string, pros: number, cons: number, cutBy: string | null = null): Option => ({ id, title, by: 'PO', pros, cons, cut: cutBy })
const debate = (options: Option[], text = 'queue design'): Debate => ({
  lines: [{ ts: '2026-01-01T00:00:00Z', round: 0, persona: 'PO', to: '', kind: 'option', text }],
  personas: ['PO'], options, phase: 2, speaking: null, ended: false, result: null, fallback: false,
})
const bytes = (cells: string) => {
  const b = Array.from(atob(cells), c => c.charCodeAt(0))
  return { length: b.length, readUInt32LE: (o: number) => (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0 }
}
const D = debate([opt('O1', 'Outbox table', 4, 1), opt('O2', 'Direct publish', 1, 3), opt('O3', 'Cron poll', 2, 2, 'too slow')])

test('think-chart: chartKind picks svg, raster, text; svg first', () => {
  expect(chartKind({ Svg: 1 })).toBe('svg')
  expect(chartKind({ Raster: 1 })).toBe('raster')
  expect(chartKind({})).toBe('text')
  expect(chartKind({ Svg: 1, Raster: 1 })).toBe('svg')
})

test('think-chart: sparkGlyphs length, extremes, zeros, NaN, resampling', () => {
  expect(sparkGlyphs([0, 8])).toBe('▁█')
  expect(sparkGlyphs([0, 0, 0])).toBe('▁▁▁')
  expect(sparkGlyphs([NaN, -3, 4])).toBe('▁▁█')
  expect(sparkGlyphs([])).toBe('')
  expect(sparkGlyphs([1, 2, 3, 4], 2)).toHaveLength(2)
  expect(sparkGlyphs([1, 2], 7)).toHaveLength(7)
  expect(sparkGlyphs([1, 2], 0)).toBe('')
})

test('think-chart: optionsModel one bar per option in log order, tones, leader', () => {
  const m = optionsModel(D)
  expect(m.bars.map(b => b.id)).toEqual(['O1', 'O2', 'O3'])
  expect(m.bars.map(b => b.tone)).toEqual(['success', 'warning', 'inactive'])
  expect(m.bars[2]!.cut).toBe(true)
  expect(m.leader).toBe('O1')
  expect(m.title).toBe('queue design')
  expect(optionsModel(debate([opt('O1', 'a', 2, 2), opt('O2', 'b', 3, 3)])).bars.map(b => b.tone)).toEqual(['success', 'success'])
})

test('think-chart: optionsModel leader is null on a tie, with no options, or when all are cut', () => {
  expect(optionsModel(debate([opt('O1', 'a', 3, 1), opt('O2', 'b', 4, 2)])).leader).toBeNull()
  expect(optionsModel(debate([])).leader).toBeNull()
  expect(optionsModel(debate([opt('O1', 'a', 5, 0, 'x')])).leader).toBeNull()
  expect(optionsModel(debate([opt('O1', 'a', 5, 0, 'x'), opt('O2', 'b', 1, 0)])).leader).toBe('O2')
})

test('think-chart: optionsSvg is an escaped svg, a row per option, one-line alt naming the leader', () => {
  const m = optionsModel(debate([opt('O1', 'a <b> & "c" \'d\'', 4, 1), opt('O2', 'two', 1, 2, 'no')], 'topic\nsecond'))
  const { source, alt } = optionsSvg(m, { say })
  expect(source.startsWith('<svg')).toBe(true)
  expect(source.endsWith('</svg>')).toBe(true)
  expect(source).toContain('a &lt;b&gt; &amp; &quot;c&quot; &#39;d&#39;')
  expect(source).not.toContain('<b>')
  expect(source.match(/font-size="12"/g)!.length).toBe(2)
  expect(source).toContain('height="72"')
  expect(alt.length).toBeGreaterThan(0)
  expect(alt.includes('\n')).toBe(false)
  expect(alt).toContain('leading O1')
  expect(alt).toContain('1 cut')
  expect(optionsSvg(optionsModel(debate([])), { say }).alt.length).toBeGreaterThan(0)
})

test('think-chart: optionsRaster clamps columns, 12 bytes a cell, rows per option', () => {
  expect(optionsRaster(optionsModel(D), 0).columns).toBe(1)
  expect(optionsRaster(optionsModel(D), 9999).columns).toBe(512)
  for (const cols of [1, 40, 106, 512]) {
    const g = optionsRaster(optionsModel(D), cols)
    expect(g).toMatchObject({ key: 'think-options', columns: cols, rows: 3 })
    expect(bytes(g.cells).length).toBe(g.columns * g.rows * 12)
  }
  const many = debate(Array.from({ length: 12 }, (_, i) => opt(`O${i}`, 't', 1, 1)))
  expect(optionsRaster(optionsModel(many), 40).rows).toBe(8)
})

test('think-chart: optionsRaster Hangul title is spaces; a cut option uses the inactive colour', () => {
  const g = optionsRaster(optionsModel(debate([opt('O1', '큐 설계', 3, 1, 'x'), opt('O2', 'ok', 3, 1)])), 60)
  const b = bytes(g.cells)
  const cell = (row: number, x: number) => (row * g.columns + x) * 12
  expect(b.readUInt32LE(cell(0, 0))).toBe(0x4f)
  expect(b.readUInt32LE(cell(0, 3))).toBe(0x20)
  expect(b.readUInt32LE(cell(0, 4))).toBe(0x20)
  const bgs = (row: number) => Array.from({ length: g.columns }, (_, x) => b.readUInt32LE(cell(row, x) + 8))
  const inactive = parseInt(TONE_HEX.inactive.slice(1), 16)
  expect(bgs(0).filter(c => c !== DEFAULT_COLOR)).toEqual(bgs(0).filter(c => c === inactive))
  expect(bgs(0).includes(inactive)).toBe(true)
  expect(bgs(1).includes(parseInt(TONE_HEX.success.slice(1), 16))).toBe(true)
  expect(bgs(1).includes(parseInt(TONE_HEX.error.slice(1), 16))).toBe(true)
  expect(bgs(1).includes(inactive)).toBe(false)
})

test('think-chart: rasterCells pads short rows; wide glyphs become spaces; TONE_HEX are hex', () => {
  const r = rasterCells([[{ ch: 'a', fg: 1, bg: 2 }, { ch: '한', fg: 1, bg: 2 }], []])
  expect(r).toMatchObject({ columns: 2, rows: 2 })
  const b = bytes(r.cells)
  expect(b.readUInt32LE(0)).toBe(0x61)
  expect(b.readUInt32LE(12)).toBe(0x20)
  expect(b.readUInt32LE(2 * 12 + 4)).toBe(DEFAULT_COLOR)
  for (const h of Object.values(TONE_HEX)) expect(h).toMatch(/^#[0-9a-f]{6}$/)
})
