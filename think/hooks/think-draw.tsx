/*
 * Think-only drawing: the pane's round card, timeline, options, result, header, footer, the band row and the end-card row as
 * lines of styled segments, and the demo fixtures. Pure: every function takes a Debate (or a snap) and a width and returns
 * lines; mod.tsx only renders them (renderLines, the one place Ink is touched). Follows graph/hooks/graph-draw.tsx.
 *
 * Width is counted in terminal cells (cells): a Korean syllable is 2, so a line that fits by cells never wraps.
 */
import type { Debate, Line as LogLine } from '../types'
import { page, parse, summarize } from './debate'
import { optionsModel, optionsSvg, sparkGlyphs } from './think-chart'
import type { Bar } from './think-chart'

/* --- cell width --- */

// [from, to, cells]: zero-width and double-width ranges; every other code point is one cell
const WIDTH_RANGES: readonly (readonly [number, number, number])[] = [
  [0x0, 0x1f, 0], [0x300, 0x36f, 0], [0x200b, 0x200f, 0], [0xfe0f, 0xfe0f, 0],
  [0x1100, 0x115f, 2], [0x2e80, 0xa4cf, 2], [0xac00, 0xd7a3, 2], [0xf900, 0xfaff, 2], [0xfe30, 0xfe4f, 2],
  [0xff00, 0xff60, 2], [0xffe0, 0xffe6, 2], [0x1f300, 0x1faff, 2], [0x20000, 0x3fffd, 2],
]
const cellOf = (cp: number) => WIDTH_RANGES.find(([a, b]) => cp >= a && cp <= b)?.[2] ?? 1
export const cells = (text: string) => Array.from(text).reduce((n, c) => n + cellOf(c.codePointAt(0)!), 0)

/* --- lines of segments --- */

export type Tint = 'success' | 'claude' | 'inactive' | 'error' | 'warning'
export type Seg = { t: string; tint?: Tint; bold?: boolean; dim?: boolean }
export type Line = Seg[]
// the elements the mod resolves; only renderLines touches them
export type Ui = { Box: any; Text: any } // eslint-disable-line @typescript-eslint/no-explicit-any

const seg = (t: string, o: Omit<Seg, 't'> = {}): Seg => ({ t, ...o })
export const plain = (l: Line) => l.map(s => s.t).join('')
export const lineWidth = (l: Line) => l.reduce((n, s) => n + cells(s.t), 0)

// cut to w cells; the cut ends in …
export function clipLine(l: Line, w: number): Line {
  if (lineWidth(l) <= w) return l
  // trailing spaces are not text: a line that fits without them is not cut, so a lone `—` is never cut to `—…`
  const last0 = l[l.length - 1]
  if (last0 !== undefined && last0.t.trimEnd() !== last0.t) return clipLine([...l.slice(0, -1), ...(last0.t.trimEnd() === '' ? [] : [{ ...last0, t: last0.t.trimEnd() }])], w)
  if (w <= 0) return []
  const out: Line = []
  let left = w - 1
  for (const s of l) {
    if (left <= 0) break
    let kept = ''
    let stop = false
    for (const c of Array.from(s.t)) {
      const n = cellOf(c.codePointAt(0)!)
      if (n > left) {
        stop = true
        break
      }
      kept += c
      left -= n
    }
    if (kept !== '') out.push({ ...s, t: kept })
    if (stop) break
  }
  const last = out[out.length - 1]
  if (last === undefined) return [seg('…')]
  out[out.length - 1] = { ...last, t: `${last.t.trimEnd()}…` }
  return out
}

export const clip = (text: string, w: number) => plain(clipLine([seg(text)], w))
const pad = (text: string, w: number) => text + ' '.repeat(Math.max(0, w - cells(text)))
const oneLine = (v: string) => v.replace(/\s+/g, ' ').trim()
const fmt = (text: string, vars: Record<string, string | number> = {}) => text.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''))

