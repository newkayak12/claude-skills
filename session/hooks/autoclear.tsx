import { atom, update } from 'claude-code'
import type { On, PluginOptions } from 'claude-code'

import { recapNow } from './compact.tsx'
import { recapKey } from './recap.ts'
import type { Recap } from './recap.ts'
import { BOARD_OPEN } from './board.ts'
import type { BoardTab } from './board.ts'
import {
  appendLog, asLog, CONFIG_KEY, decide, effectiveSettings, ENABLED_FIELD, fmtLog, fmtStatus, HANDOFF_HEADER, HOLD_KEY, LOG_KEY,
  parseAutoClearArgs, patchLog, releaseHold, settingSources, THRESHOLD_FIELD,
} from './autoclear-logic.ts'
import type { Hold, LogEntry } from './autoclear-logic.ts'

// Threshold auto-clear: at the end of an interactive main-thread answer turn at or over the threshold,
// write the handoff (compact.tsx's recapNow), then swap the conversation for one holding only that handoff.
// The clear is $.session.load with one user row: the engine's clear swap and the injection in one call,
// so the conversation is never cleared with the handoff missing. It rejects outside the terminal.
// The context % is usage().context.percent, the figure the board row's heartbeat reads; statusline.ts reads none.

// The board's tab; the same cell compact.tsx writes ('clears' joins BoardTab with the board change).
const boardTab = atom({ plugin: 'session', key: 'boardTab' } as const, 'sessions' as BoardTab)

// Module variables survive a /clear (same process) and are lost only on a hot reload.
let running = false
// After a clear: the log entry whose tokensAfter the next answer turn of the new conversation fills.
let pendingAfter: { id: string; session: string } | undefined
let seq = 0

async function readKey<T>($: any, key: string): Promise<T | undefined> {
  try {
    return (await $.store.get(key)) as T | undefined
  } catch {
    return undefined
  }
}

async function writeKey($: any, key: string, value: unknown) {
  try {
    await $.store.set(key, value)
  } catch {}
}

// The log is read-modify-write; turn ends and a running clear write it at once, so one at a time.
let logChain: Promise<unknown> = Promise.resolve()
function logEdit($: any, edit: (list: LogEntry[]) => LogEntry[]): Promise<void> {
  const next = logChain.then(async () => writeKey($, LOG_KEY, edit(asLog(await readKey($, LOG_KEY)))))
  logChain = next.catch(() => {})
  return next
}

const logPatch = ($: any, id: string, patch: Partial<LogEntry>) => logEdit($, list => patchLog(list, id, patch))

const firstLine = (v: unknown) => String(v instanceof Error ? v.message : v).split('\n')[0]!

const rowCount = async ($: any): Promise<number> => {
  const rows = await $.session.messages({ as: 'api' })
  return Array.isArray(rows) ? rows.length : -1
}

// The handoff stays kept under the old session id; the band must not offer a session its own handoff.
async function rekeyRecap($: any, id: string) {
  try {
    const key = recapKey(await $.session.root())
    const kept = await readKey<Recap>($, key)
    if (kept) await writeKey($, key, { ...kept, sessionId: id })
  } catch {}
}

type Reading = { percent: number; tokens: number | undefined; threshold: number; session: string }

async function runClear($: any, r: Reading, entryId: string) {
  const latch = (outcome: string) =>
    writeKey($, HOLD_KEY, { kind: 'latch', session: r.session, threshold: r.threshold, percent: r.percent, outcome } satisfies Hold)
  const say = (text: string) => void $.ui.toast(text, { timeoutMs: 8000 })
  const failed = async (outcome: string) => {
    await logPatch($, entryId, { outcome })
    await latch(outcome)
    say(`auto-clear: ${r.percent}% ≥ ${r.threshold}% → ${outcome}, conversation kept; /auto-clear on retries`)
  }
  try {
    const rows = await rowCount($)
    const h = await recapNow($)
    if ('reason' in h) return await failed(`handoff-failed:${firstLine(h.reason)}`)
    const status = (await $.session.info())?.state?.status
    if ((await rowCount($)) !== rows || status !== 'idle') return await failed('stale')
    let swapped: { id?: string; skip?: string }
    try {
      swapped = await $.session.load({ messages: [{ role: 'user', text: HANDOFF_HEADER + h.text, toolUses: [] }] })
    } catch (err) {
      return await failed(`clear-failed:${firstLine(err)}`)
    }
    if (swapped.skip !== undefined) return await failed(`clear-skipped:${firstLine(swapped.skip)}`)
    const id = String(swapped.id)
    await logPatch($, entryId, { outcome: 'cleared', newSession: id, handoffChars: h.text.length })
    await rekeyRecap($, id)
    pendingAfter = { id: entryId, session: id }
    say(`auto-clear: ${r.percent}% ≥ ${r.threshold}% → handoff kept, context cleared`)
  } catch (err) {
    await failed(`error:${firstLine(err)}`).catch(() => {})
  } finally {
    running = false
  }
}

