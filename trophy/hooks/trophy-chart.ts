/*
 * Trophy charts, pure: no `$`, no Ink, no JSX, no clock. Every function takes the catalog, the uses and the unlocked map (or a
 * model made from them) and returns strings or plain data; mod.tsx decides which surface gets which. Presentation arithmetic only:
 * what the plugin records and sends is not touched, and a hidden locked achievement is never named. The words come through `say`
 * (keys chart* in mod.tsx STRINGS); labels are escaped.
 */
import { paneList, progress } from './logic.ts'
import type { Achievement, Use } from './logic.ts'

export type Say = (key: string, vars?: Record<string, string | number>) => string
export type Tone = 'success' | 'claude' | 'error' | 'inactive' | 'warning' | 'gold'
export type ChartKind = 'svg' | 'raster' | 'text'
// the chart a resolved element table allows: Svg where it has one, else the terminal's Raster, else Text only
export const chartKind = (ui: { Svg?: unknown; Raster?: unknown }): ChartKind => (ui.Svg !== undefined ? 'svg' : ui.Raster !== undefined ? 'raster' : 'text')

// Display cells of a line as the host counts them (tmux, measured): emoji and CJK take two, combining marks none,
// and ▰ ▱ ✔ ○ ▁..█ · take one. The one width rule of the mod and of its test double.
export const cells = (s: string): number =>
  Array.from(s).reduce((n, c) => {
    const p = c.codePointAt(0)!
    if (p === 0x200d || (p >= 0x300 && p <= 0x36f) || (p >= 0xfe00 && p <= 0xfe0f)) return n
    const wide = (p >= 0x1100 && p <= 0x115f) || (p >= 0x2e80 && p <= 0xa4cf) || (p >= 0xac00 && p <= 0xd7a3) || (p >= 0xf900 && p <= 0xfaff) ||
      (p >= 0xfe30 && p <= 0xfe6f) || (p >= 0xff00 && p <= 0xff60) || (p >= 0xffe0 && p <= 0xffe6) || (p >= 0x1f300 && p <= 0x1faff)
    return n + (wide ? 2 : 1)
  }, 0)

// one colour per tone, as hex: the Svg draws it, the Raster takes it as 0x00RRGGBB
export const TONE_HEX: Record<Tone, string> = {
  success: '#3fb950', claude: '#d97757', error: '#f85149', inactive: '#6e7681', warning: '#e3b341', gold: '#d4a017',
}
const rgb = (hex: string) => parseInt(hex.slice(1), 16)
const INK = '#0d1117'
const PAPER = '#161b22'
const TEXT = '#c9d1d9'
const MUTED = '#8b949e'

const SPARK = '▁▂▃▄▅▆▇█'
const fin = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
const DAY_MS = 86_400_000
const DAYS = 14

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

// Cells of a meter `w` wide: `on` filled, `off` empty; n beyond max fills it, a non-positive max or NaN fills none.
export function meter(n: number, max: number, w: number): { on: number; off: number } {
  const width = fin(w) ? Math.max(0, Math.floor(w)) : 0
  const on = fin(n) && fin(max) && max > 0 ? Math.min(width, Math.max(0, Math.round((n / max) * width))) : 0
  return { on, off: width - on }
}

/* --- the model: one source for the Svg and the Raster --- */

export type RuleKind = Achievement['rule']['kind']
export const KINDS: readonly RuleKind[] = ['first_use', 'collect', 'combo', 'streak', 'repeat']
export type TileState = 'unlocked' | 'progress' | 'locked'
export type KindRow = { kind: RuleKind; label: string; done: number; total: number }
export type Tile = { id: string; state: TileState; kind: RuleKind }
export type TrophyModel = {
  done: number
  total: number
  kinds: KindRow[]
  tiles: Tile[]
  // unlocks per day, DAYS long, oldest first, the last one is today
  days: number[]
  // the nearest locked, non-hidden achievement; null when none is left
  next: { id: string; have: number; need: number } | null
}

// the last DAYS day strings up to and including today, oldest first
const lastDays = (todayIso: string): string[] => {
  const t = Date.parse(todayIso)
  return Array.from({ length: DAYS }, (_, i) => new Date(t - (DAYS - 1 - i) * DAY_MS).toISOString().slice(0, 10))
}

// Counts over the whole catalog. A locked hidden achievement is a plain locked tile (no progress, no name); `next` is never hidden.
export function trophyModel(
  catalog: readonly Achievement[],
  uses: readonly Use[],
  unlocked: Readonly<Record<string, string>>,
  todayIso: string,
): TrophyModel {
  const isDone = (a: Achievement) => unlocked[a.id] !== undefined
  const tiles = catalog.map<Tile>(a => {
    const [have] = progress(uses, a)
    return { id: a.id, kind: a.rule.kind, state: isDone(a) ? 'unlocked' : !a.hidden && have > 0 ? 'progress' : 'locked' }
  })
  const kinds = KINDS.map<KindRow>(kind => {
    const of = catalog.filter(a => a.rule.kind === kind)
    return { kind, label: `chartKind_${kind}`, done: of.filter(isDone).length, total: of.length }
  })
  const near = paneList(catalog, uses, unlocked, 1).near[0]
  const [have, need] = near === undefined ? [0, 0] : progress(uses, near)
  const dayList = lastDays(todayIso)
  const days = dayList.map(d => catalog.filter(a => unlocked[a.id] === d).length)
  return {
    done: tiles.filter(t => t.state === 'unlocked').length,
    total: catalog.length,
    kinds,
    tiles,
    days,
    next: near === undefined ? null : { id: near.id, have, need },
  }
}

