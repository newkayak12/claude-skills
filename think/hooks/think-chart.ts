/*
 * Think charts, pure: no mod context, no Ink, no JSX. Every function takes a Debate (or a model made from it) and returns strings
 * or plain data; mod.tsx decides which surface gets which. Presentation arithmetic over fields the Debate already carries
 * (option pros/cons/cut, log lines): a field the log lacks is left out, nothing is inferred. The words come through `say`
 * (keys chart* in mod.tsx STRINGS); labels are escaped.
 */
import type { Debate } from '../types'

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
const PAPER = '#161b22'
const TEXT = '#c9d1d9'
const MUTED = '#8b949e'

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

export type Bar = { id: string; title: string; pros: number; cons: number; cut: boolean; tone: Tone }
export type OptionsModel = { title: string; bars: Bar[]; leader: string | null }

// One bar per option in log order. Tone: inactive when cut, success when pros >= cons, else warning. The leader is the uncut
// option with the highest pros - cons, null when the top is tied or no option is uncut. The title is the first log line's text
// (the topic as the log has it), empty when there is no line.
export function optionsModel(d: Debate): OptionsModel {
  const bars: Bar[] = d.options.map(o => ({
    id: o.id, title: o.title, pros: o.pros, cons: o.cons, cut: o.cut !== null,
    tone: o.cut !== null ? 'inactive' : o.pros >= o.cons ? 'success' : 'warning',
  }))
  const live = bars.filter(b => !b.cut)
  const top = live.reduce((m, b) => Math.max(m, b.pros - b.cons), -Infinity)
  const best = live.filter(b => b.pros - b.cons === top)
  return { title: d.lines[0]?.text ?? '', bars, leader: best.length === 1 ? best[0]!.id : null }
}

/* --- small formatters --- */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const cut = (s: string, n: number) => {
  const cs = Array.from(s)
  return cs.length <= n ? s : n <= 1 ? '…' : `${cs.slice(0, n - 1).join('')}…`
}
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
const maxOf = (bars: readonly Bar[]) => bars.reduce((m, b) => Math.max(m, b.pros, b.cons), 0)

const SVG_W = 640

// The options as an Svg: per option one row, against (error) growing left of a centre axis, for (success) right; id and title on
// the left, `+p / -c` on the right; a cut option in the inactive colour with a strike line. The alt is one line: the option count,
// the leader, the cut count.
export function optionsSvg(model: OptionsModel, opts: { say: Say }): { source: string; alt: string } {
  const { say } = opts
  const bars = model.bars
  const H = 28 + 22 * bars.length
  const AX = 400
  const HALF = 120
  const top = maxOf(bars)
  const len = (n: number) => (top === 0 ? 0 : Math.round((Math.max(0, n) / top) * HALF))
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SVG_W} ${H}" width="${SVG_W}" height="${H}" font-family="sans-serif">`,
    `<rect width="${SVG_W}" height="${H}" rx="8" fill="${PAPER}"/>`,
    `<text x="20" y="18" font-size="13" font-weight="bold" fill="${TEXT}">${esc(cut(oneLine(`${say('chartOptions', { n: bars.length })} · ${model.title}`), 80))}</text>`,
    `<line x1="${AX}" y1="24" x2="${AX}" y2="${H - 4}" stroke="${MUTED}" stroke-width="1"/>`,
  ]
  bars.forEach((b, i) => {
    const y = 28 + 22 * i
    const label = esc(cut(oneLine(`${b.id} ${b.title}`), 34))
    const lc = b.cut ? TONE_HEX.inactive : TEXT
    out.push(`<text x="20" y="${y + 15}" font-size="12" fill="${lc}">${label}</text>`)
    if (b.cut) out.push(`<line x1="20" y1="${y + 11}" x2="260" y2="${y + 11}" stroke="${TONE_HEX.inactive}" stroke-width="1"/>`)
    const against = b.cut ? TONE_HEX.inactive : TONE_HEX.error
    const forc = b.cut ? TONE_HEX.inactive : TONE_HEX.success
    const cw = len(b.cons)
    const pw = len(b.pros)
    if (cw > 0) out.push(`<rect x="${AX - cw}" y="${y + 4}" width="${cw}" height="14" rx="2" fill="${against}"/>`)
    if (pw > 0) out.push(`<rect x="${AX}" y="${y + 4}" width="${pw}" height="14" rx="2" fill="${forc}"/>`)
    out.push(`<text x="${AX + HALF + 16}" y="${y + 15}" font-size="11" fill="${MUTED}">${esc(`+${b.pros} / −${b.cons}`)}</text>`)
  })
  out.push('</svg>')
  const cuts = bars.filter(b => b.cut).length
  const lead = bars.find(b => b.id === model.leader)
  const alt = oneLine([
    say('chartOptions', { n: bars.length }),
    ...(lead !== undefined ? [say('chartLeader', { id: lead.id, title: lead.title })] : []),
    ...(cuts > 0 ? [say('chartCut', { n: cuts })] : []),
  ].join('. '))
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

const MAX_ROWS = 8

// One row per option (at most 8): `id title` label, then a split bar around a `│` centre, against cells (error background) left,
// for cells (success background) right; a cut option draws both in the inactive colour. Columns clamp to 1..512.
export function optionsRaster(model: OptionsModel, columns: number): { key: 'think-options'; columns: number; rows: number; cells: string } {
  const cols = Math.min(512, Math.max(1, Number.isFinite(columns) ? Math.floor(columns) : 1))
  const bars = model.bars.slice(0, MAX_ROWS)
  const labW = Math.min(20, Math.floor(cols / 3))
  const half = Math.max(0, Math.floor((cols - labW - 1) / 2))
  const top = maxOf(bars)
  const len = (n: number) => (top === 0 || half === 0 ? 0 : Math.min(half, Math.round((Math.max(0, n) / top) * half)))
  const blank = (): RasterCell => ({ ch: ' ', fg: DEFAULT_COLOR, bg: DEFAULT_COLOR })
  const grid = bars.map(b => {
    const row: RasterCell[] = []
    const label = Array.from(cut(oneLine(`${b.id} ${b.title}`), labW))
    for (let k = 0; k < labW; k++) row.push({ ch: label[k] ?? ' ', fg: rgb(b.cut ? TONE_HEX.inactive : TEXT), bg: DEFAULT_COLOR })
    row.push(blank())
    const centre = labW + 1 + half
    const against = rgb(b.cut ? TONE_HEX.inactive : TONE_HEX.error)
    const forc = rgb(b.cut ? TONE_HEX.inactive : TONE_HEX.success)
    const cw = len(b.cons)
    const pw = len(b.pros)
    while (row.length < centre - cw) row.push(blank())
    for (let k = 0; k < cw; k++) row.push({ ch: ' ', fg: DEFAULT_COLOR, bg: against })
    row.push({ ch: '│', fg: rgb(MUTED), bg: DEFAULT_COLOR })
    for (let k = 0; k < pw; k++) row.push({ ch: ' ', fg: DEFAULT_COLOR, bg: forc })
    return row.length >= cols ? row.slice(0, cols) : [...row, ...Array.from({ length: cols - row.length }, blank)]
  })
  const { cells } = rasterCells(grid)
  return { key: 'think-options', columns: cols, rows: grid.length, cells }
}
