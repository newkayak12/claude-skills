/*
 * Teams charts, pure: no `$`, no Ink, no JSX. Every function takes the summary payload (or a model made from it) and
 * returns strings or plain data; mod.tsx decides which surface gets which. Presentation arithmetic over fields the view
 * already returns (metrics.stages[].cost_usd / wall_ms, Phase and item states): a field the payload lacks leaves its
 * number out, nothing is inferred and no default is invented. Cost over time is at Phase granularity only.
 * The words come through `say` (keys chart*, wordDone, stateRunning, ... in mod.tsx STRINGS); labels are escaped.
 */
import type { Mark, SummaryTaskEntry } from '../types'
import type { Say, Tone } from './teams-draw'

export type ChartKind = 'svg' | 'raster' | 'text'
// the chart a resolved element table allows: Svg where it has one, else the terminal's Raster, else Text only
export const chartKind = (ui: { Svg?: unknown; Raster?: unknown }): ChartKind => (ui.Svg !== undefined ? 'svg' : ui.Raster !== undefined ? 'raster' : 'text')

// one colour per tone, as hex: the Svg draws it, the Raster takes it as 0x00RRGGBB
export const TONE_HEX: Record<Tone, string> = {
  success: '#3fb950', claude: '#d97757', error: '#f85149', dim: '#4a5161', warning: '#e3b341', suggestion: '#b392f0', inactive: '#6e7681',
}
const rgb = (hex: string) => parseInt(hex.slice(1), 16)
const INK = '#0d1117'
const PAPER = '#161b22'
const TEXT = '#c9d1d9'
const MUTED = '#8b949e'
const ACCENT = '#58a6ff'
const inkOf = (tone: Tone) => (tone === 'dim' || tone === 'inactive' ? TEXT : INK)

const SPARK = '▁▂▃▄▅▆▇█'
const fin = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

// One glyph per value, ▁ lowest to █ highest, scaled to the largest; NaN and negatives count as 0, all zeros is all ▁.
// With `w` the values are resampled to w glyphs (the largest of each bucket).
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

/* --- the model: one source for the Svg, the Raster and the Text --- */

export type TimelineSeg = { key: string; label: string; state: Mark; tone: Tone; wallMs?: number; usd?: number }
export type TimelineModel = { title: string; segs: TimelineSeg[]; totalUsd?: number; totalMs?: number }
export type ToneOf = (s: { mark?: Mark; you?: number; held?: boolean }) => Tone

const PHASE_ORDER = ['plan', 'build', 'integrate', 'qa', 'gate', 'report'] as const
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

// The Phases of an L EPIC, or the five steps of a size-S entry (`steps`), in order. wallMs and usd are the ledger's numbers for
// that Phase (usd with its retries) and are absent when the ledger has none; a recorded 0 stays 0. A step has a ledger number only
// when it is the only step of its Phase (Implement and Test share Phase 2, so neither is given the Phase's).
export function timelineModel(t: SummaryTaskEntry, say: Say, toneOf: ToneOf): TimelineModel {
  const ledger = t.metrics?.stages ?? []
  const held = !!t.hold
  const book = (stage: string | undefined): { usd?: number; wallMs?: number } => {
    const l = stage === undefined ? undefined : ledger.find(x => x.stage === stage)
    if (l === undefined) return {}
    return { ...(fin(l.cost_usd) ? { usd: l.cost_usd + (fin(l.retry_cost_usd) ? l.retry_cost_usd : 0) } : {}), ...(fin(l.wall_ms) ? { wallMs: l.wall_ms } : {}) }
  }
  const segs: TimelineSeg[] = t.steps !== undefined
    ? t.steps.map(st => ({
      key: st.key, label: say(`sgStage${cap(st.key)}`), state: st.state, tone: toneOf({ mark: st.state, you: st.you, held: held && st.state === 'running' }),
      ...book(t.steps!.filter(x => x.phase === st.phase).length === 1 ? PHASE_ORDER[st.phase - 1] : undefined),
    }))
    : PHASE_ORDER.map(key => {
      const state: Mark = t.stages.find(g => g.key === key)?.state ?? 'pending'
      return {
        key, label: say(`f2PhaseName${cap(key)}`), state, tone: toneOf({ mark: state, you: t.phases?.find(p => p.key === key)?.you, held: held && state === 'running' }),
        ...book(key),
      }
    })
  const usds = segs.flatMap(s => (s.usd === undefined ? [] : [s.usd]))
  const mss = segs.flatMap(s => (s.wallMs === undefined ? [] : [s.wallMs]))
  return {
    title: t.title, segs,
    ...(usds.length > 0 ? { totalUsd: usds.reduce((n, v) => n + v, 0) } : {}),
    ...(mss.length > 0 ? { totalMs: mss.reduce((n, v) => n + v, 0) } : {}),
  }
}

