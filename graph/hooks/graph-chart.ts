/*
 * Graph charts, pure: no `$`, no Ink, no JSX. Every function takes a GraphRow (or a model made from it) and returns strings
 * or plain data; mod.tsx decides which surface gets which. Presentation arithmetic over fields the row already carries
 * (node state, attempt, started_at, finished_at): a field the row lacks leaves its number out, nothing is inferred.
 * A row has no per-node cost, so time is the only series. The words come through `say` (keys chart* in mod.tsx STRINGS);
 * labels are escaped.
 */
import type { GraphRow, GraphRowNode } from '../types'

export type Say = (key: string, vars?: Record<string, string | number>) => string
export type Tone = 'success' | 'claude' | 'error' | 'inactive' | 'warning'
export type ChartKind = 'svg' | 'raster' | 'text'
// the chart a resolved element table allows: Svg where it has one, else the terminal's Raster, else Text only
export const chartKind = (ui: { Svg?: unknown; Raster?: unknown }): ChartKind => (ui.Svg !== undefined ? 'svg' : ui.Raster !== undefined ? 'raster' : 'text')

// one colour per tone, as hex: the Svg draws it, the Raster takes it as 0x00RRGGBB
export const TONE_HEX: Record<Tone, string> = {
  success: '#3fb950', claude: '#d97757', error: '#f85149', inactive: '#6e7681', warning: '#e3b341',
}
const rgb = (hex: string) => parseInt(hex.slice(1), 16)
const INK = '#0d1117'
const PAPER = '#161b22'
const TEXT = '#c9d1d9'
const MUTED = '#8b949e'
const inkOf = (tone: Tone) => (tone === 'inactive' ? TEXT : INK)

const SPARK = '▁▂▃▄▅▆▇█'
const fin = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

// One glyph per value, ▁ lowest to █ highest, scaled to the largest; NaN and negatives count as 0, all zeros is all ▁.
// With `w` the values are resampled to w glyphs (the largest of each bucket); w beyond the values repeats them.
export function sparkGlyphs(values: readonly number[], w?: number): string {
  const clean = values.map(v => (fin(v) && v > 0 ? v : 0))
  const n = w === undefined ? clean.length : Math.max(0, Math.floor(w))
  if (n === 0 || clean.length === 0) return ''
  const pts = n === clean.length ? clean : Array.from({ length: n }, (_, i) => {
    const a = Math.floor((i * clean.length) / n)
    const b = Math.max(a + 1, Math.floor(((i + 1) * clean.length) / n))
    return Math.max(...clean.slice(a, b))
  })
  const top = Math.max(...pts)
  return pts.map(v => SPARK[top === 0 ? 0 : Math.min(7, Math.round((v / top) * 7))]).join('')
}

/* --- the model: one source for the Svg and the Raster --- */

export type Lane = { key: string; label: string; state: string; tone: Tone; attempt?: number; subgoal?: string; wallMs?: number }
export type FlowModel = { title: string; lanes: Lane[] }

const toneOf = (state: string): Tone => (state === 'done' ? 'success' : state === 'running' ? 'claude' : state === 'failed' ? 'error' : 'inactive')
const latestOf = (nodes: GraphRowNode[]) => nodes.reduce<GraphRowNode | null>((a, n) => (a === null || (n.attempt ?? 0) >= (a.attempt ?? 0) ? n : a), null)

