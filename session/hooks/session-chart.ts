/*
 * Session charts, pure: no `$`, no Ink, no JSX. Every function takes rows the panes already hold (ledger stats and steps, board
 * rows, the task log, the denial ring, the memo notes) and returns strings or plain data; the .tsx files decide which surface
 * gets which. Presentation arithmetic only: nothing is inferred. The words come through `say` (keys chart* in the pane's
 * STRINGS); labels are escaped.
 */
import type { BoardRow } from './board.ts'
import type { Denial } from './guard-logic.ts'
import { statOf } from './ledger.ts'
import { MAX_NOTES, MAX_TOTAL } from './memo-logic.ts'
import type { Note } from './memo-logic.ts'
import { fmtDur } from './timer.ts'
import type { Done } from './timer.ts'

export type Say = (key: string, vars?: Record<string, string | number>) => string
export type Tone = 'success' | 'claude' | 'error' | 'inactive' | 'warning'
export type ChartKind = 'svg' | 'raster' | 'text'

// the chart a resolved element table allows: Svg where it has one, else the terminal's Raster, else Text only
export function chartKind(ui: { Svg?: unknown; Raster?: unknown }): ChartKind {
  return ui.Svg !== undefined ? 'svg' : ui.Raster !== undefined ? 'raster' : 'text'
}

// The host completes every table with a stand-in that draws a bare Box, so a table has an element when its constructor makes
// that type. A constructor that throws carries nothing.
export function carries(name: string, make: (p: Record<string, unknown>) => { type?: string }): boolean {
  try {
    return make({ source: '<svg xmlns="http://www.w3.org/2000/svg"/>', alt: '-', key: 'probe', columns: 1, rows: 1, cells: '' }).type === name
  } catch {
    return false
  }
}

// one colour per tone, as hex: the Svg draws it, the Raster takes it as 0x00RRGGBB
export const TONE_HEX: Record<Tone, string> = {
  success: '#3fb950', claude: '#d97757', error: '#f85149', inactive: '#6e7681', warning: '#e3b341',
}
const rgb = (hex: string) => parseInt(hex.slice(1), 16)
const PAPER = '#161b22'
const TEXT = '#c9d1d9'
const MUTED = '#8b949e'

const SPARK = '▁▂▃▄▅▆▇█'
const fin = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
const clamp01 = (n: number) => (fin(n) ? Math.min(1, Math.max(0, n)) : 0)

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

// `cells` wide bar of ▰ (filled) and ▱ (rest) for n of `of`; n clamps to 0..of, a zero or bad `of` is all ▱.
export function barText(n: number, of: number, cells: number): string {
  const w = fin(cells) ? Math.max(0, Math.floor(cells)) : 0
  const fill = fin(n) && fin(of) && of > 0 ? Math.round(clamp01(n / of) * w) : 0
  return '▰'.repeat(fill) + '▱'.repeat(w - fill)
}

/* --- the models: one source for the Svg and the Raster --- */

export type Seg = { frac: number; tone: Tone }
export type Bar = { label: string; value: string; segs: Seg[] }

// Retro: per touched file '+a -d' from `git diff --numstat` (see ledger parseNumstat); a missing or malformed stat reads +0 -0.
export type Churn = { file: string; add: number; del: number }
export function churnOf(stats: Record<string, string>, files: readonly string[]): Churn[] {
  return files.map(file => {
    const m = /^\+(\d+) -(\d+)$/.exec((statOf(stats, file) ?? '').trim())
    return { file, add: m ? Number(m[1]) : 0, del: m ? Number(m[2]) : 0 }
  })
}

// In-turn gaps in ms between consecutive tool calls; a 0 is a turn break and yields no gap across it.
export function stepGaps(steps: readonly number[]): number[] {
  const out: number[] = []
  for (let i = 1; i < steps.length; i++) {
    const a = steps[i - 1] ?? 0
    const b = steps[i] ?? 0
    if (a > 0 && b > 0) out.push(Math.max(0, b - a))
  }
  return out
}

export type RetroModel = { churn: Churn[]; gaps: number[] }
export const retroModel = (stats: Record<string, string>, files: readonly string[], steps: readonly number[]): RetroModel =>
  ({ churn: churnOf(stats, files), gaps: stepGaps(steps) })

const base = (p: string) => p.slice(p.lastIndexOf('/') + 1)
export function retroBars(m: RetroModel): Bar[] {
  const top = Math.max(1, ...m.churn.map(c => c.add + c.del))
  return m.churn.map(c => ({
    label: base(c.file), value: `+${c.add} -${c.del}`,
    segs: [{ frac: c.add / top, tone: 'success' as const }, { frac: c.del / top, tone: 'error' as const }],
  }))
}