// A row of segments that must fit w. Lowest priority goes first: `drop` > 0 segments leave in descending order,
// each first cut to `min` cells (… at the cut) when it has one; segments with no `drop` never leave, and only
// truncate (widest first) unless `fixed`. `right` on the last segment pads it to the right edge. Never wider than w.
export type FitSeg = { parts: Seg[]; sep?: string; drop?: number; min?: number; fixed?: boolean; right?: boolean }
export const fs = (text: string, o: Omit<FitSeg, 'parts'> & Omit<Seg, 't'> = {}): FitSeg => {
  const { sep, drop, min, fixed, right, ...style } = o
  return { parts: [seg(text, style)], sep, drop, min, fixed, right }
}
const fw = (f: FitSeg) => lineWidth(f.parts)

export function fit(input: readonly FitSeg[], w: number): Line {
  const segs = input.filter(f => fw(f) > 0)
  const total = () => segs.reduce((n, f, i) => n + (i > 0 ? cells(f.sep ?? '') : 0) + fw(f), 0)
  while (total() > w) {
    let top = -1
    segs.forEach((f, i) => {
      if ((f.drop ?? 0) > 0 && (top < 0 || f.drop! >= segs[top]!.drop!)) top = i
    })
    if (top < 0) break
    const f = segs[top]!
    const over = total() - w
    if (f.min !== undefined && fw(f) > f.min) segs[top] = { ...f, parts: clipLine(f.parts, Math.max(f.min, fw(f) - over)) }
    else segs.splice(top, 1)
  }
  while (total() > w) {
    let wide = -1
    segs.forEach((f, i) => {
      if (!f.fixed && (f.drop ?? 0) === 0 && fw(f) > 2 && (wide < 0 || fw(f) > fw(segs[wide]!))) wide = i
    })
    if (wide < 0) break
    const f = segs[wide]!
    // the widest gives way toward the next widest, so several long segments share the cut
    const next = Math.max(0, ...segs.filter((g, i) => i !== wide && !g.fixed && (g.drop ?? 0) === 0).map(fw))
    segs[wide] = { ...f, parts: clipLine(f.parts, Math.max(2, fw(f) - (total() - w), Math.min(next, fw(f) - 1))) }
  }
  const out: Line = []
  const gap = w - total()
  segs.forEach((f, i) => {
    if (i > 0 && f.sep) out.push(seg(f.sep, { dim: true }))
    if (f.right && i === segs.length - 1 && i > 0 && gap > 0) out.push(seg(' '.repeat(gap)))
    out.push(...f.parts)
  })
  return clipLine(out, w)
}

// left text, right text on the same line: the right side sheds low-priority pieces first, then the left truncates
export function leftRight(left: Line, rightSegs: readonly FitSeg[], w: number, minLeft = 10): Line {
  const right = fit(rightSegs, Math.max(0, w - Math.min(lineWidth(left), minLeft) - 2))
  const rw = lineWidth(right)
  const l = clipLine(left, w - rw - (rw > 0 ? 2 : 0))
  return [...l, seg(' '.repeat(Math.max(rw > 0 ? 2 : 0, w - lineWidth(l) - rw))), ...right]
}

// a plain bordered frame for the demo text; lines are padded or cut to the inside width
export function frame(title: string, lines: readonly Line[], w: number): string[] {
  const inner = w - 4
  const top = `╭─ ${title} ${'─'.repeat(Math.max(0, w - 5 - cells(title)))}╮`
  const body = lines.map(l => {
    const c = clipLine(l, inner)
    return `│ ${plain(c)}${' '.repeat(inner - lineWidth(c))} │`
  })
  return [clip(top, w), ...body, `╰${'─'.repeat(w - 2)}╯`]
}

// the one place Ink is touched: lines of segments as Text
export function renderLines(ui: Ui, lines: readonly Line[]) {
  const { Box, Text } = ui
  return (
    <Box flexDirection="column">
      {lines.map((l, i) => (
        <Text key={i} wrap="truncate-end">
          {l.length === 0 ? ' ' : l.map((s, j) => <Text key={j} color={s.tint} bold={s.bold} dimColor={s.dim}>{s.t}</Text>)}
        </Text>
      ))}
    </Box>
  )
}

/* --- words: English default, the mod passes its own --- */