// Cumulative cost, one point per segment that has a cost; atMs is the recorded wall time up to the end of that segment.
export function costSteps(model: TimelineModel): { atMs: number; usd: number }[] {
  let ms = 0
  let usd = 0
  const out: { atMs: number; usd: number }[] = []
  for (const s of model.segs) {
    ms += s.wallMs ?? 0
    if (s.usd === undefined) continue
    usd += s.usd
    out.push({ atMs: ms, usd })
  }
  return out
}

/* --- small formatters, the same text as teams-draw costText and since (chart.test.ts holds them equal) --- */

const money = (usd: number) => `$${usd.toFixed(2)}`
const dur = (ms: number): string => {
  const m = Math.floor(ms / 60000)
  return ms < 60000 ? `${Math.floor(ms / 1000)}s` : m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`
}
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const cut = (s: string, n: number) => {
  const cs = Array.from(s)
  return cs.length <= n ? s : n <= 1 ? '…' : `${cs.slice(0, n - 1).join('')}…`
}
const stateWord = (s: TimelineSeg, say: Say) =>
  say(s.tone === 'suggestion' ? 'wordHeld' : s.tone === 'warning' ? 'wordYou' : s.state === 'done' ? 'wordDone' : s.state === 'running' ? 'stateRunning' : s.state === 'failed' ? 'wordFailed' : 'wordIdle')

// segment widths from recorded wall time; a Phase with none (or pending) gets a small fixed share, and every segment has a floor
// (the floor of a segment is its label's own width, so a Phase name is never cut; floors that together exceed the total shrink alike)
function widths(segs: readonly TimelineSeg[], total: number, floorOf: (s: TimelineSeg) => number): number[] {
  const known = segs.map(s => (s.wallMs !== undefined && s.wallMs > 0 ? s.wallMs : 0))
  const sum = known.reduce((n, v) => n + v, 0)
  const wgt = known.map(v => (v > 0 ? v : sum > 0 ? sum * 0.06 : 1))
  const all = wgt.reduce((n, v) => n + v, 0)
  const fl = segs.map(floorOf)
  const fsum = fl.reduce((n, v) => n + v, 0)
  const k = fsum > total && fsum > 0 ? total / fsum : 1
  const free = Math.max(0, total - fsum)
  return wgt.map((v, i) => fl[i]! * k + (all === 0 ? 0 : (free * v) / all))
}

const chars = (s: string) => Array.from(s).length
// a Raster block holds its label and one blank cell after it; an Svg bar holds it at 7 px a char and 6 px of margin
const rasterFloor = (s: TimelineSeg) => chars(s.label) + 1
const svgFloor = (s: TimelineSeg) => chars(s.label) * 7 + 6

// the fewest Raster columns that show every Phase name whole; below it the strip is not drawn.
// A label with a glyph the Raster turns into a space (Hangul, other wide cells) can never show whole: Infinity, so the strip is left out.
export function timelineRasterMin(model: TimelineModel): number {
  if (model.segs.some(s => Array.from(s.label).some(c => c !== ' ' && cellCode(c) === 0x20))) return Infinity
  return model.segs.reduce((n, s) => n + rasterFloor(s), 0)
}

const SVG_W = 640

// The timeline as an Svg: one bar per Phase coloured by its state (width by recorded wall time), the wall time under it, and the
// cumulative cost as a step line (the cost lands at the end of its Phase: per-Phase granularity). `highlight` is a 1-based Phase
// number drawn with a white outline. The alt holds every number drawn.
export function timelineSvg(model: TimelineModel, opts: { highlight?: number; say: Say }): { source: string; alt: string } {
  const { say } = opts
  const segs = model.segs
  const X0 = 20
  const BW = SVG_W - 2 * X0
  const ws = widths(segs, BW, svgFloor)
  const xs: number[] = []
  ws.reduce((x, w) => (xs.push(x), x + w), X0)
  const steps = costSteps(model)
  const top = steps.length > 0 ? steps[steps.length - 1]!.usd : 0
  const yBase = 124
  const yOf = (usd: number) => (top > 0 ? yBase - (usd / top) * 34 : yBase)
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SVG_W} 134" width="${SVG_W}" height="134" font-family="sans-serif">`,
    `<rect width="${SVG_W}" height="134" rx="8" fill="${PAPER}"/>`,
    `<text x="${X0}" y="18" font-size="13" font-weight="bold" fill="${TEXT}">${esc(cut(`${say('chartTimeline')} · ${model.title}`, 80))}</text>`,
  ]
  segs.forEach((s, i) => {
    const w = ws[i]!
    const x = xs[i]!
    const lit = opts.highlight === i + 1
    out.push(`<rect x="${x.toFixed(1)}" y="28" width="${(w - 2).toFixed(1)}" height="26" rx="3" fill="${TONE_HEX[s.tone]}"${lit ? ' stroke="#ffffff" stroke-width="2"' : ''}/>`)
    out.push(`<text x="${(x + (w - 2) / 2).toFixed(1)}" y="45" font-size="11" text-anchor="middle" fill="${inkOf(s.tone)}">${esc(cut(s.label, Math.max(1, Math.floor((w - 2) / 7))))}</text>`)
    if (s.wallMs !== undefined) out.push(`<text x="${(x + (w - 2) / 2).toFixed(1)}" y="68" font-size="10" text-anchor="middle" fill="${MUTED}">${esc(dur(s.wallMs))}</text>`)
  })
  out.push(`<text x="${X0}" y="88" font-size="11" fill="${MUTED}">${esc(say('chartCostByPhase'))}</text>`)
  if (model.totalUsd !== undefined) out.push(`<text x="${SVG_W - X0}" y="88" font-size="11" text-anchor="end" fill="${TEXT}">${esc(say('chartTotal', { usd: money(model.totalUsd) }))}</text>`)
  if (steps.length > 0) {
    const withCost = segs.flatMap((s, i) => (s.usd === undefined ? [] : [i]))
    let d = `M${X0} ${yBase}`
    const dots: string[] = []
    steps.forEach((st, k) => {
      const i = withCost[k]!
      const x = xs[i]! + ws[i]! - 2
      d += ` H${x.toFixed(1)} V${yOf(st.usd).toFixed(1)}`
      dots.push(`<circle cx="${x.toFixed(1)}" cy="${yOf(st.usd).toFixed(1)}" r="3" fill="${ACCENT}"/>`)
    })
    out.push(`<path d="${d}" fill="none" stroke="${ACCENT}" stroke-width="2"/>`, ...dots)
  }
  out.push('</svg>')
  const parts = segs.map(s => [s.label, stateWord(s, say), s.usd === undefined ? '' : money(s.usd), s.wallMs === undefined ? '' : dur(s.wallMs)].filter(Boolean).join(' '))
  const alt = [
    `${say('chartTimeline')}: ${model.title}`, parts.join('; '),
    ...(model.totalUsd === undefined ? [] : [say('chartTotal', { usd: money(model.totalUsd) })]), ...(model.totalMs === undefined ? [] : [dur(model.totalMs)]),
    say('chartGranularity'),
  ].join('. ')
  return { source: out.join(''), alt }
}

