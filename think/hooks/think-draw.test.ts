import { expect, test } from 'claude-code/testing'

import {
  DEMO_JSONL, DEMO_SCENARIOS, OPTION_STATE, ROUND_STATE, WORDS_EN, WORDS_KO, bandLine, cardLine, cells, clipLine, demoDebate, demoSlug, headerLine,
  lineWidth, optionsLines, paneFooter, phaseRail, plain, renderDemo, resultLines, summaryLines, timelineLines,
} from './think-draw'
import type { Line } from './think-draw'
import { parse, summarize } from './debate'

const WIDTHS = [190, 110, 60]
const text = (ls: Line[]) => ls.map(plain)
const noWords = (s: string) => s.split(/[\s·]+/).filter(x => /^\p{L}+$/u.test(x))
const sn = (s: (typeof DEMO_SCENARIOS)[number]) => ({ slug: demoSlug(s), debate: demoDebate(s) })
// a debate of n log lines, rounds of 4
const long = (n: number) =>
  summarize(parse(Array.from({ length: n }, (_, i) => JSON.stringify({ ts: '', round: 1 + Math.floor(i / 4), persona: i % 2 === 0 ? 'PO' : 'Dev', to: '', kind: 'attack', text: `line ${i}` })).join('\n')))

test('cells agrees with the width table: wide and zero-width code points', () => {
  expect(cells('—…★한')).toBe(5)
  expect(cells('abc')).toBe(3)
  expect(cells('한국어')).toBe(6)
  expect(cells('á')).toBe(1)
})

test('clipLine cuts by cells and the cut ends in …, a wide glyph is never split', () => {
  const l = clipLine([{ t: '한국어 제목이 길다' }], 7)
  expect(lineWidth(l)).toBeLessThanOrEqual(7)
  expect(plain(l).endsWith('…')).toBe(true)
  expect(plain(clipLine([{ t: 'short' }], 9))).toBe('short')
  expect(plain(clipLine([{ t: '한한한' }], 4))).toBe('한…')
})

test('every scenario at 190, 110 and 60 fits: no line over its width, no —…, no cut glyph', () => {
  for (const s of DEMO_SCENARIOS) {
    for (const w of WIDTHS) {
      const lines = renderDemo(s, w).split('\n')
      expect(lines.length).toBeGreaterThan(10)
      for (const l of lines) {
        expect(cells(l)).toBeLessThanOrEqual(w)
        expect(l.includes('—…')).toBe(false)
        expect(/[�\r\t]/.test(l)).toBe(false)
        expect(/\p{Surrogate}/u.test(l)).toBe(false)
      }
    }
  }
})

test('narrow at 110 contains …', () => {
  expect(renderDemo('narrow', 110)).toContain('…')
})

test('timelineLines keeps the a-b/n counter: 6-17/26', () => {
  const d = long(26)
  const t = timelineLines(d.lines, d, { width: 190, offset: 5, rows: 12 })
  expect(t.rows.length).toBe(12)
  expect(plain(t.counter!)).toBe('6-17/26')
  expect(timelineLines(d.lines.slice(0, 5), d, { width: 190, offset: 0, rows: 12 }).counter).toBe(null)
})

test('timelineLines aligns round, persona, kind, to and text at the same cell on every row', () => {
  const d = demoDebate('full')
  for (const w of [186, 106]) {
    const t = timelineLines(d.lines, d, { width: w, offset: 0, rows: 12 })
    const offsets = (l: Line) => l.map((_, i) => lineWidth(l.slice(0, i)))
    for (const l of t.rows) expect(l.length).toBe(7)
    for (const l of t.rows.slice(1)) expect(offsets(l)).toEqual(offsets(t.rows[0]!))
    expect(text(t.rows).some(l => l.includes('→ O2'))).toBe(true)
  }
  // the a-b/n counter is the window's, and the speaking persona is tinted claude
  const live = demoDebate('narrow')
  const rows = timelineLines(live.lines, live, { width: 100, offset: 0, rows: 12, words: WORDS_KO }).rows
  expect(rows.some(r => r.some(s => s.tint === 'claude'))).toBe(true)
})