// Board sessions: context percent per row, tone by level.
export type SessionBar = { name: string; percent: number; tone: Tone }
export const levelTone = (percent: number): Tone => (percent >= 80 ? 'error' : percent >= 50 ? 'warning' : 'success')
export function sessionsModel(rows: readonly BoardRow[]): SessionBar[] {
  return rows.map(r => {
    const percent = fin(r.percent) ? Math.min(100, Math.max(0, Math.round(r.percent))) : 0
    return { name: r.task || r.repo || r.branch || r.sessionId, percent, tone: levelTone(percent) }
  })
}

// Today: finished tasks summed by name, longest first (the order todayLines uses), then the total.
export type TodayModel = { rows: { name: string; ms: number }[]; total: number }
export function todayModel(log: readonly Done[], day: string): TodayModel {
  const sums = new Map<string, number>()
  for (const d of log) if (d.day === day) sums.set(d.name, (sums.get(d.name) ?? 0) + d.ms)
  const rows = [...sums].sort((a, b) => b[1] - a[1]).map(([name, ms]) => ({ name, ms }))
  return { rows, total: rows.reduce((n, r) => n + r.ms, 0) }
}

// Guard: denials by source.
export type SourceCounts = { guard: number; native: number; declined: number; total: number }
export function sourceCounts(ring: readonly Pick<Denial, 'source'>[]): SourceCounts {
  const out = { guard: 0, native: 0, declined: 0, total: 0 }
  for (const d of ring) {
    if (d.source === 'guard' || d.source === 'native' || d.source === 'declined') {
      out[d.source] += 1
      out.total += 1
    }
  }
  return out
}

// Memo: chars used of MAX_TOTAL and notes of MAX_NOTES; cut when either is passed.
export type Gauge = { chars: number; maxChars: number; notes: number; maxNotes: number; cut: boolean }
export function gauge(g: readonly Note[], p: readonly Note[]): Gauge {
  const chars = [...g, ...p].reduce((n, x) => n + x.text.length, 0)
  const notes = g.length + p.length
  return { chars, maxChars: MAX_TOTAL, notes, maxNotes: MAX_NOTES, cut: chars > MAX_TOTAL || notes > MAX_NOTES }
}

/* --- small formatters --- */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const cut = (s: string, n: number) => {
  const cs = Array.from(s)
  return cs.length <= n ? s : n <= 1 ? '…' : `${cs.slice(0, n - 1).join('')}…`
}
const oneLine = (s: string) => s.replace(/\s*[\r\n]+\s*/g, ' ').trim()

const SVG_W = 640
const X0 = 20
const LABEL_W = 150
const BAR_X = X0 + LABEL_W
const BAR_W = SVG_W - BAR_X - 90
const ROW_H = 22
const MAX_BARS = 8

// The shared Svg: a title, optional sparkline line, then one row per bar (label, stacked segments, value). Rows beyond
// MAX_BARS are left out.
function barsSvg(title: string, bars: readonly Bar[], spark: string | undefined): string {
  const shown = bars.slice(0, MAX_BARS)
  const top = spark === undefined ? 30 : 50
  const H = top + Math.max(1, shown.length) * ROW_H + 10
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SVG_W} ${H}" width="${SVG_W}" height="${H}" font-family="sans-serif">`,
    `<rect width="${SVG_W}" height="${H}" rx="8" fill="${PAPER}"/>`,
    `<text x="${X0}" y="18" font-size="13" font-weight="bold" fill="${TEXT}">${esc(cut(oneLine(title), 80))}</text>`,
  ]
  if (spark !== undefined) out.push(`<text x="${X0}" y="40" font-size="13" fill="${TONE_HEX.claude}">${esc(cut(spark, 80))}</text>`)
  shown.forEach((b, i) => {
    const y = top + i * ROW_H
    out.push(`<text x="${X0}" y="${y + 13}" font-size="11" fill="${TEXT}">${esc(cut(b.label, 22))}</text>`)
    let x = BAR_X
    for (const s of b.segs) {
      const w = clamp01(s.frac) * BAR_W
      if (w <= 0) continue
      out.push(`<rect x="${x.toFixed(1)}" y="${y + 3}" width="${w.toFixed(1)}" height="12" fill="${TONE_HEX[s.tone]}"/>`)
      x += w
    }
    out.push(`<text x="${SVG_W - X0}" y="${y + 13}" font-size="11" text-anchor="end" fill="${MUTED}">${esc(cut(b.value, 14))}</text>`)
  })
  out.push('</svg>')
  return out.join('')
}

const svgOf = (title: string, bars: readonly Bar[], spark?: string, extra: readonly string[] = []) =>
  ({ source: barsSvg(title, bars, spark), alt: oneLine([title, ...extra].join('. ')) })

// Retro: a bar per touched file (green added, red deleted, scaled to the largest) under the in-turn gap sparkline.
export function retroSvg(m: RetroModel, opts: { say: Say }): { source: string; alt: string } {
  const title = opts.say('chartRetro', { files: m.churn.length, add: m.churn.reduce((n, c) => n + c.add, 0), del: m.churn.reduce((n, c) => n + c.del, 0) })
  return svgOf(title, retroBars(m), m.gaps.length > 0 ? sparkGlyphs(m.gaps, 60) : undefined)
}

