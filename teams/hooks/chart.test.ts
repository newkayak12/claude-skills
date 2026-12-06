import { expect, test } from 'claude-code/testing'

import { STRINGS } from './mod'
import { DEFAULT_COLOR, TONE_HEX, chartKind, costSteps, packageSvg, rasterCells, sparkGlyphs, timelineModel, timelineRaster, timelineRasterMin, timelineSvg } from './teams-chart'
import { costText, floorSummary, phaseSummary, plain, rowTone, since, width } from './teams-draw'

// the chart keys mod.tsx adds to STRINGS (s3); until then the test supplies them
const NEW = {
  en: { chartCostByPhase: 'cost by Phase', chartTimeline: 'Timeline', chartPackages: 'Packages', chartTotal: 'recorded {usd}', chartByPhase: 'by Phase', chartProgress: 'progress', chartCost: 'cost', chartGranularity: 'cost is per Phase, not finer', chartMore: '+{k} more', chartShare: '{pct}% of cost' },
  ko: { chartCostByPhase: 'Phase별 비용', chartTimeline: '타임라인', chartPackages: '패키지', chartTotal: '기록 {usd}', chartByPhase: 'Phase별', chartProgress: '진행', chartCost: '비용', chartGranularity: '비용은 Phase 단위, 더 잘게는 없음', chartMore: '+{k}개 더', chartShare: '비용의 {pct}%' },
} as Record<string, Record<string, string>>
const sayOf = (lang: 'en' | 'ko') => ((k: string, v?: Record<string, string | number>) =>
  String(NEW[lang]![k] ?? (STRINGS[lang] as Record<string, string>)[k] ?? k).replace(/\{(\w+)\}/g, (_m, n: string) => String(v?.[n] ?? ''))) as never
const en = sayOf('en')
const ko = sayOf('ko')

const stage = (key: string, state: string) => ({ key, state })
const item = (key: string, title: string, state: string) => ({ key, title, state, doing: '', icon: '', word: '', word_key: '', last_verdict: null, cost_usd: null, cost_estimated: false, try: null, max: null, live: false, elapsed_ms: null, run_file: null, owner_key: '' })
const entry = (over: Record<string, unknown> = {}) => ({
  task_id: 'E-1', key: 'E-1', title: 'Cancel payment API', live: true, state: 'running', day: 1, done: 1, total: 3, created_at: 0, age_ms: null,
  now: { kind: '', subject: null, detail: null }, you: { count: 0, items: [] }, work: [], log: [], cost: { usd: 1.5, turns: 3 }, harness: null,
  stages: [stage('plan', 'done'), stage('build', 'running'), stage('integrate', 'failed'), stage('qa', 'pending'), stage('gate', 'pending'), stage('report', 'pending')],
  items: [item('E-1/S1', 'Refund rule', 'done'), item('E-1/S2', 'Cancel endpoint', 'acting'), item('E-1/S3', 'Audit log', 'failed')],
  workers: [], handoffs: [],
  metrics: { stages: [{ stage: 'plan', cost_usd: 0.25, retry_cost_usd: 0, wall_ms: 120000 }, { stage: 'build', cost_usd: 1, retry_cost_usd: 0.25, wall_ms: 600000 }] },
  ...over,
}) as never

test('chart: chartKind picks svg, raster, text from the resolved table', () => {
  expect(chartKind({ Svg: 1 })).toBe('svg')
  expect(chartKind({ Raster: 1 })).toBe('raster')
  expect(chartKind({})).toBe('text')
  expect(chartKind({ Svg: 1, Raster: 1 })).toBe('svg')
})

test('chart: sparkGlyphs length, extremes, zeros, NaN and negatives, resampling', () => {
  expect(sparkGlyphs([0, 1, 2, 4, 8])).toHaveLength(5)
  expect(sparkGlyphs([0, 8])).toBe('▁█')
  expect(sparkGlyphs([0, 0, 0])).toBe('▁▁▁')
  expect(sparkGlyphs([NaN, -3, 4])).toBe('▁▁█')
  expect(sparkGlyphs([1, 2, 3, 4], 2)).toHaveLength(2)
  expect(sparkGlyphs([])).toBe('')
  for (const ch of sparkGlyphs([1, 2, 3, 4, 5, 6, 7, 8])) expect('▁▂▃▄▅▆▇█'.includes(ch)).toBe(true)
})

