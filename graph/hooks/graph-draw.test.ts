import { expect, test } from 'claude-code/testing'

import {
  DEMO_NOW, DEMO_SCENARIOS, bandLines, cells, clipLine, demoRows, detailLines, footerKeys, lineWidth, paneBody, paneFooter, paneLines, plain, renderDemo, runTone, summaryLines,
} from './graph-draw'
import type { Line, PaneCtx } from './graph-draw'
import { cycleRun, openingOrder, pickRun, runPosition, standalone } from './status'
import type { GraphRow } from '../types'

// the terminal widths the request names (190, 110) and the side pane's real widths in them (~78, ~46 cells)
const WIDTHS = [190, 110, 78, 46]
const HEAD = /[0-9a-f]{8} · (running|blocked|stalled|complete) · \d+[smhd]( \d+[smhd])? · (\$[\d.]+|—) · (run \d of \d|\d\/\d)$/
const headOf = (pane: Line[]) => pane.slice(0, 2).map(plain).find(l => HEAD.test(l)) ?? ''
const ctxFor = (w: number, over: Partial<PaneCtx> = {}): PaneCtx => ({ width: w - 4, nowMs: DEMO_NOW, tick: 0, pos: { k: 1, n: 1 }, ...over })
const leading = (s: (typeof DEMO_SCENARIOS)[number]) => pickRun(openingOrder(standalone(demoRows(s)), {}), null)!
const text = (ls: Line[]) => ls.map(plain)
const noWords = (s: string) => s.split(/[\s·]+/).filter(x => /^\p{L}+$/u.test(x))

test('cells agrees with the width table: wide and zero-width code points', () => {
  expect(cells('—…⚑한')).toBe(5)
  expect(cells('abc')).toBe(3)
  expect(cells('한국어')).toBe(6)
  expect(cells('á')).toBe(1)
})

test('clipLine cuts by cells and the cut ends in …', () => {
  const l = clipLine([{ t: '한국어 제목이 길다' }], 7)
  expect(lineWidth(l)).toBeLessThanOrEqual(7)
  expect(plain(l).endsWith('…')).toBe(true)
  expect(plain(clipLine([{ t: 'short' }], 9))).toBe('short')
})

test('band: one standalone row with name, node, last step, age and cost', () => {
  const rows = demoRows('full')
  const lines = bandLines(rows, { width: 190, nowMs: DEMO_NOW, tick: 0 })
  expect(lines.length).toBe(1)
  const t = plain(lines[0]!)
  expect(t).toContain('graph')
  expect(t).toContain('c4e1f2a9')
  expect(t).toContain('implement U2')
  expect(t).toContain('Wrote 14 tests')
  expect(t).toContain('38m')
  expect(t).toContain('$3.40')
  expect(t).not.toContain('+')
  expect(t).not.toContain('\n')
})

test('band: cost reads — when null, and a waiting run leads with ⚑', () => {
  const minimal = plain(bandLines(demoRows('minimal'), { width: 190, nowMs: DEMO_NOW, tick: 0 })[0]!)
  expect(minimal.endsWith('—')).toBe(true)
  const waiting = plain(bandLines(openingOrder(standalone(demoRows('parallel')), {}), { width: 190, nowMs: DEMO_NOW, tick: 0 })[0]!)
  expect(waiting.startsWith('⚑')).toBe(true)
})

test('band: +N counts the rest of the standalone runs, never an owned run', () => {
  const ordered = openingOrder(standalone(demoRows('parallel')), {})
  expect(ordered.length).toBe(2)
  const t = plain(bandLines(demoRows('parallel'), { width: 190, nowMs: DEMO_NOW, tick: 0 })[0]!)
  expect(t).toMatch(/\+1$/)
  expect(t).not.toContain('b33f00d1')
})