export type Words = {
  brand: string
  tabs: readonly [string, string, string]
  phase: readonly [string, string, string]
  speaking: string
  ended: string
  rounds: string
  result: string
  fallback: string
  cutOf: string
  cutBy: string
  forAgainst: string
  cardEnded: string
  open: string
  dismiss: string
  footer: string
  kinds: Record<string, string>
  chart: Record<string, string>
}

export const WORDS_EN: Words = {
  brand: 'Brainstorming', tabs: ['Timeline', 'Options', 'Result'], phase: ['diverge', 'attack', 'cut'],
  speaking: 'speaking: {who}', ended: 'ended', rounds: 'rounds', result: 'result', fallback: 'fell back to normal mode',
  cutOf: 'cut: {k} of {n} options', cutBy: 'cut: {why}', forAgainst: '+{pros} / −{cons}',
  cardEnded: 'debate ended', open: 'Open', dismiss: 'Dismiss',
  footer: '1-3 tab · ↑↓ scroll · Tab persona · Esc',
  kinds: { option: 'option', merge: 'merge', attack: 'attack', rebut: 'rebut', support: 'support', cut: 'cut', result: 'result', fallback: 'fallback' },
  chart: { chartOptions: '{n} options', chartLeader: 'leading {id} {title}', chartCut: '{n} cut' },
}
export const WORDS_KO: Words = {
  brand: '브레인스토밍', tabs: ['타임라인', '옵션', '결과'], phase: ['발산', '공격', '탈락'],
  speaking: '발언 중: {who}', ended: '끝', rounds: '라운드', result: '결과', fallback: '일반 모드로 전환됨',
  cutOf: '탈락: {n}개 중 {k}개', cutBy: '탈락: {why}', forAgainst: '찬 {pros} / 반 {cons}',
  cardEnded: '토론 끝', open: '열기', dismiss: '닫기',
  footer: '1-3 탭 · ↑↓ 스크롤 · Tab 인물 · Esc',
  kinds: { option: '옵션', merge: '병합', attack: '공격', rebut: '반박', support: '지지', cut: '탈락', result: '결과', fallback: '전환' },
  chart: { chartOptions: '옵션 {n}개', chartLeader: '선두 {id} {title}', chartCut: '탈락 {n}개' },
}

/* --- glyphs: state told by icon and colour first --- */

type Mark = { g: string; tint: Tint }
export const KIND_MARK: Record<string, Mark> = {
  option: { g: '◆', tint: 'claude' }, merge: { g: '◆', tint: 'claude' },
  attack: { g: '✘', tint: 'error' }, rebut: { g: '✔', tint: 'success' }, support: { g: '✔', tint: 'success' },
  cut: { g: '✂', tint: 'warning' }, result: { g: '★', tint: 'success' }, fallback: { g: '!', tint: 'warning' },
}
const KIND_OTHER: Mark = { g: '·', tint: 'inactive' }
export const OPTION_STATE = {
  leading: { g: '★', tint: 'claude' }, open: { g: '○', tint: 'inactive' }, cut: { g: '✂', tint: 'warning' },
} as const
export const ROUND_STATE = {
  live: { g: '●', tint: 'claude' }, ended: { g: '✔', tint: 'success' }, fallback: { g: '!', tint: 'warning' }, idle: { g: '◌', tint: 'inactive' },
} as const
export type OptionState = keyof typeof OPTION_STATE
export type RoundState = keyof typeof ROUND_STATE

export const optionState = (b: Bar, leader: string | null): OptionState => (b.cut ? 'cut' : b.id === leader ? 'leading' : 'open')
export const roundState = (d: Debate, live: boolean): RoundState => (d.ended ? (d.fallback ? 'fallback' : 'ended') : live ? 'live' : 'idle')
// the tone of the round card's border
export const roundTone = (d: Debate, live: boolean): Tint => ROUND_STATE[roundState(d, live)].tint

/* --- the round summary card: the text rendition of the debate, up to three lines --- */