test('chart: timelineModel reads only the ledger; an absent number is absent, a recorded 0 stays 0', () => {
  const m = timelineModel(entry(), en, rowTone)
  expect(m.segs.map(s => s.key)).toEqual(['plan', 'build', 'integrate', 'qa', 'gate', 'report'])
  expect(m.segs[0]).toMatchObject({ state: 'done', tone: 'success', usd: 0.25, wallMs: 120000 })
  expect(m.segs[1]).toMatchObject({ usd: 1.25, wallMs: 600000, tone: 'claude' })
  expect(m.segs[2]!.tone).toBe('error')
  expect('usd' in m.segs[3]! || 'wallMs' in m.segs[3]!).toBe(false)
  expect(m.totalUsd).toBe(1.5)
  expect(m.totalMs).toBe(720000)
  const zero = timelineModel(entry({ metrics: { stages: [{ stage: 'plan', cost_usd: 0, retry_cost_usd: 0, wall_ms: 0 }] } }), en, rowTone)
  expect(zero.segs[0]).toMatchObject({ usd: 0, wallMs: 0 })
  expect(zero.totalUsd).toBe(0)
  const none = timelineModel(entry({ metrics: undefined }), en, rowTone)
  expect(none.totalUsd).toBeUndefined()
  expect(none.totalMs).toBeUndefined()
  const held = timelineModel(entry({ hold: { reason: 'r', since: 's', by: 'b' } }), en, rowTone)
  expect(held.segs[1]!.tone).toBe('suggestion')
})

test('chart: timelineModel of a size-S entry has its five steps; a shared Phase carries no ledger number', () => {
  const steps = ['plan', 'implement', 'test', 'gate', 'report'].map((key, i) => ({ key, state: i === 0 ? 'done' : 'pending', phase: [1, 2, 2, 5, 6][i], acting: 0, you: 0, stalled: 0 }))
  const m = timelineModel(entry({ steps, metrics: { stages: [{ stage: 'plan', cost_usd: 0.5, retry_cost_usd: 0, wall_ms: 1000 }, { stage: 'build', cost_usd: 2, retry_cost_usd: 0, wall_ms: 1000 }] } }), en, rowTone)
  expect(m.segs.map(s => s.key)).toEqual(['plan', 'implement', 'test', 'gate', 'report'])
  expect(m.segs[0]!.usd).toBe(0.5)
  expect(m.segs[1]!.usd).toBeUndefined()
  expect(m.segs[2]!.usd).toBeUndefined()
  expect(m.totalUsd).toBe(0.5)
})

test('chart: costSteps is cumulative, one point per Phase with a cost, none for a Phase without', () => {
  const steps = costSteps(timelineModel(entry(), en, rowTone))
  expect(steps).toEqual([{ atMs: 120000, usd: 0.25 }, { atMs: 720000, usd: 1.5 }])
  expect(costSteps(timelineModel(entry({ metrics: undefined }), en, rowTone))).toEqual([])
})

test('chart: the local money and duration text equal costText and since', () => {
  const m = timelineModel(entry(), en, rowTone)
  const { alt } = timelineSvg(m, { say: en })
  expect(alt).toContain(costText(1.5, false))
  expect(alt).toContain(since(120000))
  expect(alt).toContain(since(720000))
})

test('chart: timelineSvg carries each state colour, an alt with every number, per-Phase granularity, escaped labels, a size cap', () => {
  const m = timelineModel(entry({ title: '<b>&"x' }), en, rowTone)
  const { source, alt } = timelineSvg(m, { say: en, highlight: 2 })
  expect(source.startsWith('<svg')).toBe(true)
  for (const tone of ['success', 'claude', 'error', 'dim'] as const) expect(source).toContain(TONE_HEX[tone])
  expect(source).not.toContain('<b>')
  expect(source).toContain('&lt;b&gt;&amp;&quot;x')
  expect(source).toContain('stroke="#ffffff"')
  expect(alt).toContain('$1.50')
  expect(alt).toContain('$0.25')
  expect(alt).toContain('$1.25')
  expect(alt).toContain('per Phase')
  expect(alt).toContain('Plan done')
  expect(source.length).toBeLessThanOrEqual(131072)
  const big = timelineSvg(timelineModel(entry({ items: Array.from({ length: 40 }, (_, i) => item(`E-1/S${i}`, 'x'.repeat(60), 'done')) }), en, rowTone), { say: en })
  expect(big.source.length).toBeLessThanOrEqual(131072)
  const s = timelineSvg(timelineModel(entry({ steps: ['plan', 'implement', 'test', 'gate', 'report'].map((key, i) => ({ key, state: 'pending', phase: [1, 2, 2, 5, 6][i], acting: 0, you: 0, stalled: 0 })) }), en, rowTone), { say: en })
  expect((s.source.match(/<rect /g) ?? []).length).toBe(1 + 5)
})