/* --- the package graph (L EPIC only) --- */

const ITEM_TONE: Record<string, Tone> = { acting: 'claude', you: 'warning', done: 'success', failed: 'error', idle: 'inactive', stalled: 'suggestion' }
const MARK_TONE: Record<Mark, Tone> = { done: 'success', running: 'claude', failed: 'error', pending: 'dim' }
const PKG_CAP = 8
const label = (key: string) => key.slice(key.lastIndexOf('/') + 1)

// Build fans out to one box per STORY (coloured by its state, a mini bar from metrics.stories), which fold into Integrate.
// null for a size-S entry (it has steps, no packages) or an EPIC with no STORY items; past the cap the rest is `+k more`.
export function packageSvg(t: SummaryTaskEntry, say: Say): { source: string; alt: string } | null {
  if (t.steps !== undefined) return null
  const items = t.items.filter(i => i.key !== t.key)
  if (items.length === 0) return null
  const shown = items.slice(0, PKG_CAP)
  const more = items.length - shown.length
  const rowH = 28
  const H = 40 + shown.length * rowH + (more > 0 ? 18 : 0)
  const mid = 34 + (shown.length * rowH) / 2 - 4
  const stage = (key: string): Tone => MARK_TONE[t.stages.find(g => g.key === key)?.state ?? 'pending']
  const box = (x: number, y: number, w: number, tone: Tone, text: string) =>
    `<rect x="${x}" y="${y}" width="${w}" height="22" rx="3" fill="${TONE_HEX[tone]}"/><text x="${x + w / 2}" y="${y + 15}" font-size="11" text-anchor="middle" fill="${inkOf(tone)}">${esc(cut(text, Math.floor(w / 7)))}</text>`
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SVG_W} ${H}" width="${SVG_W}" height="${H}" font-family="sans-serif">`,
    `<rect width="${SVG_W}" height="${H}" rx="8" fill="${PAPER}"/>`,
    `<text x="20" y="18" font-size="13" font-weight="bold" fill="${TEXT}">${esc(cut(`${say('chartPackages')} · ${t.title}`, 80))}</text>`,
    `<text x="${SVG_W - 20}" y="18" font-size="11" text-anchor="end" fill="${MUTED}">${esc(`STORY ${t.done}/${t.total}`)}</text>`,
  ]
  shown.forEach((it, i) => {
    const y = 34 + i * rowH
    const tone = ITEM_TONE[it.state] ?? 'inactive'
    out.push(`<path d="M110 ${mid + 11} C170 ${mid + 11} 170 ${y + 11} 230 ${y + 11} M480 ${y + 11} C510 ${y + 11} 510 ${mid + 11} 530 ${mid + 11}" fill="none" stroke="${MUTED}" stroke-width="1"/>`)
    out.push(box(230, y, 210, tone, `${label(it.key)} ${it.title}`))
    const p = t.metrics?.stories?.find(x => x.id === it.key.split(':')[0])?.progress
    if (p != null && p.total > 0) {
      // the bar sits between the box (ends 440) and the connector (starts 480)
      out.push(`<rect x="446" y="${y + 8}" width="30" height="6" rx="2" fill="${TONE_HEX.dim}"/><rect x="446" y="${y + 8}" width="${(30 * Math.min(1, p.done / p.total)).toFixed(1)}" height="6" rx="2" fill="${TONE_HEX[tone]}"/>`)
    }
  })
  if (more > 0) out.push(`<text x="230" y="${H - 8}" font-size="11" fill="${MUTED}">${esc(say('chartMore', { k: more }))}</text>`)
  out.push(box(20, mid, 90, stage('build'), say('f2PhaseNameBuild')), box(530, mid, 90, stage('integrate'), say('f2PhaseNameIntegrate')), '</svg>')
  const word = (s: string) => say(s === 'done' ? 'wordDone' : s === 'failed' ? 'wordFailed' : s === 'you' ? 'wordYou' : s === 'acting' ? 'wordActing' : s === 'stalled' ? 'wordStalled' : 'wordIdle')
  const alt = [`${say('chartPackages')}: ${t.title}`, `STORY ${t.done}/${t.total}`, items.map(i => `${label(i.key)} ${i.title} ${word(i.state)}`).join('; ')].join('. ')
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