// Entries per day over the last DAYS days up to and including today, oldest first.
export function failureDays(entries: readonly { day: string }[], todayIso: string): number[] {
  const count = new Map<string, number>()
  for (const e of entries) count.set(e.day, (count.get(e.day) ?? 0) + 1)
  return lastDays(todayIso).map(d => count.get(d) ?? 0)
}

/* --- small formatters --- */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const cut = (s: string, n: number) => {
  const cs = Array.from(s)
  return cs.length <= n ? s : n <= 1 ? '…' : `${cs.slice(0, n - 1).join('')}…`
}
const tileTone = (s: TileState): Tone => (s === 'unlocked' ? 'gold' : s === 'progress' ? 'warning' : 'inactive')

const SVG_W = 640
const SVG_H = 112

// The shelf as an Svg: a title with done/total, one square per achievement in catalog order (gold unlocked, amber under way,
// grey locked), a meter per kind, and the unlock days as bars. The alt is one line: done of total, then the kinds.
export function trophySvg(model: TrophyModel, opts: { say: Say }): { source: string; alt: string } {
  const { say } = opts
  const X0 = 20
  const title = say('chartShelf', { done: model.done, total: model.total })
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SVG_W} ${SVG_H}" width="${SVG_W}" height="${SVG_H}" font-family="sans-serif">`,
    `<rect width="${SVG_W}" height="${SVG_H}" rx="8" fill="${PAPER}"/>`,
    `<text x="${X0}" y="20" font-size="13" font-weight="bold" fill="${TEXT}">${esc(cut(title, 80))}</text>`,
  ]
  const perRow = 40
  const size = 12
  const step = 14
  model.tiles.forEach((t, i) => {
    const x = X0 + (i % perRow) * step
    const y = 30 + Math.floor(i / perRow) * step
    out.push(`<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="2" fill="${TONE_HEX[tileTone(t.state)]}"/>`)
  })
  const rows = Math.max(1, Math.ceil(model.tiles.length / perRow))
  const y0 = 30 + rows * step + 12
  const kw = 90
  model.kinds.forEach((k, i) => {
    const x = X0 + i * (kw + 20)
    const m = meter(k.done, k.total, 10)
    out.push(`<text x="${x}" y="${y0}" font-size="10" fill="${MUTED}">${esc(cut(`${say(k.label)} ${k.done}/${k.total}`, 18))}</text>`)
    out.push(`<rect x="${x}" y="${y0 + 4}" width="${kw}" height="5" rx="2" fill="${TONE_HEX.inactive}"/>`)
    if (m.on > 0) out.push(`<rect x="${x}" y="${y0 + 4}" width="${(kw * m.on) / 10}" height="5" rx="2" fill="${TONE_HEX.gold}"/>`)
  })
  const top = Math.max(1, ...model.days)
  model.days.forEach((n, i) => {
    const h = Math.max(1, Math.round((n / top) * 16))
    out.push(`<rect x="${X0 + 540 + i * 6}" y="${y0 + 9 - h}" width="4" height="${h}" fill="${n > 0 ? TONE_HEX.gold : TONE_HEX.inactive}"/>`)
  })
  out.push('</svg>')
  const alt = [title, ...model.kinds.map(k => `${say(k.label)} ${k.done}/${k.total}`)].join('. ')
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

// The 2-row strip: row 1 the shelf, one cell per bucket of achievements (gold when any in it is unlocked, amber when any is under
// way, grey otherwise); row 2 the unlock days as glyphs in gold. Columns clamp to 1..512.
export function trophyRaster(model: TrophyModel, columns: number): { key: 'trophy-shelf'; columns: number; rows: 2; cells: string } {
  const cols = Math.min(512, Math.max(1, fin(columns) ? Math.floor(columns) : 1))
  const n = model.tiles.length
  const row1: RasterCell[] = Array.from({ length: cols }, (_, i) => {
    const a = Math.floor((i * n) / cols)
    const b = Math.max(a + 1, Math.floor(((i + 1) * n) / cols))
    const states = model.tiles.slice(a, b).map(t => t.state)
    const state: TileState = states.includes('unlocked') ? 'unlocked' : states.includes('progress') ? 'progress' : 'locked'
    return { ch: ' ', fg: DEFAULT_COLOR, bg: rgb(TONE_HEX[tileTone(state)]) }
  })
  const row2: RasterCell[] = Array.from(sparkGlyphs(model.days, cols), ch => ({ ch, fg: rgb(TONE_HEX.gold), bg: DEFAULT_COLOR }))
  const pad = (r: RasterCell[]) => [...r, ...Array.from({ length: cols - r.length }, (): RasterCell => ({ ch: ' ', fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }))]
  const { cells } = rasterCells([pad(row1), pad(row2)])
  return { key: 'trophy-shelf', columns: cols, rows: 2, cells }
}