// Top level: the engine's scan follows `$` only into functions declared at the top of the file.
async function settingsOf($: any, options: PluginOptions) {
  return effectiveSettings(await readKey($, CONFIG_KEY), options)
}

export const register = (on: On, options: PluginOptions) => {
  on('turn.complete', { reason: 'answer' }, async ($, e, next) => {
    const result = await next(e)
    if (e.agentId !== undefined) return result
    const surfaces = ((await $.session.surfaces()) as string[]) ?? []
    if (surfaces.length === 0) return result
    const usage = await $.session.usage().catch(() => undefined)
    const percent = usage?.context?.percent
    if (typeof percent !== 'number') return result
    const t = usage?.context?.tokens
    const tokens = typeof t === 'number' ? t : undefined
    const session = String(await $.session.id())
    const { enabled, threshold } = await settingsOf($, options)
    const now = (await $.clock.now()) as number

    // The first answer turn of a new conversation: its context is the clear's "after".
    if (pendingAfter && pendingAfter.session === session) {
      await logPatch($, pendingAfter.id, { tokensAfter: tokens })
      if (percent >= threshold) {
        await writeKey($, HOLD_KEY, { kind: 'floor', session, threshold, percent: Math.round(percent) } satisfies Hold)
      }
      pendingAfter = undefined
    } else if (pendingAfter) pendingAfter = undefined

    let hold = await readKey<Hold>($, HOLD_KEY)
    if (hold && releaseHold(hold, { percent, threshold, session })) {
      try {
        await $.store.delete(HOLD_KEY)
      } catch {}
      hold = undefined
    }
    const decision = decide({ enabled, agentId: e.agentId, surfaces, running, percent, threshold, session, hold })
    // Claimed with no await after decide, so two turn ends cannot both pass it.
    if (decision === 'clear') running = true
    const id = `${now}-${++seq}`
    const entry: LogEntry = {
      id, ts: now, session, percent: Math.round(percent), threshold, decision,
      outcome: decision === 'clear' ? 'pending' : decision, ...(decision === 'clear' && tokens !== undefined ? { tokensBefore: tokens } : {}),
    }
    await logEdit($, list => appendLog(list, entry))
    if (decision === 'clear') {
      // Off the hook: load and the turn's own hooks reject while this hook is still running.
      void runClear($, { percent: Math.round(percent), tokens, threshold, session }, id)
    }
    return result
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'auto-clear' }, async ($, e) => {
    const p = parseAutoClearArgs(e.args)
    const config = ((await readKey<Record<string, unknown>>($, CONFIG_KEY)) ?? {}) as Record<string, unknown>
    const cur = await settingsOf($, options)
    const save = async (patch: Record<string, unknown>) => {
      try {
        await $.store.set(CONFIG_KEY, { ...config, ...patch })
        return true
      } catch {
        return false
      }
    }
    switch (p.kind) {
      case 'invalid':
        return { text: `auto-clear: not changed: "${p.arg}" is none of status, log, on, off, reset or a number from 5 to 95` }
      case 'on':
      case 'off': {
        if (!(await save({ [ENABLED_FIELD]: p.kind === 'on' }))) return { text: 'auto-clear: not changed: the store refused the write' }
        if (p.kind === 'on') await $.store.delete(HOLD_KEY).catch(() => {})
        return { text: `auto-clear: ${p.kind}, threshold ${cur.threshold}%` }
      }
      case 'reset': {
        try {
          await $.store.delete(CONFIG_KEY)
        } catch {
          return { text: 'auto-clear: not changed: the store refused the write' }
        }
        await $.store.delete(HOLD_KEY).catch(() => {})
        const now = await settingsOf($, options)
        return { text: `auto-clear: ${now.enabled ? 'on' : 'off'}, threshold ${now.threshold}% (from /config, or the defaults)` }
      }
      case 'set':
        if (!(await save({ [THRESHOLD_FIELD]: p.value }))) return { text: 'auto-clear: not changed: the store refused the write' }
        return { text: `auto-clear: threshold ${p.value}%` }
      case 'log': {
        if (((await $.session.surfaces()) as string[]).length > 0) {
          await update($, boardTab, () => 'clears' as never)
          await $.ui.open(BOARD_OPEN)
          return { text: 'Clears opened on the board.' }
        }
        return { text: fmtLog(asLog(await readKey($, LOG_KEY)), (await $.clock.now()) as number) }
      }
      default: {
        const usage = await $.session.usage().catch(() => undefined)
        const list = asLog(await readKey($, LOG_KEY))
        const pct = usage?.context?.percent
        return {
          text: fmtStatus({
            ...cur, sources: settingSources(config, options), percent: typeof pct === 'number' ? Math.round(pct) : undefined, last: list[list.length - 1],
            hold: await readKey<Hold>($, HOLD_KEY), now: (await $.clock.now()) as number,
          }),
        }
      }
    }
  }).catch(($, e, next) => next(e))
}