// ● diverge ━━ ◉ attack ┄┄ ○ cut: done success, current claude bold, pending inactive
export function phaseRail(d: Debate, words: Words = WORDS_EN): Seg[] {
  const cur = d.ended ? 4 : d.phase
  const out: Seg[] = []
  for (const i of [1, 2, 3] as const) {
    const done = i < cur
    const now = i === cur
    if (i > 1) out.push(seg(i <= cur ? ' ━━ ' : ' ┄┄ ', i <= cur ? { tint: 'success' } : { tint: 'inactive', dim: true }))
    const tint: Tint = done ? 'success' : now ? 'claude' : 'inactive'
    out.push(seg(done ? '●' : now ? '◉' : '○', { tint, bold: now }), seg(` ${words.phase[i - 1]}`, { tint: done || now ? undefined : 'inactive', bold: now, dim: !done && !now }))
  }
  return out
}

export function summaryLines(d: Debate, o: { width: number; words?: Words }): Line[] {
  const w = o.words ?? WORDS_EN
  const out: Line[] = [fit([{ parts: phaseRail(d, w) }, fs(`${d.phase}/3`, { sep: '  ', drop: 1, dim: true })], o.width)]
  // (b) one tile per persona with its line count, the speaking one tinted; cut with +k
  const tiles = d.personas.map(p => {
    const now = p === d.speaking
    return [seg(now ? '●' : '○', { tint: now ? 'claude' : 'inactive', bold: now }), seg(p, { bold: now }), seg(String(d.lines.filter(l => l.persona === p).length), { dim: true })] as const
  })
  if (tiles.length > 0) {
    const strip: Line = []
    let used = 0
    let shown = 0
    for (const [glyph, name, n] of tiles) {
      const tw = (shown > 0 ? 2 : 0) + cells(glyph.t) + 1 + cells(name.t) + 1 + cells(n.t)
      const rest = tiles.length - shown - 1
      if (used + tw + (rest > 0 ? 3 + String(rest).length : 0) > o.width) break
      if (shown > 0) strip.push(seg('  '))
      strip.push(glyph, seg(' '), name, seg(' '), n)
      used += tw
      shown++
    }
    if (shown < tiles.length) strip.push(seg(shown === 0 ? '…' : ` +${tiles.length - shown}`, { dim: true }))
    out.push(clipLine(strip, o.width))
  }
  // (c) lines per round, round 0 excluded
  const top = d.lines.reduce((m, l) => Math.max(m, l.round), 0)
  if (top >= 1) {
    const counts = Array.from({ length: Math.min(top, Math.max(0, o.width - 12)) }, (_, i) => d.lines.filter(l => l.round === i + 1).length)
    out.push(clipLine([seg(`${w.rounds} `, { dim: true }), seg(sparkGlyphs(counts), { tint: 'claude' })], o.width))
  }
  return out
}

/* --- the pane: header, timeline, options, result, footer --- */

const slugOf = (slug: string) => slug.replace(/\.jsonl$/, '')

// the title (the debate's name) left, its state right; no key, no internal label
export function headerLine(sn: { slug: string; debate: Debate }, o: { width: number; words?: Words }): Line {
  const w = o.words ?? WORDS_EN
  const d = sn.debate
  const state = d.ended ? fs(w.ended, { tint: 'success' }) : d.speaking !== null ? fs(fmt(w.speaking, { who: d.speaking }), { tint: 'claude' }) : fs(`${d.phase}/3`, { dim: true })
  return leftRight([seg(slugOf(sn.slug), { bold: true })], [state], o.width, 10)
}