test('band: a stalled run reads stalled with its age, dimmed, with no spinner glyph', () => {
  const stalled: GraphRow = { ...demoRows('full')[0]!, stalled: true, last_change_ms: DEMO_NOW - 3 * 3_600_000 }
  const line = bandLines([stalled], { width: 190, nowMs: DEMO_NOW, tick: 0 })[0]!
  expect(plain(line)).toContain('stalled · 3h 0m')
  expect(line.every(s => s.dim === true || s.t.trim() === '' || s.tint === 'inactive')).toBe(true)
  for (const g of ['✎', '⌕', '▸', '⚖']) expect(plain(line)).not.toContain(g)
})

test('band: a stalled run that waits on the person still leads with ⚑', () => {
  for (const w of WIDTHS) {
    const t = plain(bandLines(demoRows('narrow'), { width: w, nowMs: DEMO_NOW, tick: 0 })[0]!)
    expect(t.startsWith('⚑')).toBe(true)
    expect(t).toContain('stalled ·')
    expect(t.startsWith('◌')).toBe(false)
  }
})

test('pane header: right part is id8 · state · age · cost · run k of n, no key names', () => {
  const r = leading('full')
  const head = headOf(paneBody(r, ctxFor(190, { pos: { k: 1, n: 2 } })))
  expect(head.endsWith('c4e1f2a9 · running · 38m · $3.40 · run 1 of 2')).toBe(true)
  expect(head).not.toMatch(/\bq\b|\[|\]/)
})

test('pane header: at every width the right part is whole (id8, state, age, cost, run k of n) and the title is what is cut', () => {
  for (const s of DEMO_SCENARIOS) {
    const r = leading(s)
    for (const w of WIDTHS) {
      const pane = paneBody(r, ctxFor(w, { pos: { k: 2, n: 3 } }))
      const head = headOf(pane)
      expect(head).toMatch(HEAD)
      expect(head).toContain(r.id8)
      expect(head).toMatch(/ · (\$[\d.]+|—) · (run 2 of 3|2\/3)$/)
      // down to 78 cells the words stay; the title never pushes a piece of the right part out
      if (w >= 78) expect(head.endsWith('run 2 of 3')).toBe(true)
      for (const l of pane.slice(0, 4)) expect(lineWidth(l)).toBeLessThanOrEqual(w - 4)
    }
  }
  // the title is cut first: 78 cells keeps the whole right part on the title's line with a cut title
  const r = leading('full')
  const one = plain(paneBody(r, ctxFor(78))[0]!)
  expect(one.endsWith('c4e1f2a9 · running · 38m · $3.40 · run 1 of 1')).toBe(true)
  expect(one.includes('…')).toBe(true)
  // 46 cells: the right part has its own line under the title
  const two = paneBody(r, ctxFor(46)).map(plain)
  expect(two[0]!.startsWith('Migrate')).toBe(true)
  expect(two[1]!.trim().startsWith('c4e1f2a9')).toBe(true)
})

test('a lone — is not cut to —…: trailing spaces are not text', () => {
  const l: Line = [{ t: 'ab' }, { t: '   ' }, { t: '—' }, { t: '   ' }]
  expect(plain(clipLine(l, 6))).toBe('ab   —')
  for (const s of DEMO_SCENARIOS) {
    for (const w of WIDTHS) {
      for (const line of renderDemo(s, w).split('\n')) expect(line).not.toMatch(/(^|\s)—…/)
    }
  }
})

test('pane: a Now line, a last-step line with its age, and — when the last step is null', () => {
  const full = text(paneBody(leading('full'), ctxFor(190)))
  expect(full.some(l => l.includes('Now') && l.includes('implement U2') && l.includes('try 2 of 3') && l.includes('codex·gpt-5') && l.endsWith('3m'))).toBe(true)
  expect(full.some(l => l.includes('Last') && l.includes('Wrote 14 tests') && l.endsWith('2m'))).toBe(true)
  const none = text(paneBody(leading('minimal'), ctxFor(190)))
  expect(none.some(l => /Last\s+—\s+—$/.test(l))).toBe(true)
})

test('pane: the ⚑ waits line names unavailable_vendors, and only a blocked run has it', () => {
  const blocked = text(paneBody(leading('narrow'), ctxFor(190)))
  expect(blocked.some(l => l.startsWith('⚑ waits on you') && l.includes('unavailable: codex, gemini'))).toBe(true)
  expect(text(paneBody(leading('full'), ctxFor(190))).some(l => l.includes('waits on you'))).toBe(false)
})

