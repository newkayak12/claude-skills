import { expect, test } from 'claude-code/testing'

import { achievements } from '../data/achievements.ts'
import type { Entry } from './failures.ts'
import { DEFAULT_COLOR, TONE_HEX, chartKind, failureDays, meter, rasterCells, sparkGlyphs, trophyModel, trophyRaster, trophySvg } from './trophy-chart.ts'

const WORDS: Record<string, string> = {
  chartShelf: '{done} of {total} unlocked', chartKind_first_use: 'First', chartKind_collect: 'Collect', chartKind_combo: 'Combo', chartKind_streak: 'Streak', chartKind_repeat: 'Repeat',
}
const say = (k: string, v?: Record<string, string | number>) => (WORDS[k] ?? k).replace(/\{(\w+)\}/g, (_m, n: string) => String(v?.[n] ?? ''))

const TODAY = '2026-11-10'
const UNLOCKED = { 'first-blood': '2026-11-09', 'first-develop': '2026-11-09', 'first-think': '2026-11-10', 'first-write': '2026-11-10', 'first-agents': '2026-11-10' }
const USES = [['think:grill', 'think'], ['develop:clean-code', 'develop'], ['write:adr', 'write']].map(([skill, plugin], i) => ({ skill: skill!, plugin: plugin!, day: TODAY, session: 's', ts: i + 1 }))
const bytes = (cells: string) => {
  const raw = atob(cells)
  const b = Array.from(raw, c => c.charCodeAt(0))
  return { length: b.length, readUInt32LE: (o: number) => (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0 }
}
const empty = () => trophyModel(achievements, [], {}, TODAY)
const seeded = () => trophyModel(achievements, USES, UNLOCKED, TODAY)

test('trophy-chart: chartKind picks svg, raster, text; svg first', () => {
  expect(chartKind({ Svg: 1 })).toBe('svg')
  expect(chartKind({ Raster: 1 })).toBe('raster')
  expect(chartKind({})).toBe('text')
  expect(chartKind({ Svg: 1, Raster: 1 })).toBe('svg')
})

test('trophy-chart: sparkGlyphs length, extremes, zeros, NaN, resampling', () => {
  expect(sparkGlyphs([0, 8])).toBe('▁█')
  expect(sparkGlyphs([0, 0, 0])).toBe('▁▁▁')
  expect(sparkGlyphs([NaN, -3, 4])).toBe('▁▁█')
  expect(sparkGlyphs([])).toBe('')
  expect(sparkGlyphs([1, 2, 3, 4], 2)).toHaveLength(2)
  expect(sparkGlyphs([1, 2], 7)).toHaveLength(7)
  expect(sparkGlyphs([1, 2], 0)).toBe('')
})

test('trophy-chart: meter counts cells and clamps', () => {
  expect(meter(5, 10, 8)).toEqual({ on: 4, off: 4 })
  expect(meter(0, 10, 8)).toEqual({ on: 0, off: 8 })
  expect(meter(20, 10, 8)).toEqual({ on: 8, off: 0 })
  expect(meter(3, 0, 8)).toEqual({ on: 0, off: 8 })
  expect(meter(NaN, 10, 8)).toEqual({ on: 0, off: 8 })
  expect(meter(1, 2, 0)).toEqual({ on: 0, off: 0 })
})

test('trophy-chart: an empty profile is 0 of the whole catalog, kinds in fixed order summing to total', () => {
  const m = empty()
  expect(m).toMatchObject({ done: 0, total: achievements.length })
  expect(m.total).toBe(80)
  expect(m.kinds.map(k => k.kind)).toEqual(['first_use', 'collect', 'combo', 'streak', 'repeat'])
  expect(m.kinds.reduce((n, k) => n + k.total, 0)).toBe(80)
  expect(m.tiles).toHaveLength(80)
  expect(m.tiles.every(t => t.state === 'locked')).toBe(true)
  expect(m.days).toHaveLength(14)
  expect(m.days.every(n => n === 0)).toBe(true)
})

test('trophy-chart: a seeded profile counts unlocks, days and the next goal', () => {
  const m = seeded()
  expect(m.done).toBe(5)
  expect(m.kinds.reduce((n, k) => n + k.done, 0)).toBe(5)
  expect(m.tiles.map(t => t.id)).toEqual(achievements.map(a => a.id))
  expect(m.days).toHaveLength(14)
  expect(m.days.slice(-2)).toEqual([2, 3])
  expect(m.next).not.toBeNull()
  const next = achievements.find(a => a.id === m.next!.id)!
  expect(next.hidden).toBeUndefined()
  expect(m.next!.need).toBeGreaterThan(m.next!.have)
})

test('trophy-chart: hidden locked achievements are never named and stay locked', () => {
  const hidden = achievements.filter(a => a.hidden)
  expect(hidden.length).toBeGreaterThan(0)
  const m = seeded()
  for (const a of hidden) expect(m.tiles.find(t => t.id === a.id)!.state).toBe('locked')
  expect(m.next === null || !hidden.some(a => a.id === m.next!.id)).toBe(true)
  const { source, alt } = trophySvg(m, { say })
  for (const a of hidden) for (const s of [a.id, a.title, a.description]) {
    expect(source).not.toContain(s)
    expect(alt).not.toContain(s)
  }
  const only = trophyModel(hidden.slice(0, 1), [], {}, TODAY)
  expect(only.next).toBeNull()
})

test('trophy-chart: failureDays counts per day over 14 days ending today', () => {
  const e = (day: string) => ({ ts: 1, day, kind: 'bug', reason: 'is_error', session: 's', local: {} }) as Entry
  const d = failureDays([e('2026-11-10'), e('2026-11-10'), e('2026-11-09'), e('2026-10-01')], TODAY)
  expect(d).toHaveLength(14)
  expect(d.slice(-2)).toEqual([1, 2])
  expect(d.reduce((n, v) => n + v, 0)).toBe(3)
  expect(failureDays([], TODAY)).toEqual(new Array(14).fill(0))
})

test('trophy-chart: trophySvg is an svg with a one-line alt naming done and total', () => {
  const { source, alt } = trophySvg(seeded(), { say })
  expect(source.startsWith('<svg')).toBe(true)
  expect(source.endsWith('</svg>')).toBe(true)
  expect(alt.length).toBeGreaterThan(0)
  expect(alt.includes('\n')).toBe(false)
  expect(alt).toContain('5 of 80 unlocked')
  expect(trophySvg(empty(), { say }).alt).toContain('0 of 80 unlocked')
})

test('trophy-chart: trophySvg escapes < & " and \'', () => {
  const nasty = (k: string, v?: Record<string, string | number>) => (k === 'chartShelf' ? `a <b> & "c" 'd' ${v?.done}` : k)
  const { source } = trophySvg(empty(), { say: nasty })
  expect(source).toContain('a &lt;b&gt; &amp; &quot;c&quot; &#39;d&#39; 0')
  expect(source).not.toContain('<b>')
})

test('trophy-chart: trophyRaster honours columns, 2 rows, 12 bytes a cell, gold for unlocked', () => {
  for (const cols of [1, 40, 106, 186, 512]) {
    for (const m of [empty(), seeded()]) {
      const g = trophyRaster(m, cols)
      expect(g).toMatchObject({ key: 'trophy-shelf', columns: cols, rows: 2 })
      expect(bytes(g.cells).length).toBe(cols * 2 * 12)
    }
  }
  expect(trophyRaster(seeded(), 0).columns).toBe(1)
  expect(trophyRaster(seeded(), 9999).columns).toBe(512)
  const gold = parseInt(TONE_HEX.gold.slice(1), 16)
  const bgs = (m: ReturnType<typeof empty>) => {
    const b = bytes(trophyRaster(m, 80).cells)
    return Array.from({ length: 80 }, (_, i) => b.readUInt32LE(i * 12 + 8))
  }
  expect(bgs(seeded()).filter(c => c === gold).length).toBe(5)
  expect(bgs(empty()).includes(gold)).toBe(false)
})

test('trophy-chart: rasterCells pads short rows; wide glyphs become spaces; TONE_HEX are hex', () => {
  const r = rasterCells([[{ ch: 'a', fg: 1, bg: 2 }, { ch: '한', fg: 1, bg: 2 }], []])
  expect(r).toMatchObject({ columns: 2, rows: 2 })
  const b = bytes(r.cells)
  expect(b.readUInt32LE(0)).toBe(0x61)
  expect(b.readUInt32LE(12)).toBe(0x20)
  expect(b.readUInt32LE(2 * 12 + 4)).toBe(DEFAULT_COLOR)
  expect(Object.keys(TONE_HEX).sort()).toEqual(['claude', 'error', 'gold', 'inactive', 'success', 'warning'])
  for (const h of Object.values(TONE_HEX)) expect(h).toMatch(/^#[0-9a-f]{6}$/)
})