// one line per log line, each column a segment of its own width, so the columns start at the same cell on every row:
// round · persona · kind glyph + word · → to · text (the rest, ends in … when cut). The counter keeps the `a-b/n` format.
export function timelineLines(lines: readonly LogLine[], d: Debate, o: { width: number; offset: number; rows: number; words?: Words }): { rows: Line[]; counter: Line | null; offset: number } {
  const w = o.words ?? WORDS_EN
  const win = page([...lines], o.offset, o.rows)
  const kindWord = (l: LogLine) => w.kinds[l.kind] ?? l.kind
  const wid = (f: (l: LogLine) => string, cap: number) => Math.min(cap, Math.max(0, ...win.items.map(l => cells(f(l)))))
  const rW = wid(l => `r${l.round}`, 6)
  const pW = wid(l => l.persona, 14)
  const kW = wid(kindWord, 10)
  const tW = wid(l => l.to, 10)
  const rows = win.items.map(l => {
    const mine = l.persona === d.speaking
    const m = KIND_MARK[l.kind] ?? KIND_OTHER
    return clipLine([
      seg(pad(`r${l.round}`, rW + 2), { dim: true }),
      seg(pad(clip(l.persona, pW), pW + 2), mine ? { tint: 'claude', bold: true } : { bold: true }),
      seg(m.g, { tint: m.tint }), seg(' '),
      seg(pad(clip(kindWord(l), kW), kW + 2)),
      seg(tW === 0 ? '' : pad(l.to === '' ? '' : `→ ${clip(l.to, tW)}`, tW + 4)),
      seg(oneLine(l.text), mine ? { tint: 'claude' } : {}),
    ], o.width)
  })
  const counter: Line | null = lines.length > o.rows ? [seg(`${win.offset + 1}-${win.offset + win.items.length}/${lines.length}`, { dim: true })] : null
  return { rows, counter, offset: win.offset }
}

const BAR = 10

// per option a bar of for (success) and against (error) cells scaled to the busiest option; a cut option is all inactive
function barSegs(b: Bar, max: number): Seg[] {
  const sum = b.pros + b.cons
  const total = Math.round((BAR * sum) / max)
  const f = sum === 0 ? 0 : Math.round((total * b.pros) / sum)
  return [
    seg('█'.repeat(f), { tint: b.cut ? 'inactive' : 'success' }), seg('█'.repeat(total - f), { tint: b.cut ? 'inactive' : 'error' }),
    seg('─'.repeat(BAR - total), { tint: 'inactive', dim: true }),
  ]
}

// One line per option, its facts on it: state glyph · id · title · bar · +p / −c, and for a cut option its reason after them.
// Columns are aligned across rows. The bar leaves first when the title would be left under 10 cells; the reason is cut to what
// is left, or to … when under 8 cells are.
export function optionsLines(d: Debate, o: { width: number; words?: Words }): Line[] {
  const w = o.words ?? WORDS_EN
  const model = optionsModel(d)
  const bars = model.bars
  if (bars.length === 0) return []
  const facts = (b: Bar) => fmt(w.forAgainst, { pros: b.pros, cons: b.cons })
  const idW = Math.max(...bars.map(b => cells(b.id)))
  const factW = Math.max(...bars.map(b => cells(facts(b))))
  const natural = Math.max(...bars.map(b => cells(oneLine(b.title))))
  const max = Math.max(1, ...bars.map(b => b.pros + b.cons))
  const tail = bars.some(b => b.cut) ? 16 : 0
  const room = o.width - (2 + idW + 2 + 2 + factW)
  const showBar = room - (BAR + 2) - tail >= 10
  const titleW = Math.max(4, Math.min(natural, room - (showBar ? BAR + 2 : 0) - tail))
  const used = 2 + idW + 2 + titleW + 2 + (showBar ? BAR + 2 : 0) + factW
  return bars.map(b => {
    const m = OPTION_STATE[optionState(b, model.leader)]
    const line: Line = [
      seg(m.g, { tint: m.tint, bold: true }), seg(' '),
      seg(pad(b.id, idW + 2), { bold: true }),
      seg(pad(clip(oneLine(b.title), titleW), titleW + 2), b.cut ? { dim: true } : {}),
      ...(showBar ? [...barSegs(b, max), seg('  ')] : []),
      seg(pad(facts(b), factW), { tint: b.tone }),
    ]
    if (b.cut) {
      const why = fmt(w.cutBy, { why: oneLine(d.options.find(x => x.id === b.id)?.cut ?? '') })
      const left = o.width - used - 2
      if (left >= 8) line.push(seg('  '), seg(clip(why, left), { tint: 'warning' }))
      else if (left >= 3) line.push(seg('  '), seg('…', { dim: true }))
    }
    return clipLine(line, o.width)
  })
}

