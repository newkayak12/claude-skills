import { atom, update } from 'claude-code'
import type { On } from 'claude-code'

import { corrections, fmtAgo, isFresh, lessonsKey, makeRecap, mergeLessons, RECAP_PROMPT, recapKey } from './recap.ts'
import type { Recap } from './recap.ts'
import { BOARD_OPEN } from './board.ts'
import type { BoardTab } from './board.ts'
import { runningWork } from './running.ts'

// smart-compact is deprecated: the built-in auto-compact covers it, and the command only says so.
// /handoff, /last-recap and /lessons live here: a recap is kept per project, the next start shows it,
// and /lessons collects its Corrections.
const NOTICE = 'smart-compact is deprecated on Claude Code 2.1.356: the built-in auto-compact covers it; /autocompact <size> sets the point.'

// the board pane's tab; mod.tsx draws it
const boardTab = atom({ plugin: 'session', key: 'boardTab' } as const, 'sessions' as BoardTab)

// The handoff kept for this project; its Corrections join the lessons.
async function keepRecap($: any, text: string) {
  try {
    const root = await $.session.root()
    const now = (await $.clock.now()) as number
    await $.store.set(recapKey(root), makeRecap(text, now, await $.session.id()))
    const kept = ((await $.store.get(lessonsKey(root))) as string[] | undefined) ?? []
    const fresh = corrections(text)
    if (fresh.length > 0) await $.store.set(lessonsKey(root), mergeLessons(kept, fresh))
  } catch {}
}

// Put above the recap: makeRecap cuts the end, and Corrections is read from the last section.
async function runningList($: any): Promise<string> {
  try {
    const { items, idle } = await runningWork($, { stop: 'last' })
    const blocks = [
      items.length ? ['Running when this was written:', ...items.map(w => `- ${w.kind}: ${w.label}`)] : [],
      idle.length ? ['Idle teammates:', ...idle.map(w => `- ${w.label}`)] : [],
    ]
    return blocks.filter(b => b.length).map(b => `${b.join('\n')}\n\n`).join('')
  } catch {
    return ''
  }
}

// One fork over the transcript; kept as the project's recap, its Corrections added to the lessons.
export async function recapNow($: any): Promise<{ text: string } | { reason: string }> {
  const r = await $.model.fork({ prompt: RECAP_PROMPT })
  if (!r.isAnswered) return { reason: String(r.reason) }
  const text = (await runningList($)) + r.text
  await keepRecap($, text)
  return { text }
}

async function storedRecap($: any): Promise<Recap | undefined> {
  try {
    const r = (await $.store.get(recapKey(await $.session.root()))) as Recap | undefined
    return isFresh(r, (await $.clock.now()) as number) ? r : undefined
  } catch {
    return undefined
  }
}

// Interactive, these views are tabs of the board (Ink); headless, their text is the answer.
async function onBoard($: any, to: BoardTab): Promise<boolean> {
  if ((await $.session.surfaces()).length === 0) return false
  await update($, boardTab, () => to)
  await $.ui.open(BOARD_OPEN)
  return true
}

export const register = (on: On) => {
  on('command.run', { command: 'smart-compact' }, async () => ({ text: NOTICE })).catch(($, e, next) => next(e))

  // /handoff [to]: a recap now, kept for the next start; with a session name or id, sent there too.
  on('command.run', { command: 'handoff' }, async ($, e) => {
    const r = await recapNow($)
    if ('reason' in r) return { text: `no recap: ${r.reason}` }
    const to = e.args.trim()
    let note = ''
    if (to) {
      const address = /^session_|^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(to) ? { sessionId: to } : to
      const sent = await $.session.send({ to: address, text: `Handoff from another session:\n\n${r.text}` }).catch(
        (err: unknown) => ({ isDelivered: false as const, reason: String(err) }),
      )
      note = sent.isDelivered ? `sent to ${to}` : `not sent to ${to}: ${sent.reason.split('\n')[0]}`
    }
    if (await onBoard($, 'recap')) return { text: ['Recap kept, on the board', note].filter(Boolean).join('; ') + '.' }
    return { text: note ? `${r.text}\n\n${note}` : r.text }
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'last-recap' }, async $ => {
    if (await onBoard($, 'recap')) return { text: 'Recap opened on the board.' }
    const r = await storedRecap($)
    if (!r) return { text: 'No recap for this project in the last 7 days. /handoff makes one now.' }
    return { text: `Recap from ${fmtAgo(((await $.clock.now()) as number) - r.ts)}:\n\n${r.text}` }
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'lessons' }, async ($, e) => {
    const key = lessonsKey(await $.session.root())
    if (e.args.trim() === 'clear') {
      await $.store.delete(key)
      return { text: 'Lessons cleared for this project.' }
    }
    if (await onBoard($, 'lessons')) return { text: 'Lessons opened on the board.' }
    const kept = ((await $.store.get(key)) as string[] | undefined) ?? []
    if (kept.length === 0) return { text: 'No lessons yet: they come from the Corrections section of each recap.' }
    const lines = kept.map((l, i) => `${i + 1}. ${l}`)
    return { text: [...lines, '', 'Worth keeping? Move it to CLAUDE.md. /lessons clear empties the list.'].join('\n') }
  }).catch(($, e, next) => next(e))
}
