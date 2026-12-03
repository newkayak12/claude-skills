import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import {
  ageHint, clean, cutLine, facts, FOOTER_LEAD, FOOTER_TAIL, MAX_NOTES, memoHeader, memoLines, noteLines, parse, refusal, render, USAGE,
} from './memo-logic.ts'
import type { Note } from './memo-logic.ts'
import { barText, carries, chartKind, gauge, gaugeRaster, gaugeSvg } from './session-chart.ts'
import type { Gauge, Say } from './session-chart.ts'

const PANE = 'memo'
const GLOBAL = 'memo.global'

// ---- capacity card: chars of the cap and notes of the cap as tinted bars; Svg where the table carries it, a Raster on a roomy terminal ----

const MEMO_WORDS: Record<string, (v: Record<string, string | number>) => string> = {
  chartMemo: v => `${v.chars}/${v.max} chars, ${v.notes} notes`,
  chartChars: () => 'chars',
  chartNotes: () => 'notes',
  chartCut: () => 'cut',
}
const say: Say = (key, vars = {}) => (MEMO_WORDS[key] ?? (() => key))(vars)

const RASTER_MIN_COLS = 40 // a terminal narrower than this, or short of rows, gets the card alone
const RASTER_SPARE_ROWS = 15 // rows the list under the chart keeps
const CARD_ROWS = 5 // header, two gauge rows and the border
const BAR_CELLS = 16

type Make = (p: Record<string, unknown>) => { type?: string }
// The host completes every table with a stand-in that draws a bare Box, so a table has an element when its constructor makes that type.
function chartOf(e: any, ui: any, g: Gauge) {
  const { Svg, Raster, Box } = ui as { Svg: Make; Raster: Make; Box: any }
  const isSvg = carries('Svg', Svg)
  const kind = chartKind({ Svg: isSvg ? Svg : undefined, Raster: !isSvg && carries('Raster', Raster) ? Raster : undefined })
  if (kind === 'svg') {
    const f = gaugeSvg(g, { say })
    return <Svg key="chart" source={f.source} alt={f.alt} />
  }
  if (kind === 'raster') {
    const cols = Number(e.props.bodyColumns)
    const rows = e.props.scroll?.bodyRows ?? Infinity
    if (cols >= RASTER_MIN_COLS && rows >= CARD_ROWS + RASTER_SPARE_ROWS) return <Box key="chart" marginLeft={1}><Raster {...gaugeRaster(g, cols - 4, say)} /></Box>
  }
  return null
}

const projectKey = (root: string) => `memo.project:${root}`

// armed: true until the block went to the model in this conversation; every write sets it again, and so does a
// conversation that got shorter than at the send (/compact, /clear).
// sentAt: epoch ms of that send, 0 before the first one.
// rows: the conversation's row count at that send, 0 when it could not be read.
const armed = atom({ plugin: 'session', key: 'memo' } as const, { armed: true, sentAt: 0, rows: 0 })

const rowCount = async ($: any): Promise<number> => {
  try {
    return ((await $.session.messages({ as: 'api' })) as unknown[]).length
  } catch {
    return 0
  }
}

async function load($: any): Promise<{ g: Note[]; p: Note[]; root: string }> {
  const root = (await $.session.root()) as string
  return { g: clean(await $.store.get(GLOBAL)), p: clean(await $.store.get(projectKey(root))), root }
}

const save = async ($: any, key: string, notes: Note[]) => {
  await $.store.set(key, notes)
  await update($, armed, prev => ({ ...prev, armed: true }))
}