// word wrap by cells: at the last space when there is one, else inside a long run (Korean has few spaces)
function wrap(text: string, w: number): string[] {
  const out: string[] = []
  for (const para of text.split('\n')) {
    let cur = ''
    let cw = 0
    for (const ch of Array.from(para)) {
      const n = cellOf(ch.codePointAt(0)!)
      if (cw + n > w) {
        const sp = cur.lastIndexOf(' ')
        if (ch !== ' ' && sp > 0) {
          out.push(cur.slice(0, sp))
          cur = cur.slice(sp + 1)
        } else {
          out.push(cur.trimEnd())
          cur = ''
        }
        cw = cells(cur)
        if (ch === ' ' && cur === '') continue
      }
      cur += ch
      cw += n
    }
    out.push(cur.trimEnd())
  }
  return out
}

// The heading (★ result, or ! the fallback in warning), the result text wrapped to the width (the one long text, not cut),
// then how many options were cut. Empty when there is no result yet.
export function resultLines(d: Debate, o: { width: number; words?: Words }): Line[] {
  const w = o.words ?? WORDS_EN
  if (d.result === null) return []
  const head: Line = d.fallback
    ? [seg('!', { tint: 'warning', bold: true }), seg(` ${w.fallback}`, { tint: 'warning', bold: true })]
    : [seg('★', { tint: 'success', bold: true }), seg(` ${w.result}`, { bold: true })]
  const cut = d.options.filter(x => x.cut !== null).length
  const out: Line[] = [clipLine(head, o.width), ...wrap(d.result, Math.max(4, o.width)).map(t => [seg(t)] as Line)]
  if (d.options.length > 0) out.push([], [seg(fmt(w.cutOf, { k: cut, n: d.options.length }), { dim: true })])
  return out.map(l => clipLine(l, o.width))
}

// one dim line, the only place keys are named
export const paneFooter = (words: Words = WORDS_EN): Line => [seg(words.footer, { dim: true })]

/* --- the band and the end card: one row each, `reserve` cells at the end are left to mod.tsx's buttons --- */

const phaseBar = (d: Debate): Seg[] => [
  seg('▰'.repeat(d.phase), { tint: 'success' }), seg('▱'.repeat(3 - d.phase), { tint: 'inactive' }), seg(` ${d.phase}/3`, { dim: true }),
]

// ● Brainstorming slug · ▰▰▱ 2/3 · speaking: PO · O2 +3/−1; from the right: the brand, the bar, the leader, who speaks
export function bandLine(sn: { slug: string; debate: Debate }, o: { width: number; reserve?: number; words?: Words }): Line {
  const w = o.words ?? WORDS_EN
  const d = sn.debate
  const model = optionsModel(d)
  const lead = model.bars.find(b => b.id === model.leader)
  return fit([
    { parts: [seg('●', { tint: 'claude', bold: true })], fixed: true },
    fs(w.brand, { sep: ' ', drop: 6 }),
    fs(slugOf(sn.slug), { sep: ' ', bold: true }),
    { parts: phaseBar(d), sep: ' · ', drop: 5 },
    d.speaking !== null ? fs(fmt(w.speaking, { who: d.speaking }), { sep: ' · ', drop: 2, min: 10 }) : fs(''),
    lead !== undefined ? fs(`${lead.id} +${lead.pros}/−${lead.cons}`, { sep: ' · ', drop: 4 }) : fs(''),
  ], o.width - (o.reserve ?? 0))
}

// ✔ Brainstorming · debate ended — the result (cut first, to 16 cells at least)
export function cardLine(sn: { slug: string; debate: Debate }, o: { width: number; reserve?: number; words?: Words }): Line {
  const w = o.words ?? WORDS_EN
  const d = sn.debate
  return fit([
    { parts: [seg(d.fallback ? '!' : '✔', { tint: d.fallback ? 'warning' : 'success', bold: true })], fixed: true },
    fs(`${w.brand} · ${w.cardEnded}`, { sep: ' ', bold: true, fixed: true }),
    d.fallback ? fs(w.fallback, { sep: ' · ', drop: 3, tint: 'warning' }) : fs(''),
    d.result !== null && d.result !== '' ? fs(`— ${oneLine(d.result)}`, { sep: ' ', drop: 5, min: 16, dim: true }) : fs(''),
  ], o.width - (o.reserve ?? 0))
}

/* --- the demo: fixtures rendered to plain text, no live session. Fictional, generic debates only. --- */