test('chart: packageSvg draws each item state in its own colour and keeps mini bars clear of the connectors', () => {
  const states = ['acting', 'you', 'done', 'failed', 'idle', 'stalled']
  const items = states.map((s, i) => item(`E-1/S${i + 1}`, 'pkg', s))
  const stories = states.map((_, i) => ({ id: `E-1/S${i + 1}`, progress: { done: 1, total: 2 } }))
  const p = packageSvg(entry({ items, metrics: { stages: [], stories } }), en)!
  // item boxes are the rects at x=230; their fills must all differ
  const fills = [...p.source.matchAll(/<rect x="230" y="[\d.]+" width="\d+" height="22" rx="3" fill="(#[0-9a-f]{6})"/g)].map(m => m[1])
  expect(fills).toHaveLength(states.length)
  expect(new Set(fills).size).toBe(states.length)
  // every mini bar ends left of the right-hand connector start (x=480) and right of its box
  const bars = [...p.source.matchAll(/<rect x="(\d+)" y="[\d.]+" width="([\d.]+)" height="6"/g)].map(m => [Number(m[1]), Number(m[2])] as const)
  expect(bars.length).toBeGreaterThan(0)
  for (const [x, w] of bars) {
    expect(x + w).toBeLessThanOrEqual(480)
    expect(x).toBeGreaterThanOrEqual(230 + 210)
  }
})

test('chart: packageSvg is null for a size-S entry or no items, caps with +k more, escapes titles', () => {
  expect(packageSvg(entry({ steps: [] }), en)).toBeNull()
  expect(packageSvg(entry({ items: [] }), en)).toBeNull()
  const p = packageSvg(entry({ items: [item('E-1/S1', '<i>x', 'done')] }), en)!
  expect(p.source.startsWith('<svg')).toBe(true)
  expect(p.source).not.toContain('<i>')
  expect(p.alt).toContain('S1')
  const many = packageSvg(entry({ items: Array.from({ length: 12 }, (_, i) => item(`E-1/S${i + 1}`, 'pkg', 'acting')) }), en)!
  expect(many.source).toContain('+4 more')
  expect(many.source.length).toBeLessThanOrEqual(131072)
  expect(many.alt).toContain('S12')
})

test('chart: rasterCells encodes the d.ts vector, pads base64 only when needed, replaces glyphs that are not width 1', () => {
  expect(rasterCells([[{ ch: '█', fg: 0xff8800, bg: DEFAULT_COLOR }]])).toEqual({ columns: 1, rows: 1, cells: 'iCUAAACI/wAAAAAB' })
  const cell = { ch: 'a', fg: 0, bg: 0 }
  const g = rasterCells([[cell, cell, cell], [cell, cell, cell]])
  expect(g.columns).toBe(3)
  expect(g.rows).toBe(2)
  expect(g.cells).toHaveLength(Math.ceil((3 * 2 * 12) / 3) * 4)
  const wide = rasterCells([[{ ch: '한', fg: 0, bg: 0 }], [{ ch: '😀', fg: 0, bg: 0 }], [{ ch: ' ', fg: 0, bg: 0 }]])
  expect(wide.cells.slice(0, 16)).toBe(wide.cells.slice(32, 48))
  expect(wide.cells.slice(16, 32)).toBe(wide.cells.slice(32, 48))
  expect(rasterCells([[cell, { ch: 'a', fg: 0, bg: 0 }]]).cells).toHaveLength(32)
})

test('chart: timelineRaster clamps columns to 1..512, is 2 rows, keyed teams-timeline', () => {
  const m = timelineModel(entry(), en, rowTone)
  for (const [want, got] of [[40, 40], [0, 1], [9999, 512], [NaN, 1]] as const) {
    const r = timelineRaster(m, want)
    expect(r).toMatchObject({ key: 'teams-timeline', rows: 2, columns: got })
    expect(r.cells).toHaveLength(Math.ceil((got * 2 * 12) / 3) * 4)
  }
  const none = timelineRaster(timelineModel(entry({ metrics: undefined }), en, rowTone), 30)
  expect(none.columns).toBe(30)
})

test('chart: timelineRaster leaves a blank cell between neighbouring Phase labels', () => {
  const m = timelineModel(entry(), en, rowTone)
  for (const cols of [98, 178]) {
    const r = timelineRaster(m, cols)
    const bytes = Array.from(atob(r.cells), c => c.charCodeAt(0))
    const row = Array.from({ length: cols }, (_, x) => String.fromCodePoint((bytes[x * 12]! | (bytes[x * 12 + 1]! << 8) | (bytes[x * 12 + 2]! << 16)) || 0x20)).join('')
    expect(row).not.toMatch(/…\S/)
    expect(row).toMatch(/Int\S*\s+QA/)
  }
})