test('optionsLines draws one line per option with id, title, bar and +p / −c; a cut reason sits on the same line', () => {
  const d = demoDebate('full')
  const ls = text(optionsLines(d, { width: 186 }))
  expect(ls.length).toBe(d.options.length)
  ls.forEach((l, i) => {
    expect(l).toContain(d.options[i]!.id)
    expect(l).toContain(d.options[i]!.title)
    expect(l).toContain(`+${d.options[i]!.pros} / −${d.options[i]!.cons}`)
    expect(l).toMatch(/[█]/)
  })
  expect(ls.find(l => l.includes('O2'))).toContain('cut: loses events on a crash')
  expect(ls.find(l => l.includes('O1'))).not.toContain('cut:')
  expect(ls.find(l => l.includes('O1'))!.startsWith('★')).toBe(true)
  // columns align: the bar starts at the same cell on every row
  expect(new Set(ls.map(l => l.indexOf('█') >= 0 ? l.indexOf('█') : l.indexOf('─'))).size).toBe(1)
  for (const w of WIDTHS) for (const l of optionsLines(d, { width: w - 4 })) expect(lineWidth(l)).toBeLessThanOrEqual(w - 4)
  expect(optionsLines({ ...d, options: [] }, { width: 100 })).toEqual([])
})

test('option and round states each have a distinct glyph and tone pair', () => {
  const pair = (m: { g: string; tint: string }) => `${m.g}|${m.tint}`
  const options = Object.values(OPTION_STATE).map(pair)
  const rounds = Object.values(ROUND_STATE).map(pair)
  expect(options.length).toBe(3)
  expect(rounds.length).toBe(4)
  expect(new Set(options).size).toBe(3)
  expect(new Set(rounds).size).toBe(4)
  expect(new Set([...options, ...rounds]).size).toBe(7)
  // leading, open and cut are told apart on the lines themselves
  const d = demoDebate('full')
  const starts = text(optionsLines(d, { width: 186 })).map(l => l[0])
  expect(new Set(starts).size).toBe(3)
})

test('pane title is not a key: no [q]-style key, no internal name: label', () => {
  for (const s of DEMO_SCENARIOS) {
    for (const words of [WORDS_EN, WORDS_KO]) {
      const t = plain(headerLine(sn(s), { width: 100, words }))
      expect(t).not.toMatch(/\[[^\]]*\]/)
      expect(t).not.toMatch(/\b(view|filter|snap|who|key|name|slug):/)
      expect(t.startsWith(demoSlug(s).replace(/\.jsonl$/, '').slice(0, 6))).toBe(true)
    }
  }
})

test('summary card is at most 3 lines, fits, and says no word twice on a line', () => {
  for (const s of DEMO_SCENARIOS) {
    for (const words of [WORDS_EN, WORDS_KO]) {
      for (const w of WIDTHS) {
        const ls = summaryLines(demoDebate(s), { width: w - 4, words })
        expect(ls.length).toBeGreaterThan(0)
        expect(ls.length).toBeLessThanOrEqual(3)
        for (const l of ls) {
          expect(lineWidth(l)).toBeLessThanOrEqual(w - 4)
          const ws = noWords(plain(l))
          expect(new Set(ws).size).toBe(ws.length)
        }
      }
    }
  }
  const full = text(summaryLines(demoDebate('full'), { width: 100 }))
  expect(full[0]).toContain('● diverge')
  expect(plain(phaseRail(demoDebate('minimal')))).toContain('◉ diverge ┄┄ ○ attack')
  expect(full[1]).toContain('○ PO 5')
  expect(full[2]).toMatch(/^rounds [▁-█]{3}$/)
})