export function sessionsSvg(m: readonly SessionBar[], opts: { say: Say }): { source: string; alt: string } {
  const bars = m.map(s => ({ label: s.name, value: `${s.percent}%`, segs: [{ frac: s.percent / 100, tone: s.tone }] }))
  return svgOf(opts.say('chartSessions', { n: m.length }), bars)
}

export function todaySvg(m: TodayModel, opts: { say: Say }): { source: string; alt: string } {
  return svgOf(opts.say('chartToday', { n: m.rows.length, total: fmtDur(m.total) }), todayBars(m))
}
const todayBars = (m: TodayModel): Bar[] => {
  const top = Math.max(1, ...m.rows.map(r => r.ms))
  return m.rows.map(r => ({ label: r.name, value: fmtDur(r.ms), segs: [{ frac: r.ms / top, tone: 'claude' as const }] }))
}

const guardBars = (c: SourceCounts, say: Say): Bar[] => {
  const top = Math.max(1, c.guard, c.native, c.declined)
  return ([['guard', c.guard, 'error'], ['native', c.native, 'warning'], ['declined', c.declined, 'inactive']] as const)
    .map(([k, n, tone]) => ({ label: say(`chartSource_${k}`), value: String(n), segs: [{ frac: n / top, tone }] }))
}
export function guardSvg(c: SourceCounts, opts: { say: Say }): { source: string; alt: string } {
  return svgOf(opts.say('chartGuard', { n: c.total }), guardBars(c, opts.say))
}

const gaugeBars = (g: Gauge, say: Say): Bar[] => {
  const tone: Tone = g.cut ? 'warning' : 'success'
  return [
    { label: say('chartChars'), value: `${g.chars}/${g.maxChars}`, segs: [{ frac: g.chars / g.maxChars, tone }] },
    { label: say('chartNotes'), value: `${g.notes}/${g.maxNotes}`, segs: [{ frac: g.notes / g.maxNotes, tone }] },
  ]
}
export function gaugeSvg(g: Gauge, opts: { say: Say }): { source: string; alt: string } {
  return svgOf(opts.say('chartMemo', { chars: g.chars, max: g.maxChars, notes: g.notes }), gaugeBars(g, opts.say), undefined, g.cut ? [opts.say('chartCut')] : [])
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

export type Raster = { key: string; columns: number; rows: number; cells: string }

// One row per bar: the label cut to a third of the width, then the segments as coloured blocks (at least one cell for a
// non-zero segment), blanks after. Columns clamp to 1..512; at most MAX_BARS rows, at least one.
function barsRaster(key: string, bars: readonly Bar[], columns: number): Raster {
  const cols = Math.min(512, Math.max(1, Number.isFinite(columns) ? Math.floor(columns) : 1))
  const labelW = Math.min(14, Math.floor(cols / 3))
  const barW = Math.max(0, cols - labelW - 1)
  const blank = (): RasterCell => ({ ch: ' ', fg: DEFAULT_COLOR, bg: DEFAULT_COLOR })
  const grid = bars.slice(0, MAX_BARS).map(b => {
    const row: RasterCell[] = Array.from(cut(b.label, labelW)).map(ch => ({ ch, fg: rgb(TEXT), bg: DEFAULT_COLOR }))
    while (row.length < labelW + 1) row.push(blank())
    for (const s of b.segs) {
      const n = s.frac > 0 ? Math.max(1, Math.round(clamp01(s.frac) * barW)) : 0
      for (let k = 0; k < n && row.length < cols; k++) row.push({ ch: ' ', fg: DEFAULT_COLOR, bg: rgb(TONE_HEX[s.tone]) })
    }
    while (row.length < cols) row.push(blank())
    return row.slice(0, cols)
  })
  if (grid.length === 0) grid.push(Array.from({ length: cols }, blank))
  const { cells } = rasterCells(grid)
  return { key, columns: cols, rows: grid.length, cells }
}

export const retroRaster = (m: RetroModel, columns: number): Raster => barsRaster('session-retro', retroBars(m), columns)
export const sessionsRaster = (m: readonly SessionBar[], columns: number): Raster =>
  barsRaster('session-sessions', m.map(s => ({ label: s.name, value: `${s.percent}%`, segs: [{ frac: s.percent / 100, tone: s.tone }] })), columns)
export const todayRaster = (m: TodayModel, columns: number): Raster => barsRaster('session-today', todayBars(m), columns)
export const guardRaster = (c: SourceCounts, columns: number, say: Say = k => k): Raster => barsRaster('guard-sources', guardBars(c, say), columns)
export const gaugeRaster = (g: Gauge, columns: number, say: Say = k => k): Raster => barsRaster('memo-gauge', gaugeBars(g, say), columns)