export const register: Register = (on, _options) => {
  on('command.run', { command: 'memo' }, async ($, e) => {
    try {
      const cmd = parse(e.args)
      if (cmd.op === 'usage') return { text: USAGE }
      const { g, p, root } = await load($)
      const now = (await $.clock.now()) as number
      const note = 'Applies from the next prompt.'
      if (cmd.op === 'pane' || cmd.op === 'list') {
        const surfaces = (await $.session.surfaces()) as unknown[]
        if (surfaces.length > 0) {
          // bare /memo on an open pane closes it
          if (cmd.op === 'pane' && ((await $.ui.panes()) as { id: string }[]).some(p => p.id === PANE)) {
            await $.ui.close({ id: PANE })
            return { text: 'Memo pane closed.' }
          }
          await $.ui.open({ id: PANE, title: 'Memo', focus: true, closeOnEscape: true })
          return { text: 'Memo pane opened.' }
        }
        if (g.length + p.length === 0) return { text: USAGE }
        const f = facts(g, p, now)
        const all = [...f.v.g, ...f.v.p]
        const lines = noteLines(f.v.g, f.v.p).map((l, i) => {
          const h = ageHint(all[i]!, now)
          return `${i + 1}. ${l}${h ? `  (${h})` : ''}`
        })
        return { text: [...lines, f.count, f.cut].filter(Boolean).join('\n') }
      }
      if (cmd.op === 'add') {
        const why = refusal(g, p, cmd.text)
        if (why) {
          try {
            if (((await $.session.surfaces()) as unknown[]).length > 0) $.ui.toast(`memo: ${why}`, { timeoutMs: 6000 })
          } catch {}
          return { text: why }
        }
        const entry = { text: cmd.text, ts: now }
        if (cmd.global) await save($, GLOBAL, [...g, entry])
        else await save($, projectKey(root), [...p, entry])
        return { text: `Note added (${cmd.global ? 'global' : 'project'}). ${g.length + p.length + 1}/${MAX_NOTES}. ${note}` }
      }
      if (cmd.op === 'rm') {
        const all = [...g.map(n => ({ n, key: GLOBAL })), ...p.map(n => ({ n, key: projectKey(root) }))]
        const hit = all[cmd.n - 1]
        if (!hit) return { text: `No note ${cmd.n}. ${USAGE}` }
        const rest = all.filter(x => x !== hit && x.key === hit.key).map(x => x.n)
        await save($, hit.key, rest)
        return { text: `Note ${cmd.n} removed. ${note}` }
      }
      if (cmd.op !== 'clear') return { text: USAGE }
      await save($, cmd.global ? GLOBAL : projectKey(root), [])
      return { text: `Cleared ${cmd.global ? 'global' : 'project'} notes. ${note}` }
    } catch {
      return { text: 'memo: the note store could not be read or written; nothing changed' }
    }
  }).catch(($, e, next) => next(e))

  // The block rides once per conversation; a bad store leaves the prompt untouched.
  on('prompt.submit', async ($, e, next) => {
    try {
      const state = await read($, armed)
      if (!state.armed && !((state.rows ?? 0) > 0 && (await rowCount($)) < state.rows!)) return next(e)
      const { g, p } = await load($)
      const block = render(g, p)
      if (!block) return next(e)
      const sentAt = (await $.clock.now()) as number
      const rows = await rowCount($)
      await update($, armed, prev => ({ ...prev, armed: false, sentAt, rows }))
      return next({ ...e, context: [...(e.context ?? []), block] })
    } catch {
      return next(e)
    }
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    let g: Note[] = []
    let p: Note[] = []
    try {
      ;({ g, p } = await load($))
    } catch {}
    const now = (await $.clock.now()) as number
    const sent = await read($, armed)
    const lines = memoLines(g, p, now)
    const cut = cutLine(g, p)
    const cap = gauge(g, p)
    const tone = cap.cut ? 'warning' : 'success'
    const gaugeRows: [string, number, number][] = [
      [say('chartChars'), cap.chars, cap.maxChars],
      [say('chartNotes'), cap.notes, cap.maxNotes],
    ]
    return (
      <Box flexDirection="column">
        {lines.length === 0 && <Text>no notes</Text>}
        {lines.length > 0 && (
          <Box key="head" flexDirection="column" borderStyle="round" borderColor={cap.cut ? 'warning' : undefined} borderDimColor={!cap.cut} paddingX={1}>
            <Text key="h" bold wrap="truncate-end">{memoHeader(g, p, sent)}</Text>
            {gaugeRows.map(([label, n, max]) => (
              <Box key={`g-${label}`} gap={1}>
                <Box width={6}><Text dimColor>{label}</Text></Box>
                <Text color={tone}>{barText(n, max, BAR_CELLS)}</Text>
                <Text dimColor>{`${n}/${max}`}</Text>
              </Box>
            ))}
          </Box>
        )}
        {lines.length > 0 && chartOf(e, ui, cap)}
        {lines.map(l => (
          <Box key={`n-${l.n}`} gap={1}>
            <Box flexShrink={0}><Text>{String(l.n)}</Text></Box>
            <Box flexShrink={0}><Text>{l.badge}</Text></Box>
            <Box flexGrow={1} flexShrink={1}><Text wrap="truncate-end">{l.text}</Text></Box>
            <Box flexShrink={0}><Text dimColor={!l.stale} color={l.stale ? 'warning' : undefined}>{l.age}</Text></Box>
          </Box>
        ))}
        {cut !== '' && <Text color="warning" wrap="truncate-end">{cut}</Text>}
        <Box key="footer" gap={1}>
          <Text dimColor wrap="truncate-end">{FOOTER_LEAD}</Text>
          <Button key="q" role="dismiss" label="q" hotkey="q" onPress={() => $.ui.close({ id: PANE })} />
          <Text dimColor wrap="truncate-end">{FOOTER_TAIL}</Text>
        </Box>
      </Box>
    )
  }).catch(($, e, next) => next(e))
}