test('band and card are exactly one line at 190 and 110 with the button reserve kept', () => {
  for (const s of DEMO_SCENARIOS) {
    for (const w of [190, 110]) {
      for (const reserve of [6, 18]) {
        const b = bandLine(sn(s), { width: w, reserve, words: s === 'narrow' ? WORDS_KO : WORDS_EN })
        const c = cardLine(sn(s), { width: w, reserve, words: s === 'narrow' ? WORDS_KO : WORDS_EN })
        for (const l of [b, c]) {
          expect(plain(l)).not.toContain('\n')
          expect(lineWidth(l)).toBeLessThanOrEqual(w - reserve)
          expect(plain(l).includes('—…')).toBe(false)
        }
      }
    }
  }
  const band = plain(bandLine(sn('full'), { width: 190 }))
  expect(band).toContain('queue-delivery-design')
  expect(band).toContain('O1 +5/−1')
  expect(plain(cardLine(sn('full'), { width: 190 }))).toContain('Brainstorming · debate ended — Use the outbox table')
  expect(plain(cardLine(sn('fallback'), { width: 190 }))).toContain('fell back to normal mode')
  expect(plain(cardLine(sn('narrow'), { width: 110, reserve: 20, words: WORDS_KO }))).toContain('…')
})

test('resultLines wraps the result whole, headed by ★ or the fallback', () => {
  const r = text(resultLines(demoDebate('full'), { width: 40 }))
  expect(r[0]).toBe('★ result')
  expect(r.slice(1, -2).join(' ')).toContain('Use the outbox table with a relay worker; revisit the managed')
  expect(r[r.length - 1]).toBe('cut: 2 of 4 options')
  for (const l of r) expect(cells(l)).toBeLessThanOrEqual(40)
  expect(text(resultLines(demoDebate('fallback'), { width: 80 }))[0]).toBe('! fell back to normal mode')
  expect(resultLines(demoDebate('minimal'), { width: 80 })).toEqual([])
})

test('paneFooter is the one dim line that names keys, in en and ko', () => {
  for (const words of [WORDS_EN, WORDS_KO]) {
    const f = paneFooter(words)
    expect(f.length).toBe(1)
    expect(f.every(s => s.dim === true)).toBe(true)
    expect(plain(f)).toMatch(/1-3.*Esc/)
  }
  expect(plain(paneFooter())).toBe('1-3 tab · ↑↓ scroll · Tab persona · Esc')  // q is named once, by the dismiss Button that mod.tsx puts after this text, so the footer does not say it
  expect(plain(paneFooter(WORDS_KO))).toContain('스크롤')
  // no other line names a key
  for (const s of DEMO_SCENARIOS) {
    const d = demoDebate(s)
    const words = s === 'narrow' ? WORDS_KO : WORDS_EN
    const others = [
      plain(headerLine(sn(s), { width: 120, words })), ...text(summaryLines(d, { width: 120, words })), ...text(optionsLines(d, { width: 120, words })),
      ...text(resultLines(d, { width: 120, words })), plain(bandLine(sn(s), { width: 120, words })), plain(cardLine(sn(s), { width: 120, words })),
    ]
    for (const l of others) expect(l).not.toMatch(/\bEsc\b|\bTab\b|1-3|\[ ?q ?\]/)
  }
})

test('demo data is fictional and parses into the debates the scenarios name', () => {
  expect(DEMO_JSONL('full').split('\n').length).toBe(26)
  expect(demoDebate('full').ended).toBe(true)
  expect(demoDebate('fallback').fallback).toBe(true)
  expect(demoDebate('minimal').ended).toBe(false)
  expect(demoDebate('narrow').ended).toBe(true)
})

// Producer for the demo renders. The plugin test runner reads no env and imports no node:fs, so each render is printed
// between marker lines for the unit to cut into .harness-run/think-mod-ui/ files.
test('prints every demo render between marker lines', () => {
  for (const s of DEMO_SCENARIOS) {
    for (const w of WIDTHS) {
      console.log(`=== demo-${s}-${w} ===\n${renderDemo(s, w)}\n=== end ===`)
    }
  }
})