export const DEMO_SCENARIOS = ['minimal', 'full', 'narrow', 'fallback'] as const
export type DemoScenario = (typeof DEMO_SCENARIOS)[number]

type Row = readonly [round: number, persona: string, kind: string, to: string, text: string]

const FULL: readonly Row[] = [
  [1, 'PO', 'option', 'O1', 'Outbox table with a relay worker'],
  [1, 'Dev', 'option', 'O2', 'Publish directly after commit'],
  [1, 'QA', 'option', 'O3', 'Cron job polling the orders table'],
  [1, 'Ops', 'option', 'O4', 'Managed queue with a dead-letter topic'],
  [1, 'Claude', 'merge', 'O1', 'Outbox table with a relay worker'],
  [1, 'Claude', 'merge', 'O2', 'Publish directly after commit'],
  [1, 'Claude', 'merge', 'O3', 'Cron job polling the orders table'],
  [1, 'Claude', 'merge', 'O4', 'Managed queue with a dead-letter topic'],
  [2, 'QA', 'attack', 'O2', 'A crash between commit and publish drops the event'],
  [2, 'Ops', 'attack', 'O2', 'No replay once the process is gone'],
  [2, 'PO', 'attack', 'O3', 'Polling adds seconds of delay at peak load'],
  [2, 'Dev', 'attack', 'O3', 'Every poll scans a table that keeps growing'],
  [2, 'PO', 'support', 'O1', 'Events are written in the same transaction as the order'],
  [2, 'Dev', 'rebut', 'O1', 'The relay can be replayed after a failure'],
  [2, 'QA', 'attack', 'O1', 'The relay is one more process to run and watch'],
  [2, 'Ops', 'support', 'O1', 'Replays are easy to test in staging'],
  [2, 'Dev', 'support', 'O4', 'No relay to run, the broker keeps the retry state'],
  [2, 'PO', 'attack', 'O4', 'Vendor lock-in and a recurring cost per message'],
  [2, 'Ops', 'rebut', 'O4', 'The dead-letter topic makes failures visible'],
  [2, 'QA', 'attack', 'O4', 'Ordering is only per partition, which needs a key'],
  [2, 'Dev', 'support', 'O2', 'Fastest path while the broker is always up'],
  [3, 'Claude', 'cut', 'O2', 'loses events on a crash'],
  [3, 'Claude', 'cut', 'O3', 'too slow at peak load'],
  [3, 'PO', 'support', 'O1', 'Keeps the order and its event in one place'],
  [3, 'Ops', 'support', 'O1', 'One extra worker is cheap to monitor'],
  [3, 'Claude', 'result', '', 'Use the outbox table with a relay worker; revisit the managed queue when volume doubles.'],
]
const MINIMAL: readonly Row[] = [
  [1, 'PO', 'option', 'O1', 'Invalidate on every write'],
  [1, 'Dev', 'option', 'O2', 'Short TTL only'],
]
const NARROW: readonly Row[] = [
  [1, '기획', 'option', 'O1', '결제 승인 요청마다 멱등 키를 만들고 저장소에 먼저 기록한다'],
  [1, '개발', 'option', 'O2', '웹훅 수신 시점에 중복 여부를 메모리 캐시로만 확인한다'],
  [1, '운영', 'option', 'O3', '처리 완료 이벤트를 큐에 쌓고 한 번에 하나씩 순서대로 소비한다'],
  [1, 'Claude', 'merge', 'O1', '결제 승인 요청마다 멱등 키를 만들고 저장소에 먼저 기록한다'],
  [1, 'Claude', 'merge', 'O2', '웹훅 수신 시점에 중복 여부를 메모리 캐시로만 확인한다'],
  [1, 'Claude', 'merge', 'O3', '처리 완료 이벤트를 큐에 쌓고 한 번에 하나씩 순서대로 소비한다'],
  [2, '개발', 'attack', 'O2', '프로세스가 재시작되면 캐시가 비어서 같은 웹훅을 다시 승인한다'],
  [2, '운영', 'attack', 'O2', '여러 서버에서 동시에 받으면 서로의 캐시를 알 수 없다'],
  [2, '기획', 'support', 'O1', '같은 키로 들어온 요청은 처음 결과를 그대로 돌려줄 수 있다'],
  [2, '개발', 'attack', 'O1', '저장소 조회가 실패하면 키 기록 자체가 지연될 수 있다'],
  [3, 'Claude', 'cut', 'O2', '서버를 늘리는 순간 중복 승인이 생긴다'],
  [3, '운영', 'rebut', 'O3', '순서 보장으로 중복 처리 경쟁 상태가 없어진다'],
  [3, 'Claude', 'result', '', '처리 완료 이벤트를 큐에 쌓고 순서대로 소비하는 방식으로 정하고, 멱등 키 기록은 다음 단계에서 함께 검토한다.'],
]
const FALLBACK: readonly Row[] = [
  [1, 'PO', 'option', 'O1', 'Boost recent items'],
  [1, 'Dev', 'option', 'O2', 'Learn weights from clicks'],
  [1, 'Claude', 'fallback', '', 'Too few replies to debate, so the answer continues in normal mode.'],
]