// Lanes in run order: plan, setgoal, critique, per subgoal its implement, test, gate (latest attempt), the goal gate, report.
// A stage the row has no node for, or whose node is skipped, has no lane. wallMs is finished_at - started_at, or now - started_at
// while the node runs; without started_at (or an end) it is absent.
export function flowModel(r: GraphRow, nowMs: number): FlowModel {
  const mk = (n: GraphRowNode, key: string, label: string, subgoal?: string): Lane => {
    const end = n.state === 'running' ? nowMs : n.finished_at
    const wall = n.started_at !== null && end !== null && fin(end) && end >= n.started_at ? end - n.started_at : undefined
    return {
      key, label, state: n.state, tone: toneOf(n.state),
      ...(n.attempt !== null ? { attempt: n.attempt } : {}), ...(subgoal !== undefined ? { subgoal } : {}), ...(wall !== undefined ? { wallMs: wall } : {}),
    }
  }
  const live = r.nodes.filter(n => n.state !== 'skipped')
  const lanes: Lane[] = []
  const single = (stage: string, sg: string | null, label: string) => {
    const n = latestOf(live.filter(x => x.stage === stage && x.subgoal_id === sg))
    if (n !== null) lanes.push(mk(n, sg === null ? stage : `${stage}:${sg}`, label, sg ?? undefined))
  }
  for (const s of ['plan', 'setgoal', 'critique']) single(s, null, s)
  for (const sg of r.subgoals) for (const s of ['implement', 'test', 'gate']) single(s, sg.id, `${s} ${sg.id}`)
  single('gate', null, 'goal gate')
  single('report', null, 'report')
  return { title: r.request, lanes }
}

/* --- small formatters --- */

const dur = (ms: number): string => {
  const m = Math.floor(ms / 60000)
  return ms < 60000 ? `${Math.floor(ms / 1000)}s` : m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`
}
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const cut = (s: string, n: number) => {
  const cs = Array.from(s)
  return cs.length <= n ? s : n <= 1 ? '…' : `${cs.slice(0, n - 1).join('')}…`
}

// lane widths from recorded wall time; a lane with none gets a small fixed share, and every lane has a floor
function widths(lanes: readonly Lane[], total: number, floor: number): number[] {
  const known = lanes.map(l => (l.wallMs !== undefined && l.wallMs > 0 ? l.wallMs : 0))
  const sum = known.reduce((n, v) => n + v, 0)
  const wgt = known.map(v => (v > 0 ? v : sum > 0 ? sum * 0.06 : 1))
  const all = wgt.reduce((n, v) => n + v, 0)
  const free = Math.max(0, total - floor * lanes.length)
  return wgt.map(v => floor + (all === 0 ? 0 : (free * v) / all))
}

const SVG_W = 640

// The flow as an Svg: one block per lane in run order, filled by its state (width by recorded wall time), the label inside and the
// wall time under it. The alt is one line: gates passed, then each running lane with its try.
export function flowSvg(model: FlowModel, opts: { say: Say }): { source: string; alt: string } {
  const { say } = opts
  const lanes = model.lanes
  const X0 = 20
  const ws = widths(lanes, SVG_W - 2 * X0, 22)
  const xs: number[] = []
  ws.reduce((x, w) => (xs.push(x), x + w), X0)
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SVG_W} 78" width="${SVG_W}" height="78" font-family="sans-serif">`,
    `<rect width="${SVG_W}" height="78" rx="8" fill="${PAPER}"/>`,
    `<text x="${X0}" y="18" font-size="13" font-weight="bold" fill="${TEXT}">${esc(cut(`${say('chartFlow')} · ${model.title}`, 80))}</text>`,
  ]
  lanes.forEach((l, i) => {
    const w = ws[i]!
    const x = xs[i]!
    out.push(`<rect x="${x.toFixed(1)}" y="28" width="${Math.max(1, w - 2).toFixed(1)}" height="26" rx="3" fill="${TONE_HEX[l.tone]}"/>`)
    out.push(`<text x="${(x + (w - 2) / 2).toFixed(1)}" y="45" font-size="11" text-anchor="middle" fill="${inkOf(l.tone)}">${esc(cut(l.label, Math.max(1, Math.floor((w - 2) / 7))))}</text>`)
    if (l.wallMs !== undefined) out.push(`<text x="${(x + (w - 2) / 2).toFixed(1)}" y="68" font-size="10" text-anchor="middle" fill="${MUTED}">${esc(dur(l.wallMs))}</text>`)
  })
  out.push('</svg>')
  const done = lanes.filter(l => l.state === 'done').length
  const now = lanes.filter(l => l.state === 'running').map(l => [l.label, l.attempt !== undefined ? say('chartTry', { n: l.attempt }) : ''].filter(Boolean).join(' '))
  const alt = [`${say('chartFlow')}: ${model.title}`, say('chartLanes', { done, total: lanes.length }), ...now].join('. ')
  return { source: out.join(''), alt }
}