// The 2-row strip: row 1 the Phases as coloured blocks (width by recorded wall time, label cut to the block), row 2 the cumulative
// cost as a sparkline in each Phase's colour (a Phase with no cost draws blank cells). Columns clamp to 1..512.
export function timelineRaster(model: TimelineModel, columns: number): { key: 'teams-timeline'; columns: number; rows: 2; cells: string } {
  const cols = Math.min(512, Math.max(1, Number.isFinite(columns) ? Math.floor(columns) : 1))
  const segs = model.segs
  const ws = widths(segs, cols, rasterFloor)
  const ends: number[] = []
  ws.reduce((x, w) => (ends.push(Math.round(x + w)), x + w), 0)
  const spans = segs.map((_, i) => ({ from: i === 0 ? 0 : ends[i - 1]!, to: Math.min(cols, i === segs.length - 1 ? cols : ends[i]!) }))
  const level: number[] = []
  let cum = 0
  for (const s of segs) {
    cum += s.usd ?? 0
    level.push(cum)
  }
  const row1: RasterCell[] = []
  const vals: number[] = []
  const tones: Tone[] = []
  const blank: boolean[] = []
  spans.forEach((sp, i) => {
    const s = segs[i]!
    const w = Math.max(0, sp.to - sp.from)
    // one blank cell after a label, so two neighbouring labels never touch
    const text = cut(s.label, w > 2 ? w - 1 : w)
    for (let k = 0; k < w; k++) {
      row1.push({ ch: text[k] ?? ' ', fg: rgb(inkOf(s.tone)), bg: rgb(TONE_HEX[s.tone]) })
      vals.push(level[i]!)
      tones.push(s.tone)
      blank.push(s.usd === undefined)
    }
  })
  const glyphs = sparkGlyphs(vals)
  const row2: RasterCell[] = Array.from(glyphs).map((ch, x) => ({ ch: blank[x] ? ' ' : ch, fg: rgb(TONE_HEX[tones[x]!]), bg: DEFAULT_COLOR }))
  const { cells } = rasterCells([row1.slice(0, cols), row2.slice(0, cols)].map(r => (r.length >= cols ? r : [...r, ...Array.from({ length: cols - r.length }, (): RasterCell => ({ ch: ' ', fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }))])))
  return { key: 'teams-timeline', columns: cols, rows: 2, cells }
}
