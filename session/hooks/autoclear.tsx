import { atom, read, update } from 'claude-code'
import type { On, PluginOptions } from 'claude-code'

import { recapNow } from './compact.tsx'
import { loadDenials } from './guard.tsx'
import { handoffJournal, recapKey } from './recap.ts'
import type { Journal, Recap } from './recap.ts'
import { BOARD_OPEN } from './board.ts'
import type { BoardTab } from './board.ts'
import { discardStop, forgetStop, noteBackground, noteSession, noteSessionEnd, noteStop, runningWork, stopBackground } from './running.ts'
import type { Work } from './running.ts'
import {
  appendLog, asLog, CLAIM_PREFIX, claimKey, claimLive, contextPercent, decide, deferReason, effectiveSettings, ENABLED_FIELD, fmtLog, fmtStatus,
  HANDOFF_HEADER, HOLD_PREFIX, holdKey, HOLDS_MAX, HOLDS_MAX_AGE_MS, LOG_KEY, parseAutoClearArgs, patchLog, releaseHold,
  THRESHOLD_FIELD,
} from './autoclear-logic.ts'
import type { Claim, Hold, LogEntry, Settings } from './autoclear-logic.ts'

// Threshold auto-clear: at the end of an interactive main-thread answer turn at or over the threshold, and with
// nothing still running, write the handoff (compact.tsx's recapNow), then swap the conversation for one holding only
// that handoff. The clear is $.session.load with one user row: the engine's clear swap and the injection in one call,
// so the conversation is never cleared with the handoff missing. It rejects outside the terminal.
// A change of this plugin's /config row reloads the module and ends a run in flight: its entry reads interrupted.
// The context % is context tokens over the compaction window (usage({ breakdown: 'summary' }).context.breakdown.rawMaxTokens,
// the figure /context shows); context.percent (model window) only when that is unreadable. statusline.ts reads none.

// The board's tab; the same cell compact.tsx writes ('clears' joins BoardTab with the board change).
const boardTab = atom({ plugin: 'session', key: 'boardTab' } as const, 'sessions' as BoardTab)

// The handoff as a dim bullet journal above the prompt, until the first prompt submit (or Esc on the terminal).
const handoffBand = atom({ plugin: 'session', key: 'handoff' } as const, null as Journal | null)

// Module variables survive a /clear (same process) and are lost only on a hot reload.
// After a clear: the log entry whose tokensAfter the next answer turn of the new conversation fills.
let pendingAfter: { id: string; session: string } | undefined
let seq = 0

// One reading for the turn end and /auto-clear status; never throws (a sync throw or a rejection reads as unreadable).
async function readContext($: any): Promise<{ percent: number | undefined; tokens: number | undefined }> {
  let ctx = (await Promise.resolve().then(() => $.session.usage({ breakdown: 'summary' })).catch(() => undefined))?.context
  if (typeof ctx?.tokens !== 'number' && typeof ctx?.percent !== 'number') {
    ctx = (await Promise.resolve().then(() => $.session.usage()).catch(() => undefined))?.context
  }
  const t = ctx?.tokens
  return { percent: contextPercent(ctx, ctx?.breakdown?.rawMaxTokens), tokens: typeof t === 'number' ? t : undefined }
}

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