const DEMO_ROWS: Record<DemoScenario, readonly Row[]> = { minimal: MINIMAL, full: FULL, narrow: NARROW, fallback: FALLBACK }
const DEMO_SLUG: Record<DemoScenario, string> = {
  minimal: 'cache-invalidation', full: 'queue-delivery-design', narrow: '결제-웹훅-재시도-멱등성-설계-검토', fallback: 'search-ranking-review',
}

// the log file the mod reads, as text: one JSON object per line (the same bytes the live demo project holds)
export function DEMO_JSONL(s: DemoScenario): string {
  return DEMO_ROWS[s].map(([round, persona, kind, to, text], i) =>
    JSON.stringify({ ts: `2026-01-01T09:${String(i).padStart(2, '0')}:00Z`, round, persona, to, kind, text })).join('\n')
}
export const demoSlug = (s: DemoScenario) => `${DEMO_SLUG[s]}.jsonl`
export const demoDebate = (s: DemoScenario): Debate => summarize(parse(DEMO_JSONL(s)))
const demoWords = (s: DemoScenario): Words => (s === 'narrow' ? WORDS_KO : WORDS_EN)

// The round card with the header, each tab framed, the footer, the band (the debate part way through) and the end card
// for one scenario at one width, as plain text.
export function renderDemo(s: DemoScenario, w: number): string {
  const words = demoWords(s)
  const d = demoDebate(s)
  const sn = { slug: demoSlug(s), debate: d }
  const inner = w - 4
  const live = { slug: sn.slug, debate: d.ended ? summarize(parse(DEMO_JSONL(s).split('\n').slice(0, Math.ceil(DEMO_ROWS[s].length * 0.7)).join('\n'))) : d }
  const tl = timelineLines(d.lines, d, { width: inner, offset: 0, rows: 12, words })
  const say = (key: string, vars: Record<string, string | number> = {}) => fmt(words.chart[key] ?? key, vars)
  const chart = optionsSvg(optionsModel(d), { say })
  const out: string[] = [`# ${s} · pane · ${w} columns`]
  out.push(...frame(words.brand, [headerLine(sn, { width: inner, words }), ...summaryLines(d, { width: inner, words })], w))
  out.push(...frame(words.tabs[0], [...tl.rows, ...(tl.counter === null ? [] : [tl.counter])], w))
  out.push(...frame(words.tabs[1], d.options.length === 0 ? [] : [[seg(`[svg] ${chart.alt}`, { dim: true })], ...optionsLines(d, { width: inner, words })], w))
  out.push(...frame(words.tabs[2], resultLines(d, { width: inner, words }), w))
  out.push(plain(clipLine(paneFooter(words), w)))
  const band = (l: Line, button: string) => `${plain(l)} ${button}`
  out.push(`# ${s} · band · ${w} columns`, band(bandLine(live, { width: w, reserve: cells(words.open) + 3, words }), `[${words.open}]`))
  out.push(`# ${s} · card · ${w} columns`, band(cardLine(sn, { width: w, reserve: cells(words.open) + cells(words.dismiss) + 6, words }), `[${words.open}] [${words.dismiss}]`))
  return out.join('\n')
}
