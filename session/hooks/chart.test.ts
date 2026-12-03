import { expect, test } from 'claude-code/testing'

import {
  DEFAULT_COLOR, TONE_HEX, barText, carries, chartKind, churnOf, gauge, gaugeRaster, gaugeSvg, guardRaster, guardSvg, rasterCells,
  retroModel, retroRaster, retroSvg, sessionsModel, sessionsRaster, sessionsSvg, sourceCounts, sparkGlyphs, stepGaps, todayModel,
  todayRaster, todaySvg,
} from './session-chart'
import { todayLines } from './timer'
import type { BoardRow } from './board'

const WORDS: Record<string, string> = {
  chartRetro: '{files} files +{add} -{del}', chartSessions: '{n} sessions', chartToday: '{n} tasks, {total}', chartGuard: '{n} stops',
  chartMemo: '{chars}/{max} chars, {notes} notes', chartCut: 'cut', chartChars: 'chars', chartNotes: 'notes',
}
const say = (k: string, v?: Record<string, string | number>) => (WORDS[k] ?? k).replace(/\{(\w+)\}/g, (_m, n: string) => String(v?.[n] ?? ''))
const NASTY = 'a <b> & "c" \'d\''
const sound = (r: { source: string; alt: string }) => {
  expect(r.source.startsWith('<svg')).toBe(true)
  expect(r.alt.length).toBeGreaterThan(0)
  expect(r.alt.includes('\n')).toBe(false)
}
const bytes = (cells: string) => Array.from(atob(cells), c => c.charCodeAt(0))
const u32 = (b: number[], o: number) => (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0
const row = (over: Partial<BoardRow>): BoardRow => ({ sessionId: 's1', root: '/r', branch: 'main', repo: 'demo', percent: 40, usd: 1, task: '', runs: {}, ts: 0, ...over })

test('session-chart: chartKind picks svg, raster, text; svg first', () => {
  expect(chartKind({ Svg: 1 })).toBe('svg')
  expect(chartKind({ Raster: 1 })).toBe('raster')
  expect(chartKind({})).toBe('text')
  expect(chartKind({ Svg: 1, Raster: 1 })).toBe('svg')
})

test('session-chart: carries is true only for the named element type and false on a throw', () => {
  expect(carries('Svg', () => ({ type: 'Svg' }))).toBe(true)
  expect(carries('Svg', () => ({ type: 'Box' }))).toBe(false)
  expect(carries('Svg', () => ({}))).toBe(false)
  expect(carries('Svg', () => { throw new Error('no') })).toBe(false)
})

test('session-chart: sparkGlyphs and barText', () => {
  expect(sparkGlyphs([0, 8])).toBe('▁█')
  expect(sparkGlyphs([NaN, -3, 4])).toBe('▁▁█')
  expect(sparkGlyphs([])).toBe('')
  expect(sparkGlyphs([1, 2], 7)).toHaveLength(7)
  expect(barText(5, 10, 4)).toBe('▰▰▱▱')
  expect(barText(99, 10, 3)).toBe('▰▰▰')
  expect(barText(1, 0, 3)).toBe('▱▱▱')
  expect(barText(NaN, 10, 2)).toBe('▱▱')
  expect(barText(1, 2, -1)).toBe('')
})

test('session-chart: churnOf parses +a -d and survives malformed or empty input', () => {
  const c = churnOf({ 'src/a.ts': '+12 -3', 'b.md': 'junk', 'c.ts': '' }, ['/w/src/a.ts', '/w/b.md', '/w/c.ts', '/w/none.ts'])
  expect(c).toEqual([
    { file: '/w/src/a.ts', add: 12, del: 3 }, { file: '/w/b.md', add: 0, del: 0 },
    { file: '/w/c.ts', add: 0, del: 0 }, { file: '/w/none.ts', add: 0, del: 0 },
  ])
  expect(churnOf({}, [])).toEqual([])
})

test('session-chart: stepGaps skips turn breaks', () => {
  expect(stepGaps([100, 160, 0, 1000, 1500])).toEqual([60, 500])
  expect(stepGaps([])).toEqual([])
  expect(stepGaps([5])).toEqual([])
})

test('session-chart: todayModel orders like todayLines and sums', () => {
  const day = '2026-12-03'
  const log = [{ name: 'a', ms: 60000, day }, { name: 'b', ms: 600000, day }, { name: 'a', ms: 60000, day }, { name: 'z', ms: 1, day: '2020-01-01' }]
  const m = todayModel(log, day)
  expect(m.rows.map(r => r.name)).toEqual(['b', 'a'])
  expect(m.total).toBe(720000)
  expect(todayLines(log, day).slice(0, 2).map(l => l.trim().split(/\s+/)[1])).toEqual(m.rows.map(r => r.name))
  expect(todayModel([], day)).toEqual({ rows: [], total: 0 })
})

test('session-chart: sessionsModel clamps percent and tones by level', () => {
  const m = sessionsModel([row({ percent: 10, task: 't' }), row({ percent: 70 }), row({ percent: 120 }), row({ percent: NaN })])
  expect(m.map(s => s.percent)).toEqual([10, 70, 100, 0])
  expect(m.map(s => s.tone)).toEqual(['success', 'warning', 'error', 'success'])
  expect(sessionsModel([row({ percent: 49 }), row({ percent: 50 }), row({ percent: 79 }), row({ percent: 80 })]).map(s => s.tone))
    .toEqual(['success', 'warning', 'warning', 'error'])
  expect(m[0]!.name).toBe('t')
  expect(m[1]!.name).toBe('demo')
})

test('session-chart: sourceCounts and gauge', () => {
  expect(sourceCounts([{ source: 'guard' }, { source: 'native' }, { source: 'guard' }, { source: 'declined' }])).toEqual({ guard: 2, native: 1, declined: 1, total: 4 })
  expect(sourceCounts([])).toEqual({ guard: 0, native: 0, declined: 0, total: 0 })
  const n = (len: number) => ({ text: 'x'.repeat(len), ts: 0 })
  expect(gauge([n(600)], [n(600)])).toMatchObject({ chars: 1200, maxChars: 1200, notes: 2, maxNotes: 8, cut: false })
  expect(gauge([n(601)], [n(600)]).cut).toBe(true)
  expect(gauge(Array.from({ length: 9 }, () => n(1)), []).cut).toBe(true)
  expect(gauge(Array.from({ length: 8 }, () => n(1)), []).cut).toBe(false)
})

test('session-chart: every Svg is an svg with escaped labels and a one-line alt', () => {
  const retro = retroModel({ 'x.ts': '+5 -1' }, [`/w/${NASTY}`, '/w/x.ts'], [100, 200, 0, 900, 1000])
  const outs = [
    retroSvg(retro, { say }),
    retroSvg(retroModel({}, [], []), { say }),
    sessionsSvg(sessionsModel([row({ task: NASTY })]), { say }),
    sessionsSvg([], { say }),
    todaySvg(todayModel([{ name: NASTY, ms: 60000, day: 'd' }], 'd'), { say }),
    guardSvg(sourceCounts([{ source: 'guard' }]), { say }),
    gaugeSvg(gauge([{ text: 'hi', ts: 0 }], []), { say: (k, v) => (k === 'chartMemo' ? `${NASTY}\nmemo` : say(k, v)) }),
  ]
  for (const o of outs) sound(o)
  for (const o of [outs[0]!, outs[2]!, outs[4]!]) {
    expect(o.source).not.toMatch(/<b>/)
    expect(o.source).toContain('a &lt;b&gt; &amp; &quot;c&quot; &#39;d&#39;')
  }
  expect(retroSvg(retro, { say }).source).toContain(TONE_HEX.success)
  expect(gaugeSvg(gauge([], []), { say }).alt).not.toContain('cut')
  expect(gaugeSvg(gauge(Array.from({ length: 9 }, () => ({ text: 'x', ts: 0 })), []), { say }).alt).toContain('cut')
})

test('session-chart: every Raster is a whole grid of the asked columns, bars coloured by tone', () => {
  const rs = [
    retroRaster(retroModel({ 'a.ts': '+9 -3' }, ['a.ts'], []), 40),
    sessionsRaster(sessionsModel([row({ percent: 90 }), row({ percent: 5 })]), 30),
    todayRaster(todayModel([{ name: 'a', ms: 1000, day: 'd' }], 'd'), 20),
    guardRaster(sourceCounts([{ source: 'native' }]), 25),
    gaugeRaster(gauge([], []), 25),
  ]
  for (const r of rs) {
    expect(bytes(r.cells)).toHaveLength(r.columns * r.rows * 12)
    expect(r.rows).toBeGreaterThan(0)
  }
  expect(rs.map(r => r.columns)).toEqual([40, 30, 20, 25, 25])
  expect(rs[1]!.rows).toBe(2)
  const b = bytes(rs[1]!.cells)
  const bgs = Array.from({ length: rs[1]!.columns }, (_, x) => u32(b, x * 12 + 8))
  expect(bgs).toContain(parseInt(TONE_HEX.error.slice(1), 16))
  expect(bgs).toContain(DEFAULT_COLOR)
  expect(retroRaster({ churn: [], gaps: [] }, 0).columns).toBe(1)
  expect(sessionsRaster([], 10).rows).toBe(1)
})

test('session-chart: rasterCells pads short rows and blanks wide glyphs', () => {
  const r = rasterCells([[{ ch: 'a', fg: 1, bg: 2 }], [{ ch: '한', fg: 1, bg: 2 }, { ch: 'b', fg: 1, bg: 2 }]])
  expect(r.columns).toBe(2)
  const b = bytes(r.cells)
  expect(u32(b, 0)).toBe(0x61)
  expect(u32(b, 12)).toBe(0x20)
  expect(u32(b, 20)).toBe(DEFAULT_COLOR)
  expect(u32(b, 24)).toBe(0x20)
})
