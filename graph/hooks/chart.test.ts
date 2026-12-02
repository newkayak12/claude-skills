import { expect, test } from 'claude-code/testing'

import { DEFAULT_COLOR, TONE_HEX, chartKind, flowModel, flowRaster, flowSvg, rasterCells, sparkGlyphs } from './graph-chart'
import { DEMO_NOW, DEMO_SCENARIOS, demoRows } from './graph-draw'
import type { GraphRow, GraphRowNode } from '../types'

const WORDS: Record<string, string> = { chartFlow: 'Flow', chartLanes: '{done} of {total} steps done', chartTry: 'try {n}' }
const say = (k: string, v?: Record<string, string | number>) => (WORDS[k] ?? k).replace(/\{(\w+)\}/g, (_m, n: string) => String(v?.[n] ?? ''))

const rows = DEMO_SCENARIOS.flatMap(s => demoRows(s))
const nd = (node_id: string, state: string, o: Partial<GraphRowNode> = {}): GraphRowNode => {
  const [stage = '', sg = null, n = null] = node_id.split(':')
  return { node_id, stage, subgoal_id: sg === 'goal' ? null : sg, state, attempt: n === null ? 1 : Number(n), agent: null, started_at: null, finished_at: null, reason: null, feedback: null, last_step: null, ...o }
}
const row = (nodes: GraphRowNode[], over: Partial<GraphRow> = {}): GraphRow => ({ ...rows[0]!, subgoals: [{ id: 'U1', title: 't' }], nodes, ...over })
const bytes = (cells: string) => {
  const raw = atob(cells)
  const b = Array.from(raw, c => c.charCodeAt(0))
  return { length: b.length, readUInt32LE: (o: number) => (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0 }
}

test('graph-chart: chartKind picks svg, raster, text; svg first', () => {
  expect(chartKind({ Svg: 1 })).toBe('svg')
  expect(chartKind({ Raster: 1 })).toBe('raster')
  expect(chartKind({})).toBe('text')
  expect(chartKind({ Svg: 1, Raster: 1 })).toBe('svg')
})

test('graph-chart: sparkGlyphs length, extremes, zeros, NaN, resampling', () => {
  expect(sparkGlyphs([0, 8])).toBe('▁█')
  expect(sparkGlyphs([0, 0, 0])).toBe('▁▁▁')
  expect(sparkGlyphs([NaN, -3, 4])).toBe('▁▁█')
  expect(sparkGlyphs([])).toBe('')
  expect(sparkGlyphs([1, 2, 3, 4], 2)).toHaveLength(2)
  expect(sparkGlyphs([1, 2], 7)).toHaveLength(7)
  expect(sparkGlyphs([NaN, NaN], 3)).toBe('▁▁▁')
  expect(sparkGlyphs([1, 2], 0)).toBe('')
})

test('graph-chart: flowModel orders lanes and keeps the latest attempt', () => {
  const m = flowModel(row([
    nd('report', 'pending'), nd('gate:goal:1', 'pending'), nd('gate:U1:1', 'failed'), nd('test:U1:1', 'done'),
    nd('implement:U1:2', 'running', { started_at: 1000 }), nd('implement:U1:1', 'done', { started_at: 0, finished_at: 500 }), nd('plan', 'done'),
    nd('critique', 'skipped'),
  ]), 4000)
  expect(m.lanes.map(l => l.key)).toEqual(['plan', 'implement:U1', 'test:U1', 'gate:U1', 'gate', 'report'])
  const impl = m.lanes[1]!
  expect(impl).toMatchObject({ attempt: 2, state: 'running', tone: 'claude', wallMs: 3000, subgoal: 'U1' })
  expect('wallMs' in m.lanes[0]!).toBe(false)
  expect(m.lanes[3]!.tone).toBe('error')
})

test('graph-chart: flowModel on every demo row invents no wallMs', () => {
  for (const r of rows) {
    const m = flowModel(r, DEMO_NOW)
    expect(m.lanes.length).toBe(r.nodes.length === 0 ? 0 : m.lanes.length)
    for (const l of m.lanes) {
      const n = r.nodes.find(x => x.node_id === `${l.key}:${l.attempt}` || x.node_id === l.key || (l.key === 'gate' && x.node_id === `gate:goal:${l.attempt}`))
      expect(n).toBeDefined()
      if (n!.started_at === null) expect(l.wallMs).toBeUndefined()
    }
  }
})

test('graph-chart: flowSvg is an escaped svg with a one-line alt', () => {
  const m = flowModel(row([nd('plan', 'done', { started_at: 0, finished_at: 60000 }), nd('implement:U1:1', 'running', { started_at: 60000 })], { request: 'a <b> & "c"' }), 120000)
  const { source, alt } = flowSvg(m, { say })
  expect(source.startsWith('<svg')).toBe(true)
  expect(source.endsWith('</svg>')).toBe(true)
  expect(source).toContain('a &lt;b&gt; &amp; &quot;c&quot;')
  expect(source).not.toContain('<b>')
  expect(alt.length).toBeGreaterThan(0)
  expect(alt.includes('\n')).toBe(false)
  expect(alt).toContain('1 of 2 steps done')
  expect(alt).toContain('implement U1 try 1')
  for (const r of rows) expect(flowSvg(flowModel(r, DEMO_NOW), { say }).alt.length).toBeGreaterThan(0)
})

test('graph-chart: flowRaster honours columns exactly, 2 rows, 12 bytes a cell', () => {
  for (const cols of [40, 106, 186]) {
    for (const r of rows) {
      const g = flowRaster(flowModel(r, DEMO_NOW), cols)
      expect(g).toMatchObject({ key: 'graph-flow', columns: cols, rows: 2 })
      expect(bytes(g.cells).length).toBe(cols * 2 * 12)
    }
  }
  expect(flowRaster({ title: '', lanes: [] }, 5).columns).toBe(5)
  expect(flowRaster(flowModel(rows[0]!, DEMO_NOW), 0).columns).toBe(1)
})

test('graph-chart: rasterCells pads short rows; wide glyphs become spaces; TONE_HEX are hex', () => {
  const r = rasterCells([[{ ch: 'a', fg: 1, bg: 2 }, { ch: '한', fg: 1, bg: 2 }], []])
  expect(r).toMatchObject({ columns: 2, rows: 2 })
  const b = bytes(r.cells)
  expect(b.readUInt32LE(0)).toBe(0x61)
  expect(b.readUInt32LE(12)).toBe(0x20)
  expect(b.readUInt32LE(2 * 12 + 4)).toBe(DEFAULT_COLOR)
  for (const h of Object.values(TONE_HEX)) expect(h).toMatch(/^#[0-9a-f]{6}$/)
})
