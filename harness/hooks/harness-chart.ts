/*
 * Harness charts, pure: no `$`, no Ink, no JSX. Every function takes a HarnessRow (or a model made from it) and returns strings
 * or plain data; mod.tsx decides which surface gets which. Presentation arithmetic over fields the row already carries
 * (rail items, critique rounds with their problems): nothing is inferred. A row has no per-stage time, so lanes are equal
 * width. The words come through `say` (keys chart* in mod.tsx STRINGS); labels are escaped.
 */
import type { HarnessRow, Severity } from '../types'
import { railItems, severityOf } from './status'
import type { RailMark } from './status'

export type Say = (key: string, vars?: Record<string, string | number>) => string
export type Tone = 'success' | 'claude' | 'error' | 'inactive' | 'warning'
export type ChartKind = 'svg' | 'raster' | 'text'
// the chart a resolved element table allows: Svg where it has one, else the terminal's Raster, else Text only
export function chartKind(ui: { Svg?: unknown; Raster?: unknown }): ChartKind {
  return ui.Svg !== undefined ? 'svg' : ui.Raster !== undefined ? 'raster' : 'text'
}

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

export type Lane = { key: string; label: string; short: string; mark: RailMark; tone: Tone }
export type RoundBar = { round: number; sound: boolean | null; counts: Severity }
export type HarnessModel = { title: string; lanes: Lane[]; rounds: RoundBar[] }

const toneOf = (mark: RailMark): Tone => (mark === 'done' ? 'success' : mark === 'current' ? 'claude' : mark === 'failed' ? 'error' : 'inactive')

// Lanes in rail order, one per railItems(r) entry; rounds oldest first with their severity counts.
export function harnessModel(r: HarnessRow): HarnessModel {
  const lanes = railItems(r).map((it, i) => ({ key: `${i}:${it.short}`, label: it.label, short: it.short, mark: it.mark, tone: toneOf(it.mark) }))
  const rounds = r.rounds.map(rd => ({ round: rd.round, sound: rd.sound, counts: severityOf(rd.problems) }))
  return { title: r.slug, lanes, rounds }
}

/* --- small formatters --- */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const cut = (s: string, n: number) => {
  const cs = Array.from(s)
  return cs.length <= n ? s : n <= 1 ? '…' : `${cs.slice(0, n - 1).join('')}…`
}

const SVG_W = 640
const X0 = 20
const LANES_H = 78
const ROUNDS_H = 92

// The rail as an Svg: one equal-width block per lane filled by its tone with the label inside; when rounds exist, a second band
// of stacked severity bars per round (blocker+major, minor, nit) with ✔/✘ under each. The alt is one line.
export function harnessSvg(model: HarnessModel, opts: { say: Say }): { source: string; alt: string } {
  const { say } = opts
  const { lanes, rounds } = model
  const H = rounds.length > 0 ? LANES_H + ROUNDS_H : LANES_H
  const w = lanes.length === 0 ? 0 : (SVG_W - 2 * X0) / lanes.length
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SVG_W} ${H}" width="${SVG_W}" height="${H}" font-family="sans-serif">`,
    `<rect width="${SVG_W}" height="${H}" rx="8" fill="${PAPER}"/>`,
    `<text x="${X0}" y="18" font-size="13" font-weight="bold" fill="${TEXT}">${esc(cut(`${say('chartLanes', { done: lanes.filter(l => l.mark === 'done').length, total: lanes.length })} · ${model.title}`, 80))}</text>`,
  ]
  lanes.forEach((l, i) => {
    const x = X0 + i * w
    out.push(`<rect x="${x.toFixed(1)}" y="28" width="${Math.max(1, w - 2).toFixed(1)}" height="26" rx="3" fill="${TONE_HEX[l.tone]}"/>`)
    out.push(`<text x="${(x + (w - 2) / 2).toFixed(1)}" y="45" font-size="11" text-anchor="middle" fill="${inkOf(l.tone)}">${esc(cut(l.short, Math.max(1, Math.floor((w - 2) / 7))))}</text>`)
  })
  if (rounds.length > 0) {
    const top = Math.max(1, ...rounds.map(b => b.counts.blocker + b.counts.major + b.counts.minor + b.counts.nit))
    const bw = Math.min(40, (SVG_W - 2 * X0) / rounds.length - 8)
    const base = LANES_H + 50
    out.push(`<text x="${X0}" y="${LANES_H - 8}" font-size="11" fill="${MUTED}">${esc(say('chartRounds', { n: rounds.length }))}</text>`)
    rounds.forEach((b, i) => {
      const x = X0 + i * (bw + 8)
      let y = base
      const seg = (n: number, tone: Tone) => {
        if (n <= 0) return
        const h = (n / top) * 44
        y -= h
        out.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" fill="${TONE_HEX[tone]}"/>`)
      }
      seg(b.counts.blocker + b.counts.major, 'error')
      seg(b.counts.minor, 'claude')
      seg(b.counts.nit, 'inactive')
      const mark = b.sound === true ? '✔' : b.sound === false ? '✘' : '·'
      const fill = b.sound === true ? TONE_HEX.success : b.sound === false ? TONE_HEX.error : MUTED
      out.push(`<text x="${(x + bw / 2).toFixed(1)}" y="${base + 16}" font-size="12" text-anchor="middle" fill="${fill}">${mark}</text>`)
    })
  }
  out.push('</svg>')
  const done = lanes.filter(l => l.mark === 'done').length
  const now = lanes.find(l => l.mark === 'current')
  const alt = [model.title, say('chartLanes', { done, total: lanes.length }), ...(now !== undefined ? [now.label] : []), ...(rounds.length > 0 ? [say('chartRounds', { n: rounds.length })] : [])].join('. ')
  return { source: out.join(''), alt: alt.replace(/\s*[\r\n]+\s*/g, ' ') }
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

// The 2-row strip: row 1 the lanes as coloured blocks (equal widths, at least one cell), row 2 each lane's short label cut to
// its block. Columns clamp to 1..512; with more lanes than columns the later lanes have no cell.
export function harnessRaster(model: HarnessModel, columns: number): { key: 'harness-rail'; columns: number; rows: 2; cells: string } {
  const cols = Math.min(512, Math.max(1, Number.isFinite(columns) ? Math.floor(columns) : 1))
  const lanes = model.lanes
  const row1: RasterCell[] = []
  const row2: RasterCell[] = []
  lanes.forEach((l, i) => {
    const from = Math.round((i * cols) / lanes.length)
    const to = Math.round(((i + 1) * cols) / lanes.length)
    const w = Math.max(0, to - from)
    const text = Array.from(cut(l.short, w > 2 ? w - 1 : w))
    for (let k = 0; k < w; k++) {
      row1.push({ ch: ' ', fg: DEFAULT_COLOR, bg: rgb(TONE_HEX[l.tone]) })
      row2.push({ ch: text[k] ?? ' ', fg: rgb(TONE_HEX[l.tone]), bg: DEFAULT_COLOR })
    }
  })
  const blank = (): RasterCell => ({ ch: ' ', fg: DEFAULT_COLOR, bg: DEFAULT_COLOR })
  const pad = (r: RasterCell[]) => (r.length >= cols ? r.slice(0, cols) : [...r, ...Array.from({ length: cols - r.length }, blank)])
  const { cells } = rasterCells([pad(row1), pad(row2)])
  return { key: 'harness-rail', columns: cols, rows: 2, cells }
}