const rasterRows = (cols: number) => {
  const r = timelineRaster(timelineModel(entry(), en, rowTone), cols)
  const bytes = Array.from(atob(r.cells), c => c.charCodeAt(0))
  const at = (row: number, x: number) => String.fromCodePoint((bytes[(row * cols + x) * 12]! | (bytes[(row * cols + x) * 12 + 1]! << 8) | (bytes[(row * cols + x) * 12 + 2]! << 16)) || 0x20)
  return [0, 1].map(row => Array.from({ length: cols }, (_, x) => at(row, x)).join(''))
}
const PHASES = ['Plan', 'Build', 'Integrate', 'QA', 'Gate', 'Report']

test('chart: teams-182b: Phase names whole in the Raster at 100 and 46 columns, and in the Svg', () => {
  for (const cols of [100, 46]) {
    const row = rasterRows(cols)[0]!
    for (const p of PHASES) expect(row).toContain(p)
    expect(row).not.toContain('…')
  }
  const { source } = timelineSvg(timelineModel(entry(), en, rowTone), { say: en })
  const texts = [...source.matchAll(/<text [^>]*font-size="11" text-anchor="middle"[^>]*>([^<]*)<\/text>/g)].map(m => m[1])
  for (const p of PHASES) expect(texts).toContain(p)
  expect(timelineRasterMin(timelineModel(entry(), en, rowTone))).toBe(36)
})

test('chart: timelineRasterMin is Infinity for a size-S model whose labels hold Hangul, finite in en', () => {
  const steps = ['plan', 'implement', 'test', 'gate', 'report'].map((key, i) => ({ key, state: 'pending', phase: [1, 2, 2, 5, 6][i], acting: 0, you: 0, stalled: 0 }))
  const mk = (say: typeof en) => timelineModel(entry({ steps }), say, rowTone)
  const koModel = mk(ko)
  expect(koModel.segs.some(s => /[가-힣]/.test(s.label))).toBe(true)
  expect(timelineRasterMin(koModel)).toBe(Infinity)
  expect(Number.isFinite(timelineRasterMin(mk(en)))).toBe(true)
  expect(timelineRasterMin(timelineModel(entry(), en, rowTone))).toBe(36)
})

test('chart: teams-182b: no carried level under a Phase without cost', () => {
  const m = timelineModel(entry(), en, rowTone)
  const row2 = rasterRows(100)[1]!
  const row1 = rasterRows(100)[0]!
  const at = row1.indexOf('QA')
  expect(at).toBeGreaterThan(0)
  expect(row2.slice(at)).toBe(' '.repeat(100 - at))
  expect(row2.slice(0, at).trim().length).toBeGreaterThan(0)
  expect(m.segs[3]!.usd).toBeUndefined()
})

const INNERS = [186, 106, 60, 40]

test('chart: floorSummary is at most 3 lines, each within inner, in en and ko; a too-long line ends in …', () => {
  for (const say of [en, ko]) {
    for (const inner of INNERS) {
      const lines = floorSummary(entry({ title: 'A very long title '.repeat(5) }), say, inner, 60000)
      expect(lines.length).toBeGreaterThan(0)
      expect(lines.length).toBeLessThanOrEqual(3)
      for (const l of lines) expect(width(plain(l))).toBeLessThanOrEqual(inner)
    }
  }
  const many = floorSummary(entry({ items: Array.from({ length: 30 }, (_, i) => item(`E-1/S${i + 1}`, 'x', 'done')) }), en, 40)
  expect(width(plain(many[many.length - 1]!))).toBeLessThanOrEqual(40)
  const tight = floorSummary(entry(), en, 12, 60000)
  expect(plain(tight[0]!).endsWith('…')).toBe(true)
  for (const l of tight) expect(width(plain(l))).toBeLessThanOrEqual(12)
})