/* --- Raster: cells as the terminal takes them --- */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
function base64(bytes: readonly number[]): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!
    const b = bytes[i + 1]
    const c = bytes[i + 2]
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0)
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + (b === undefined ? '=' : B64[(n >> 6) & 63]!) + (c === undefined ? '=' : B64[n & 63]!)
  }
  return out
}

// a glyph the Raster can hold: one display cell, in the BMP; anything else (wide, combining, control, outside the BMP) is a space
function cellCode(ch: string | undefined): number {
  const c = ch === undefined || ch === '' ? 0x20 : ch.codePointAt(0)!
  if (c < 0x20 || (c >= 0x7f && c < 0xa0) || c > 0xffff || (c >= 0xd800 && c <= 0xdfff)) return 0x20
  if ((c >= 0x300 && c <= 0x36f) || c === 0x200d || (c >= 0xfe00 && c <= 0xfe0f)) return 0x20
  if ((c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6)) return 0x20
  return c
}

export const DEFAULT_COLOR = 0x01000000
export type RasterCell = { ch: string; fg: number; bg: number }

// `cells` of a Raster: base64 of little-endian u32 [codePoint, fg, bg] per cell, row by row; fg and bg are 0x00RRGGBB or
// 0x01000000 (the terminal's own). A short row is padded with blanks in the default colour.
export function rasterCells(grid: readonly (readonly RasterCell[])[]): { columns: number; rows: number; cells: string } {
  const columns = grid.reduce((n, r) => Math.max(n, r.length), 0)
  const bytes: number[] = []
  const word = (v: number) => bytes.push(v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255)
  for (const row of grid) {
    for (let x = 0; x < columns; x++) {
      const c = row[x]
      word(cellCode(c?.ch))
      word(c?.fg ?? DEFAULT_COLOR)
      word(c?.bg ?? DEFAULT_COLOR)
    }
  }
  return { columns, rows: grid.length, cells: base64(bytes) }
}

// The 2-row strip: row 1 the lanes as coloured blocks (width by recorded wall time, at least one cell), row 2 each lane's label
// cut to its block. Columns clamp to 1..512; with more lanes than columns the later lanes have no cell.
export function flowRaster(model: FlowModel, columns: number): { key: 'graph-flow'; columns: number; rows: 2; cells: string } {
  const cols = Math.min(512, Math.max(1, Number.isFinite(columns) ? Math.floor(columns) : 1))
  const lanes = model.lanes
  const ws = widths(lanes, cols, 1)
  const ends: number[] = []
  ws.reduce((x, w) => (ends.push(Math.round(x + w)), x + w), 0)
  const row1: RasterCell[] = []
  const row2: RasterCell[] = []
  lanes.forEach((l, i) => {
    const from = i === 0 ? 0 : ends[i - 1]!
    const to = Math.min(cols, i === lanes.length - 1 ? cols : ends[i]!)
    const w = Math.max(0, to - from)
    const text = Array.from(cut(l.label, w > 2 ? w - 1 : w))
    for (let k = 0; k < w; k++) {
      row1.push({ ch: ' ', fg: DEFAULT_COLOR, bg: rgb(TONE_HEX[l.tone]) })
      row2.push({ ch: text[k] ?? ' ', fg: rgb(TONE_HEX[l.tone]), bg: DEFAULT_COLOR })
    }
  })
  const blank = (): RasterCell => ({ ch: ' ', fg: DEFAULT_COLOR, bg: DEFAULT_COLOR })
  const pad = (r: RasterCell[]) => (r.length >= cols ? r.slice(0, cols) : [...r, ...Array.from({ length: cols - r.length }, blank)])
  const { cells } = rasterCells([pad(row1), pad(row2)])
  return { key: 'graph-flow', columns: cols, rows: 2, cells }
}