test('pane: each subgoal is one line and its columns start at the same cell on every row', () => {
  for (const w of WIDTHS) {
    const lines = paneBody(leading('full'), ctxFor(w))
    const sg = lines.filter(l => /^U\d/.test(plain(l)))
    expect(sg.length).toBe(3)
    const offsets = (l: Line) => l.map((_, i) => lineWidth(l.slice(0, i)))
    // strict: every row has all its segments (id, 3 icons + gaps, gap, title, try, agent, time) at the same cells
    for (const l of sg) expect(l.length).toBe(11)
    for (const l of sg.slice(1)) expect(offsets(l)).toEqual(offsets(sg[0]!))
    // every started subgoal row still shows its time (U1 31m, U2 19m in the demo) at every width
    expect(plain(sg[0]!).trimEnd()).toMatch(/\d+[mhd]$/)
    expect(plain(sg[1]!).trimEnd()).toMatch(/\d+[mhd]$/)
    expect(plain(sg[1]!)).toContain('try 2')
    // at 46 the agent column gives way (cut with …) so the time keeps its place
    expect(plain(sg[1]!)).toContain(w >= 78 ? 'codex·gpt-5' : 'codex·gp')
  }
})

test('pane: a rejected try is one ↳ line with reason and feedback, ending in … when long', () => {
  const rej = text(paneBody(leading('full'), ctxFor(110))).filter(l => l.includes('↳'))
  expect(rej.length).toBe(1)
  expect(rej[0]).toContain('try 1 rejected: the legacy endpoint')
  expect(rej[0]!.endsWith('…')).toBe(true)
  const wide = text(paneBody(leading('full'), ctxFor(400))).find(l => l.includes('↳'))!
  expect(wide).toContain('— Return the buffered body')
  expect(wide.endsWith('…')).toBe(false)
})

test('pane: a gates count counts gates, not attempts, on the Subgoals line', () => {
  const gates = (s: (typeof DEMO_SCENARIOS)[number]) => text(paneBody(leading(s), ctxFor(190))).find(l => l.startsWith('Subgoals'))!
  expect(gates('full').endsWith('gates 1/4')).toBe(true)
  expect(gates('parallel').endsWith('gates 0/1')).toBe(true)
  expect(gates('narrow').endsWith('gates 0/2')).toBe(true)
})

test('pane: a subgoal that has not started has no try; the last step of a run has its age', () => {
  const sg = (s: (typeof DEMO_SCENARIOS)[number], id: string) => text(paneBody(leading(s), ctxFor(190))).find(l => l.startsWith(`${id} `))!
  expect(sg('full', 'U3')).not.toContain('try')
  expect(sg('full', 'U2')).toContain('try 2')
  expect(sg('narrow', 'U2')).not.toContain('try')
  expect(sg('parallel', 'U1')).not.toContain('try')
  const last = text(paneBody(leading('parallel'), ctxFor(190))).find(l => l.includes('Last'))!
  expect(last).toContain('Listed the keys that expire this month')
  expect(last.endsWith('48m')).toBe(true)
})

test('pane: the body starts with the run title, never a standalone `graph` line, at every width', () => {
  const cutOf = (l: string) => l.replace(/\s+\S+ · (running|blocked|stalled|complete) · .*$/, '').replace(/…$/, '').trimEnd()
  for (const s of DEMO_SCENARIOS) {
    const r = leading(s)
    for (const w of WIDTHS) {
      for (const first of [paneBody(r, ctxFor(w))[0]!, detailLines(r, ctxFor(w))[0]!].map(plain)) {
        expect(first.startsWith('graph')).toBe(false)
        expect(r.request.startsWith(cutOf(first))).toBe(true)
        expect(cutOf(first).length).toBeGreaterThan(0)
      }
    }
  }
})