test('chart: floorSummary leaves out what the payload lacks and prints a recorded 0', () => {
  const none = floorSummary(entry({ metrics: undefined, items: [] }), en, 100, 60000)
  expect(none).toHaveLength(1)
  expect(plain(none[0]!)).toContain('STORY 1/3')
  expect(plain(none[0]!)).not.toContain('undefined')
  const zero = floorSummary(entry({ cost: { usd: 0, turns: 0 }, metrics: { stages: [{ stage: 'plan', cost_usd: 0, retry_cost_usd: 0, wall_ms: 0 }] } }), en, 120, 60000)
  expect(zero.map(plain).join('\n')).toContain('$0.00')
  expect(zero.map(plain).join('\n')).toContain('recorded $0.00')
  const full = floorSummary(entry(), en, 120, 60000).map(plain)
  expect(full[0]).toContain('1m')
  expect(full[0]).toContain('$1.50')
  expect(full[1]).toContain('by Phase')
  expect(full[1]).toContain('recorded $1.50')
  expect(full[2]).toContain('S1 ✔')
  expect(full[2]).toContain('S3 ✘')
})

test('chart: the progress sparkline is on an absolute scale: done █, running low, pending ▁, a running build follows the bar rule', () => {
  const progressOf = (e: never) => {
    const b = plain(floorSummary(e, en, 150, 60000)[1]!)
    return Array.from(b.slice(b.indexOf('progress ') + 'progress '.length)).slice(0, 6).join('')
  }
  const own = entry({ stages: [stage('plan', 'done'), stage('build', 'running'), stage('integrate', 'pending'), stage('qa', 'pending'), stage('gate', 'pending'), stage('report', 'pending')], phases: [{ key: 'build', workers: 4, done: 1 }] })
  const a = progressOf(own)
  expect(a[0]).toBe('█')
  expect(a[1]).not.toBe('█')
  expect(a[1]).not.toBe('▁')
  expect(a.slice(2)).toBe('▁▁▁▁')
  // no own workers: the EPIC's STORY progress when the Phase is the progress key, as the Phase bar draws it
  const viaEpic = progressOf(entry({ stages: [stage('plan', 'done'), stage('build', 'running'), stage('integrate', 'pending'), stage('qa', 'pending'), stage('gate', 'pending'), stage('report', 'pending')], progress: { key: 'build', done: 2, total: 4 } }))
  expect(viaEpic[1]).not.toBe('█')
  expect(viaEpic[1]).not.toBe('▁')
  // size-S: the running step follows progress sg k/n, as its FLOOR row bar does
  const sSteps = ['plan', 'implement', 'test', 'gate', 'report'].map((key, i) => ({ key, phase: [1, 2, 2, 5, 6][i], state: i === 0 ? 'done' : i === 1 ? 'running' : 'pending', you: 0, acting: 0, stalled: 0 }))
  const sOf = (k: number) => progressOf(entry({ steps: sSteps, progress: { key: 'sg', k, n: 4, stage_key: 'implement' } }))
  const s1 = sOf(1)
  const s3 = sOf(3)
  expect(s1[0]).toBe('█')
  expect(s1[1]).not.toBe('█')
  expect(s1[1]).not.toBe('▁')
  expect(s3[1]).not.toBe('▁')
  expect(s3[1] > s1[1]!).toBe(true)
  expect(s1.slice(2, 5)).toBe('▁▁▁')
  // not relative to the largest cost: a Phase that costs little but is done is still █
  expect(a[0]).toBe('█')
})

test('chart: floorSummary line b says Phase once, with the progress and cost labels and the recorded cost, in en and ko', () => {
  for (const [say, words] of [[en, ['progress', 'cost', 'recorded']], [ko, ['진행', '비용', '기록']]] as const) {
    const b = plain(floorSummary(entry(), say, 150, 60000)[1]!)
    for (const w of words) expect(b).toContain(w)
    expect(b.split('Phase').length - 1).toBe(1)
    expect(b).not.toContain('total')
    expect(b).not.toContain('합계')
  }
})

test('chart: phaseSummary shows the Phase bar, wall, cost and share, within inner in en and ko; absent data leaves its line out', () => {
  for (const say of [en, ko]) {
    for (const inner of INNERS) {
      for (const key of ['plan', 'build', 'integrate', 'qa'] as const) {
        const lines = phaseSummary(entry(), key, say, inner)
        expect(lines.length).toBeGreaterThan(0)
        for (const l of lines) expect(width(plain(l))).toBeLessThanOrEqual(inner)
      }
    }
  }
  const build = phaseSummary(entry(), 'build', en, 100).map(plain)
  expect(build[0]).toContain('2 Build')
  expect(build[1]).toContain('10m')
  expect(build[1]).toContain('$1.25')
  expect(build[1]).toContain('83% of cost')
  expect(phaseSummary(entry(), 'qa', en, 100)).toHaveLength(1)
  expect(plain(phaseSummary(entry(), 'plan', en, 100)[0]!)).toContain('██████████')
})