async function dropKey($: any, key: string) {
  try {
    await $.store.delete(key)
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

// A pending entry with no live claim is a run a reload ended.
const closeInterrupted = (list: LogEntry[], session: string) =>
  list.map(e => (e.session === session && e.outcome === 'pending' ? { ...e, outcome: 'interrupted' } : e))

// The store is shared by all sessions: old holds go by age and then by count, dead claims at once.
async function prune($: any, now: number) {
  try {
    const holds: { key: string; ts: number }[] = []
    for (const key of (await $.store.keys()) as string[]) {
      if (key.startsWith(HOLD_PREFIX)) holds.push({ key, ts: ((await $.store.get(key)) as Hold | undefined)?.ts ?? 0 })
      else if (key.startsWith(CLAIM_PREFIX) && !claimLive(await $.store.get(key), now)) await $.store.delete(key)
    }
    holds.sort((a, b) => b.ts - a.ts)
    for (const [i, h] of holds.entries()) if (i >= HOLDS_MAX || now - h.ts > HOLDS_MAX_AGE_MS) await $.store.delete(h.key)
  } catch {}
}

async function keepHold($: any, hold: Hold) {
  const ts = (await $.clock.now()) as number
  await writeKey($, holdKey(hold.session), { ...hold, ts })
  await prune($, ts)
}

const ownsClaim = async ($: any, session: string, owner: string) => (await readKey<Claim>($, claimKey(session)))?.owner === owner

async function releaseClaim($: any, session: string, owner: string) {
  if (await ownsClaim($, session, owner)) await dropKey($, claimKey(session))
}

const firstLine = (v: unknown) => String(v instanceof Error ? v.message : v).split('\n')[0]!

const rowCount = async ($: any): Promise<number> => {
  const rows = await $.session.messages({ as: 'api' })
  return Array.isArray(rows) ? rows.length : -1
}

// The two /config rows as they read now; `options` is what the module was loaded with.
async function rowSettings($: any): Promise<Settings> {
  const rows = (await $.config.list()) as { key: string; value: unknown }[]
  const at = (field: string) => rows.find(r => r.key === `${$.plugin.name}.${field}`)?.value
  return effectiveSettings({ [ENABLED_FIELD]: at(ENABLED_FIELD), [THRESHOLD_FIELD]: at(THRESHOLD_FIELD) })
}

// Writes one row and answers what it reads afterwards. The write reloads the module, so nothing is stored after it.
async function setRow($: any, field: string, value: boolean | number): Promise<string> {
  try {
    const set = await $.config.set({ key: `${$.plugin.name}.${field}`, value })
    if (set.deny !== undefined) return `auto-clear: not changed: ${firstLine(set.deny)}`
  } catch (err) {
    return `auto-clear: not changed: ${firstLine(err)}`
  }
  try {
    const now = await rowSettings($)
    const got = field === ENABLED_FIELD ? now.enabled : now.threshold
    const say = (v: boolean | number) => (typeof v === 'number' ? `${v}%` : v ? 'on' : 'off')
    const text = `auto-clear: ${say(now.enabled)}, threshold ${now.threshold}%`
    return got === value ? text : `${text} (asked for ${say(value)}, /config kept ${say(got)})`
  } catch {
    return 'auto-clear: written, but /config could not be read back'
  }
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

async function runClear($: any, r: Reading, entryId: string, owner: string, overtaken: () => boolean) {
  const say = (text: string) => void $.ui.toast(text, { timeoutMs: 8000 })
  const failed = async (outcome: string) => {
    await logPatch($, entryId, { outcome })
    await keepHold($, { kind: 'latch', session: r.session, threshold: r.threshold, percent: r.percent, outcome })
    say(`auto-clear: ${r.percent}% ≥ ${r.threshold}% → ${outcome}, conversation kept; /auto-clear on retries`)
  }
  // Not a failure: the conversation is kept, nothing is held, the next answer turn decides again.
  const kept = async (outcome: string) => {
    await logPatch($, entryId, { outcome })
    say(`auto-clear: ${r.percent}% ≥ ${r.threshold}% → ${outcome}, conversation kept`)
  }
  try {
    const rows = await rowCount($)
    const h = await recapNow($)
    if ('reason' in h) return await failed(`handoff-failed:${firstLine(h.reason)}`)
    // The fork took a while: ask again what runs, what /config says, and last whether the conversation moved.
    // Background shells are known only from a turn's Stop list, so read the newest one: this turn's, which the
    // check before the fork passed, or a later turn's. The row count alone would miss a replaced conversation
    // that has the same number of rows.
    const work = await runningWork($, { stop: 'last' })
    const why = deferReason(work)
    if (why) return await kept(`deferred:${why}`)
    if (!(await rowSettings($)).enabled) return await kept('off-during-run')
    if (!(await ownsClaim($, r.session, owner))) return await kept('interrupted')
    const stale = async () => {
      const status = (await $.session.info())?.state?.status
      const moved = String(await $.session.id()) !== r.session || (await rowCount($)) !== rows
      // A rewind and a new turn can end on the same row count; a main turn that ended meanwhile says so.
      return moved || overtaken() || status !== 'idle'
    }
    if (await stale()) return await kept('stale')
    // No Stop was ever raised: the background tasks the recorder noted are stopped before the swap.
    const stopped: string[] = []
    let stoppedWork: Work[] = []
    if (work.stoppable?.length) {
      const s = await stopBackground($, work.stoppable)
      stoppedWork = s.stopped
      stopped.push(...stoppedWork.map(w => w.id))
      if (s.failed) {
        await logPatch($, entryId, { stopped })
        return await kept(`deferred:stop-failed:${s.failed.work.kind} ${s.failed.work.id}`)
      }
      if (await stale()) {
        await logPatch($, entryId, { stopped })
        return await kept('stale')
      }
    }
    const list = stoppedWork.length
      ? `Stopped before this clear:\n${stoppedWork.map(w => `- ${w.kind} ${w.id}: ${w.label}`).join('\n')}\n\n`
      : ''
    let swapped: { id?: string; skip?: string }
    try {
      swapped = await $.session.load({ messages: [{ role: 'user', text: HANDOFF_HEADER + list + h.text, toolUses: [] }] })
    } catch (err) {
      return await failed(`clear-failed:${firstLine(err)}`)
    }
    if (swapped.skip !== undefined) return await failed(`clear-skipped:${firstLine(swapped.skip)}`)
    const id = String(swapped.id)
    await logPatch($, entryId, { outcome: 'cleared', newSession: id, handoffChars: h.text.length, ...(stopped.length ? { stopped } : {}) })
    await noteSession($, id, r.session)
    // the swap empties plugin state; a denials pane left open reads the store again
    await loadDenials($)
    await rekeyRecap($, id)
    // after the load: the swap empties plugin state; interactive only
    try {
      if ((((await $.session.surfaces()) as string[]) ?? []).length > 0) await update($, handoffBand, () => handoffJournal(h.text))
    } catch {}
    pendingAfter = { id: entryId, session: id }
    say(`auto-clear: ${r.percent}% ≥ ${r.threshold}% → handoff kept, context cleared`)
  } catch (err) {
    await failed(`error:${firstLine(err)}`).catch(() => {})
  } finally {
    await releaseClaim($, r.session, owner)
  }
}

async function dismiss($: any) {
  if (await read($, handoffBand)) await update($, handoffBand, () => null)
}

export const register = (on: On, options: PluginOptions) => {
  // A new copy of the module has seen no Stop yet.
  forgetStop()
  // Two turn ends in this copy of the module; the stored claim covers the copy a reload left behind.
  let running = false
  // While one turn end reads the Stop snapshot, another must not discard it.
  let gathering = false
  // A main turn ended while a run was in flight: the handoff may not cover the conversation any more.
  let overtaken = false

  // Fires before turn.complete on a main turn: its background_tasks are what still runs.
  on('classic.Stop', async ($, e, next) => {
    noteStop(e as never)
    return next(e)
  }).catch(($, e, next) => next(e))

  // Background launches, noted from the call's result: what a host that raises no Stop leaves to stop before a clear.
  on('tool.call', { tool: ['Bash', 'Agent', 'Monitor', 'Workflow'] }, async ($, e, next) => {
    const result = await next(e)
    await noteBackground($, e, result)
    return result
  }).catch(($, e, next) => next(e))

  // every reason; the matcher is here because mod.tsx holds the one unmatched session.end
  on('session.end', { reason: /./ }, async ($, e, next) => {
    if (e.reason === 'clear') await noteSessionEnd($, e.sessionId, e.reason)
    // No run in this copy of the module: a pending entry of the ending session is a run a reload ended, and no
    // later turn end of that session will close it. A run still here writes its own outcome.
    if (!running && asLog(await readKey($, LOG_KEY)).some(l => l.session === e.sessionId && l.outcome === 'pending'))
      await logEdit($, list => closeInterrupted(list, e.sessionId))
    return next(e)
  }).catch(($, e, next) => next(e))

  // A turn that ends any other way decides nothing; its snapshot must not serve a later turn.
  on('turn.complete', { reason: /^(?!answer$)/ }, async ($, e, next) => {
    if (e.agentId === undefined && running) overtaken = true
    const result = await next(e)
    if (e.agentId !== undefined) return result
    if (!gathering) discardStop()
    if ((((await $.session.surfaces()) as string[]) ?? []).length > 0) await noteSession($, String(await $.session.id()))
    return result
  }).catch(($, e, next) => next(e))

  on('turn.complete', { reason: 'answer' }, async ($, e, next) => {
    if (e.agentId === undefined && running) overtaken = true
    const result = await next(e)
    if (e.agentId !== undefined) return result
    // this turn end holds `running` until a run takes it over; any other way out gives it back
    let holding = false
    try {
      const surfaces = ((await $.session.surfaces()) as string[]) ?? []
      if (surfaces.length === 0) return result
      const session = String(await $.session.id())
      await noteSession($, session)
      const { percent, tokens } = await readContext($)
      if (typeof percent !== 'number') return result
      const { enabled, threshold } = effectiveSettings(options)
      const now = (await $.clock.now()) as number

      // The first answer turn of a new conversation: its context is the clear's "after".
      if (pendingAfter && pendingAfter.session === session) {
        await logPatch($, pendingAfter.id, { tokensAfter: tokens })
        if (percent >= threshold) await keepHold($, { kind: 'floor', session, threshold, percent: Math.round(percent) })
        pendingAfter = undefined
      } else if (pendingAfter) pendingAfter = undefined

      let hold = await readKey<Hold>($, holdKey(session))
      if (hold && releaseHold(hold, { percent, threshold, session })) {
        await dropKey($, holdKey(session))
        hold = undefined
      }
      const live = claimLive(await readKey<Claim>($, claimKey(session)), now)
      const orphaned = !running && !live
      let decision = decide({ enabled, agentId: e.agentId, surfaces, running: running || live, percent, threshold, session, hold })
      const clear = decision === 'clear'
      // Claimed with no await after decide, so two turn ends cannot both pass it.
      if (clear) {
        running = holding = true
        overtaken = false
        gathering = true
        let why: string | undefined
        try {
          why = deferReason(await runningWork($))
        } finally {
          gathering = false
        }
        if (why) {
          decision = `deferred:${why}`
          running = holding = false
        }
      }
      const id = `${now}-${++seq}`
      const entry: LogEntry = {
        id, ts: now, session, percent: Math.round(percent), threshold, decision,
        outcome: decision === 'clear' ? 'pending' : decision, ...(decision === 'clear' && tokens !== undefined ? { tokensBefore: tokens } : {}),
      }
      const owner = `${id}-${Math.random().toString(36).slice(2, 8)}`
      if (decision === 'clear') await writeKey($, claimKey(session), { owner, ts: now } satisfies Claim)
      await logEdit($, list => appendLog(orphaned ? closeInterrupted(list, session) : list, entry))
      if (decision === 'clear') {
        // Off the hook: load and the turn's own hooks reject while this hook is still running.
        void runClear($, { percent: Math.round(percent), tokens, threshold, session }, id, owner, () => overtaken).finally(() => {
          running = false
        })
        holding = false
      }
      return result
    } finally {
      if (holding) running = false
      // A snapshot serves one turn, read or not.
      if (!gathering) discardStop()
    }
  }).catch(($, e, next) => next(e))

  // The first prompt submit ends the band; it never changes the prompt. The matcher is here because memo.tsx holds
  // this module's one unmatched prompt.submit (a second one is refused at load); wait is a boolean, so it hears every submit.
  on('prompt.submit', { wait: [true, false] }, async ($, e, next) => {
    await dismiss($)
    return next(e)
  }).catch(($, e, next) => next(e))

  // Esc on the terminal prompt ends it too; the key goes on unchanged.
  on('ui.key', { component: 'Prompt', key: 'escape' }, async ($, e, next) => {
    await dismiss($)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const j = await read($, handoffBand)
    if (!j || e.props.hasSurvey) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        <Text dimColor wrap="truncate-end">{j.goal ? `handoff: ${j.goal}` : 'handoff'}</Text>
        {j.lines.map((l, i) => (
          <Text key={i} dimColor wrap="truncate-end">{`${l.mark} ${l.text}`}</Text>
        ))}
        {j.lines.length === 0 && <Text dimColor wrap="truncate-end">/last-recap shows the handoff</Text>}
        {j.more > 0 && <Text dimColor wrap="truncate-end">{`… ${j.more} more · /last-recap`}</Text>}
        {await next(e)}
      </Box>
    )
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'auto-clear' }, async ($, e) => {
    const p = parseAutoClearArgs(e.args)
    switch (p.kind) {
      case 'invalid':
        return { text: `auto-clear: not changed: "${p.arg}" is none of status, log, on, off or a number from 5 to 95` }
      case 'on':
      case 'off':
      case 'set': {
        // Every store write first: the config write reloads the module.
        const session = String(await $.session.id())
        await noteSession($, session)
        if (p.kind === 'on') await dropKey($, holdKey(session))
        return { text: p.kind === 'set' ? await setRow($, THRESHOLD_FIELD, p.value) : await setRow($, ENABLED_FIELD, p.kind === 'on') }
      }
      case 'log': {
        if (((await $.session.surfaces()) as string[]).length > 0) {
          await update($, boardTab, () => 'clears' as never)
          await $.ui.open(BOARD_OPEN)
          return { text: 'Clears opened on the board.' }
        }
        return { text: fmtLog(asLog(await readKey($, LOG_KEY)), (await $.clock.now()) as number) }
      }
      default: {
        const { percent: pct } = await readContext($)
        const list = asLog(await readKey($, LOG_KEY))
        return {
          text: fmtStatus({
            ...effectiveSettings(options), percent: typeof pct === 'number' ? Math.round(pct) : undefined, last: list[list.length - 1],
            hold: await readKey<Hold>($, holdKey(String(await $.session.id()))), now: (await $.clock.now()) as number,
          }),
        }
      }
    }
  }).catch(($, e, next) => next(e))
}