test('pane: "under <key>" is one dim line right under the header, only when ctx.owner is given', () => {
  const r = leading('full')
  const owned = text(paneBody(r, ctxFor(190, { owner: 'E-3f9a21c0/P2' })))
  expect(owned[0]!.startsWith('under')).toBe(false)
  expect(owned[1]).toBe('under E-3f9a21c0/P2')
  expect(owned.filter(l => l.includes('under ')).length).toBe(1)
  expect(paneBody(r, ctxFor(190, { owner: 'E-3f9a21c0/P2' }))[1]!.every(s => s.dim === true)).toBe(true)
  expect(text(paneBody(r, ctxFor(190))).some(l => l.includes('under '))).toBe(false)
})

test('pane: a teams-engine row with no cost or last step reads — for both', () => {
  const r: GraphRow = { ...leading('full'), cost_usd: null, last_step: null, nodes: leading('full').nodes.map(n => ({ ...n, last_step: null })) }
  const t = text(paneBody(r, ctxFor(190)))
  expect(t[0]).toContain('· — ·')
  expect(t.some(l => /^\s*Last\s+—/.test(l))).toBe(true)
})

test('footer: one dim line, [ ] only with two runs or more, label q, no word twice', () => {
  expect(plain(paneFooter(1))).toBe('[ q ] close')
  expect(plain(paneFooter(2))).toBe('[ prev next ]  [ q ] close')
  expect(footerKeys(1).some(k => k.key === '[ ]')).toBe(false)
  for (const n of [1, 2, 3]) {
    const f = paneFooter(n)
    expect(f.every(s => s.dim === true)).toBe(true)
    const words = noWords(plain(f))
    expect(new Set(words).size).toBe(words.length)
  }
  const lines = paneLines(leading('full'), ctxFor(190, { pos: { k: 1, n: 2 } }))
  expect(plain(lines[lines.length - 1]!)).toBe('[ prev next ]  [ q ] close')
  expect(text(lines.slice(0, -1)).some(l => /\[ q \] close|\[ prev/.test(l))).toBe(false)
})

test('every scenario at 190 and 110 fits: no line over its width, no break, no cut glyph, long text ends in …', () => {
  for (const s of DEMO_SCENARIOS) {
    for (const w of WIDTHS) {
      const out = renderDemo(s, w)
      const lines = out.split('\n')
      expect(lines.length).toBeGreaterThan(5)
      for (const l of lines) {
        expect(cells(l)).toBeLessThanOrEqual(w)
        expect(/[�\r\t]/.test(l)).toBe(false)
        expect(/\p{Surrogate}/u.test(l)).toBe(false)
      }
      const ordered = openingOrder(standalone(demoRows(s)), {})
      const pane = paneBody(pickRun(ordered, null)!, ctxFor(w, { pos: runPosition(ordered, null) }))
      for (const l of pane) expect(lineWidth(l)).toBeLessThanOrEqual(w - 4)
      for (const l of text(pane).filter(x => x.includes('↳'))) expect(l.endsWith('…') || cells(l) < w - 4).toBe(true)
      const head = headOf(pane)
      const pos = runPosition(ordered, null)
      expect(head).toMatch(HEAD)
      expect(head.endsWith(` · run ${pos.k} of ${pos.n}`) || head.endsWith(` · ${pos.k}/${pos.n}`)).toBe(true)
      expect(lines.filter(l => l.startsWith('# ')).length).toBe(s === 'parallel' ? 3 : 2)
    }
  }
  expect(renderDemo('narrow', 110)).toContain('…')
  expect(renderDemo('full', 110).split('\n').some(l => l.includes('↳') && l.includes('…'))).toBe(true)
})

test('parallel shows two standalone runs and no owned run; [ ] reach both', () => {
  const rows = demoRows('parallel')
  expect(rows.filter(r => r.owner !== null).length).toBe(1)
  const ordered = openingOrder(standalone(rows), {})
  expect(ordered.map(r => r.id8)).toEqual(['5ee1abcd', 'f00dbabe'])
  expect(cycleRun(ordered, null, 1)).toBe(ordered[1]!.run_id)
  for (const w of WIDTHS) {
    const out = renderDemo('parallel', w)
    expect(out).toMatch(/run 1 of 2|· 1\/2/)
    expect(out).toMatch(/run 2 of 2|· 2\/2/)
    expect(out).toContain('[ prev next ]  [ q ] close')
    expect(out).not.toContain('b33f00d1')
    expect(out).not.toContain('E-3f9a21c0/P2')
  }
})

test('detailLines: skipped nodes absent, attempt shown from 2, agent column aligned, feedback and reason under their node', () => {
  const r = leading('full')
  const nodes = [
    ...r.nodes.filter(n => n.node_id === 'plan' || n.node_id === 'gate:U2:1' || n.node_id === 'implement:U2:2'),
    { ...r.nodes[0]!, node_id: 'test:U9:1', stage: 'test', subgoal_id: 'U9', state: 'skipped', attempt: 1 },
  ]
  const ls = text(detailLines({ ...r, nodes }, ctxFor(190)))
  const body = ls.slice(2)
  expect(ls.join('\n')).not.toContain('U9')
  expect(body.some(l => l.includes('implement U2 (attempt 2)'))).toBe(true)
  expect(body.some(l => l.includes('plan ') && !l.includes('attempt'))).toBe(true)
  expect(body.some(l => l.startsWith('  feedback: Return the buffered body'))).toBe(true)
  expect(body.some(l => l.startsWith('  the legacy endpoint still streams'))).toBe(true)
  const col = body.filter(l => /^[✔✘▸✎⌕…◌○] /u.test(l)).map(l => l.indexOf('codex') >= 0 ? l.indexOf('codex') : l.indexOf('claude-sonnet'))
  expect(new Set(col).size).toBe(1)
})

test('detailLines: the words come from ctx.words (Korean session)', () => {
  const r = leading('full')
  const nodes = r.nodes.filter(n => n.node_id === 'implement:U2:2')
  const words = { attempt: '({n}번째 시도)', feedback: '전달된 피드백', more: '+{n}건 더' }
  const ls = text(detailLines({ ...r, nodes }, ctxFor(190, { words })))
  expect(ls.some(l => l.includes('(2번째 시도)'))).toBe(true)
  expect(ls.some(l => l.startsWith('  전달된 피드백: '))).toBe(true)
  const many = Array.from({ length: 30 }, (_, i) => ({ ...r.nodes[0]!, node_id: `plan:${i}`, subgoal_id: `S${i}`, state: 'done', attempt: 1, feedback: null, reason: null }))
  expect(text(detailLines({ ...r, nodes: many }, ctxFor(190, { words }))).pop()).toBe('  +6건 더')
})

test('detailLines: at most 24 node rows then "+n more"; every line fits both widths, a cut ends in …', () => {
  const r = leading('full')
  const many = Array.from({ length: 30 }, (_, i) => ({ ...r.nodes[0]!, node_id: `plan:${i}`, subgoal_id: `S${i}`, state: 'done', attempt: 1, feedback: null, reason: null }))
  const ls = text(detailLines({ ...r, nodes: many }, ctxFor(190)))
  expect(ls.filter(l => l.startsWith('✔')).length).toBe(24)
  expect(ls[ls.length - 1]).toBe('  +6 more')
  for (const w of WIDTHS) {
    for (const d of detailLines(leading('narrow'), ctxFor(w))) {
      expect(lineWidth(d)).toBeLessThanOrEqual(w - 4)
    }
  }
  const cut = detailLines(leading('narrow'), ctxFor(40)).map(plain)
  expect(cut.some(l => l.endsWith('…'))).toBe(true)
})

test('summaryLines: at most 3 lines, each within its width, for every scenario at 190, 110 and 40', () => {
  for (const s of DEMO_SCENARIOS) {
    for (const w of [190, 110, 40]) {
      const ls = summaryLines(leading(s), { width: w - 4, nowMs: DEMO_NOW })
      expect(ls.length).toBeGreaterThan(0)
      expect(ls.length).toBeLessThanOrEqual(3)
      for (const l of ls) expect(lineWidth(l)).toBeLessThanOrEqual(w - 4)
    }
  }
})

test('summaryLines: a datum the row lacks drops its item; a lane without times shows ·', () => {
  const minimal = text(summaryLines(leading('minimal'), { width: 100, nowMs: DEMO_NOW }))
  expect(minimal.join('\n')).not.toContain('$')
  expect(minimal[0]).toContain('gates 0/1')
  const full = text(summaryLines(leading('full'), { width: 100, nowMs: DEMO_NOW }))
  expect(full[0]).toContain('$3.40')
  expect(full[0]).toContain('gates 1/4')
  const spark = full.find(l => l.startsWith('time '))!
  expect(spark).toContain('·')
  expect(spark).toMatch(/[▁-█]/)
  const bare = { ...leading('minimal'), nodes: [], subgoals: [], created_at: 'x' }
  expect(summaryLines(bare, { width: 100, nowMs: DEMO_NOW })).toEqual([])
})

test('summaryLines: one state glyph per lane, ⚑ on the first open lane of a run that waits on the person', () => {
  const full = text(summaryLines(leading('full'), { width: 190, nowMs: DEMO_NOW }))
  const strip = full.find(l => l.includes('plan'))!
  expect(strip).toContain('✔ plan')
  expect(strip).toContain('○ gU2')
  expect(strip).toContain('● iU2')
  expect(strip).toContain('○ iU3')
  const narrow = text(summaryLines(leading('narrow'), { width: 106, nowMs: DEMO_NOW }))
  expect(narrow.find(l => l.includes('plan'))).toContain('⚑ gU1')
  expect(text(summaryLines(leading('full'), { width: 30, nowMs: DEMO_NOW })).some(l => / \+\d+$/.test(l))).toBe(true)
})

test('runTone: waits warning, complete success, stalled inactive, failed with retries error, running claude', () => {
  expect(runTone(leading('narrow'))).toBe('warning')
  expect(runTone({ ...leading('full'), nodes: leading('full').nodes.filter(n => n.state === 'failed') })).toBe('error')
  expect(runTone(leading('minimal'))).toBe('claude')
  expect(runTone({ ...leading('minimal'), state: 'complete' })).toBe('success')
  expect(runTone({ ...leading('minimal'), stalled: true })).toBe('inactive')
  expect(runTone({ ...leading('full'), max_retries: 1, nodes: leading('full').nodes.filter(n => n.state === 'failed') })).toBe('inactive')
})

test('band: a gates bar sits after the node label and is the first segment to go; the rest stays', () => {
  const full = leading('full')
  const wide = bandLines([full], { width: 190, nowMs: DEMO_NOW, tick: 0 })[0]!
  expect(plain(wide)).toContain('▰▱▱ 1/4')
  const at = plain(bandLines([full], { width: lineWidth(wide) - 1, nowMs: DEMO_NOW, tick: 0 })[0]!)
  expect(at).not.toContain('▰')
  for (const part of ['graph', 'c4e1f2a9', 'implement U2', 'Wrote 14 tests', '$3.40']) expect(at).toContain(part)
  expect(bandLines([full], { width: lineWidth(wide) - 1, nowMs: DEMO_NOW, tick: 0 }).length).toBe(1)
})

test('demo: the summary card sits in a round frame above the pane frame, then an [svg] alt line', () => {
  const lines = renderDemo('full', 110).split('\n')
  const card = lines.findIndex(l => l.startsWith('╭─ Summary'))
  const pane = lines.findIndex(l => l.startsWith('╭─ Graph'))
  expect(card).toBeGreaterThan(0)
  expect(pane).toBeGreaterThan(card)
  expect(lines.some(l => l.startsWith('[svg] Flow: '))).toBe(true)
})

// Producer for the demo renders. The plugin test runner reads no env and imports no node:fs, so each render is
// printed between marker lines; the runner puts them on stderr, so pipe `claude plugin test . 2>&1` into
// graph/scripts/split-demo.mjs, which cuts them into files.
test('prints every demo render between marker lines', () => {
  for (const s of DEMO_SCENARIOS) {
    for (const w of WIDTHS) {
      console.log(`=== demo-${s}-${w} ===\n${renderDemo(s, w)}\n=== end ===`)
    }
  }
})
