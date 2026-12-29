import { test, expect } from 'claude-code/testing'

import {
  DEFAULT_THRESHOLD, ENABLED_FIELD, HANDOFF_HEADER, LOG_CAP, LOG_SHOWN, THRESHOLD_FIELD,
  appendLog, asLog, decide, effectiveSettings, fmtLog, fmtStatus, parseAutoClearArgs, patchLog, releaseHold,
  CLAIM_TTL_MS, claimKey, claimLive, contextPercent, deferReason, holdKey,
} from './autoclear-logic.ts'
import type { Hold, LogEntry } from './autoclear-logic.ts'

const base = { enabled: true, surfaces: ['terminal'], running: false, percent: 40, threshold: 30, session: 's1' }
const L = (n: number, extra: Partial<LogEntry> = {}): LogEntry => ({
  id: `e${n}`, ts: n * 1000, session: 's1', percent: 40, threshold: 30, decision: 'clear', outcome: 'cleared', ...extra,
})

test('decide: clear at or over the threshold, below under it', () => {
  expect(decide(base)).toBe('clear')
  expect(decide({ ...base, percent: 30 })).toBe('clear')
  expect(decide({ ...base, percent: 29 })).toBe('below')
})

test('decide: skipped:agent, skipped:headless, skipped:surface, skipped:off, skipped:running in that order', () => {
  expect(decide({ ...base, agentId: 'a1', surfaces: [], enabled: false, running: true })).toBe('skipped:agent')
  expect(decide({ ...base, surfaces: [], enabled: false, running: true })).toBe('skipped:headless')
  expect(decide({ ...base, surfaces: ['desktop', 'mobile'], enabled: false, running: true })).toBe('skipped:surface')
  expect(decide({ ...base, enabled: false, running: true })).toBe('skipped:off')
  expect(decide({ ...base, running: true })).toBe('skipped:running')
})

test('decide: surface list with terminal among others still clears', () => {
  expect(decide({ ...base, surfaces: ['mobile', 'terminal'] })).toBe('clear')
})

const floor: Hold = { kind: 'floor', session: 's1', threshold: 30, percent: 35 }
const latch: Hold = { kind: 'latch', session: 's1', threshold: 30, percent: 40, outcome: 'clear-failed:nope' }

test('decide: a hold not released gives skipped:floor or skipped:latched, before below/clear', () => {
  expect(decide({ ...base, hold: floor })).toBe('skipped:floor')
  expect(decide({ ...base, hold: latch })).toBe('skipped:latched')
  expect(decide({ ...base, hold: latch, running: true })).toBe('skipped:running')
})

test('decide: a released hold decides as normal', () => {
  expect(decide({ ...base, hold: latch, percent: 10 })).toBe('below')
  expect(decide({ ...base, hold: latch, threshold: 20 })).toBe('clear')
  expect(decide({ ...base, hold: floor, session: 's2' })).toBe('clear')
})

test('releaseHold: (a) a reading below the hold threshold', () => {
  expect(releaseHold(floor, { percent: 29, threshold: 30, session: 's1' })).toBe(true)
})
test('releaseHold: (b) the threshold changed', () => {
  expect(releaseHold(floor, { percent: 40, threshold: 50, session: 's1' })).toBe(true)
})
test('releaseHold: (c) the session changed', () => {
  expect(releaseHold(latch, { percent: 40, threshold: 30, session: 's2' })).toBe(true)
})
test('releaseHold: (d) /auto-clear on', () => {
  expect(releaseHold(latch, { percent: 40, threshold: 30, session: 's1', explicitOn: true })).toBe(true)
})
test('releaseHold: still held (same session, same threshold, reading at or over)', () => {
  expect(releaseHold(floor, { percent: 30, threshold: 30, session: 's1' })).toBe(false)
  expect(releaseHold(latch, { percent: 60, threshold: 30, session: 's1', explicitOn: false })).toBe(false)
})

test('effectiveSettings: the /config options, then the defaults', () => {
  expect(effectiveSettings({ [ENABLED_FIELD]: true, [THRESHOLD_FIELD]: 70 })).toEqual({ enabled: true, threshold: 70 })
  expect(effectiveSettings(undefined)).toEqual({ enabled: false, threshold: DEFAULT_THRESHOLD })
})

test('effectiveSettings: /config options as typed values or strings', () => {
  expect(effectiveSettings({ [ENABLED_FIELD]: 'true', [THRESHOLD_FIELD]: '25' })).toEqual({ enabled: true, threshold: 25 })
  expect(effectiveSettings({ [ENABLED_FIELD]: 'false', [THRESHOLD_FIELD]: '2' })).toEqual({ enabled: false, threshold: DEFAULT_THRESHOLD })
})

test('effectiveSettings: an invalid value is not clamped, it falls to the default', () => {
  expect(effectiveSettings({ [THRESHOLD_FIELD]: 99 }).threshold).toBe(DEFAULT_THRESHOLD)
  expect(effectiveSettings({ [ENABLED_FIELD]: 'yes' })).toEqual({ enabled: false, threshold: DEFAULT_THRESHOLD })
  expect(effectiveSettings(null)).toEqual({ enabled: false, threshold: DEFAULT_THRESHOLD })
})

const W = (kind: string) => ({ kind, id: kind, label: kind })

test('deferReason: nothing running and nothing unknown is undefined, idle teammates do not count', () => {
  expect(deferReason({ items: [], idle: [W('idle teammate')], unknown: [] })).toBeUndefined()
})

test('deferReason: running work counted by kind', () => {
  expect(deferReason({ items: [W('subagent'), W('shell')], idle: [], unknown: [] })).toBe('1 subagent, 1 shell')
  expect(deferReason({ items: [W('teams task'), W('teams task'), W('monitor')], idle: [], unknown: [] })).toBe('2 teams tasks, 1 monitor')
})

test('deferReason: what is unknown is named', () => {
  expect(deferReason({ items: [], idle: [], unknown: ['background tasks'] })).toBe('unknown background tasks')
  expect(deferReason({ items: [W('shell')], idle: [], unknown: ['agent list', 'teams tasks'] })).toBe('1 shell, unknown agent list, teams tasks')
})

test('claimLive: a claim lives for CLAIM_TTL_MS and no longer; junk is no claim', () => {
  const claim = { owner: 'o', ts: 1000 }
  expect(claimLive(claim, 1000 + CLAIM_TTL_MS - 1)).toBe(true)
  expect(claimLive(claim, 1000 + CLAIM_TTL_MS)).toBe(false)
  expect(claimLive(undefined, 1000)).toBe(false)
  // longer than any recap fork seen: at least five minutes
  expect(CLAIM_TTL_MS).toBeGreaterThanOrEqual(5 * 60_000)
})

test('holdKey and claimKey are per session', () => {
  expect(holdKey('a')).not.toBe(holdKey('b'))
  expect(claimKey('a')).not.toBe(claimKey('b'))
})

test('a deferral is written once in the log and the status, not as "x → x"', () => {
  const e = L(1, { decision: 'deferred:1 shell', outcome: 'deferred:1 shell' })
  expect(fmtLog([e], 1000)).toBe('0s ago  40% vs 30%  deferred:1 shell')
  expect(fmtStatus({ enabled: true, threshold: 30, now: 1000, last: e })).toContain('40%, deferred:1 shell')
  expect(fmtStatus({ enabled: true, threshold: 30, now: 1000, last: e })).not.toContain('→')
})

test('parseAutoClearArgs: numbers, with and without %', () => {
  expect(parseAutoClearArgs('60')).toEqual({ kind: 'set', value: 60 })
  expect(parseAutoClearArgs(' 60% ')).toEqual({ kind: 'set', value: 60 })
  expect(parseAutoClearArgs('5')).toEqual({ kind: 'set', value: 5 })
  expect(parseAutoClearArgs('95')).toEqual({ kind: 'set', value: 95 })
})

test('parseAutoClearArgs: words', () => {
  expect(parseAutoClearArgs('status')).toEqual({ kind: 'status' })
  expect(parseAutoClearArgs('')).toEqual({ kind: 'status' })
  expect(parseAutoClearArgs(undefined)).toEqual({ kind: 'status' })
  expect(parseAutoClearArgs('log')).toEqual({ kind: 'log' })
  expect(parseAutoClearArgs('on')).toEqual({ kind: 'on' })
  expect(parseAutoClearArgs('OFF')).toEqual({ kind: 'off' })
})

test('parseAutoClearArgs: reset is gone', () => {
  expect(parseAutoClearArgs('reset')).toEqual({ kind: 'invalid', arg: 'reset' })
})

test('parseAutoClearArgs: abc, 4 and 96 are invalid', () => {
  expect(parseAutoClearArgs('abc')).toEqual({ kind: 'invalid', arg: 'abc' })
  expect(parseAutoClearArgs('4')).toEqual({ kind: 'invalid', arg: '4' })
  expect(parseAutoClearArgs('96')).toEqual({ kind: 'invalid', arg: '96' })
})

test('appendLog keeps the newest 50', () => {
  let list: LogEntry[] = []
  for (let i = 0; i < LOG_CAP + 5; i++) list = appendLog(list, L(i))
  expect(list).toHaveLength(LOG_CAP)
  expect(list[0].id).toBe('e5')
  expect(list[LOG_CAP - 1].id).toBe(`e${LOG_CAP + 4}`)
})

test('patchLog updates by id only', () => {
  const list = patchLog([L(1), L(2)], 'e2', { tokensAfter: 99 })
  expect(list[0].tokensAfter).toBeUndefined()
  expect(list[1].tokensAfter).toBe(99)
  expect(patchLog([L(1)], 'zz', { tokensAfter: 1 })).toEqual([L(1)])
})

test('asLog drops junk', () => {
  expect(asLog(undefined)).toEqual([])
  expect(asLog('x')).toEqual([])
  expect(asLog([null, 3, { id: 1 }, L(1)])).toEqual([L(1)])
})

test('fmtLog: newest first, capped at LOG_SHOWN, ctx before → after, ? when after is missing', () => {
  const out = fmtLog([L(1, { tokensBefore: 300, tokensAfter: 20 }), L(2, { tokensBefore: 341200 })], 62_000).split('\n')
  expect(out[0]).toBe('1m ago  40% vs 30%  clear → cleared  ctx 341200 → ?')
  expect(out[1]).toBe('1m ago  40% vs 30%  clear → cleared  ctx 300 → 20')
  const many = Array.from({ length: LOG_SHOWN + 4 }, (_, i) => L(i))
  expect(fmtLog(many, 100_000).split('\n')).toHaveLength(LOG_SHOWN)
  expect(fmtLog([], 0)).toContain('no checks')
})

test('fmtLog: an entry without tokens has no ctx part', () => {
  expect(fmtLog([L(1, { decision: 'below', outcome: 'below', percent: 10 })], 1000)).toBe('0s ago  10% vs 30%  below')
})

test('fmtStatus shows on/off, threshold, current %, last check', () => {
  const t = fmtStatus({ enabled: false, threshold: 30, percent: 12, last: L(1), now: 61_000 })
  expect(t).toContain('off, threshold 30%')
  expect(t).toContain('context: 12%')
  expect(t).toContain('last check: 1m ago')
  expect(fmtStatus({ enabled: true, threshold: 30, now: 0 })).toContain('last check: none')
})

test('fmtStatus: held by floor and held after <outcome>', () => {
  expect(fmtStatus({ enabled: true, threshold: 30, now: 0, hold: floor })).toContain('held by floor (35% ≥ 30%)')
  const t = fmtStatus({ enabled: true, threshold: 30, now: 0, hold: latch })
  expect(t).toContain('held after clear-failed:nope')
  expect(t).toContain('/auto-clear on')
})

const ctx = { window: 1_000_000, tokens: 112_000, percent: 11.2 }

test('contextPercent: tokens over the compaction window, and decide clears at 25', () => {
  expect(contextPercent(ctx, 400_000)).toBe(28)
  expect(decide({ ...base, percent: 28, threshold: 25 })).toBe('clear')
})

test('contextPercent: an unreadable rawMaxTokens falls back to context.percent', () => {
  for (const raw of [undefined, 0, NaN, '400000', -400_000]) expect(contextPercent(ctx, raw)).toBe(11.2)
})

test('contextPercent: tokens unreadable falls back; both unreadable is undefined', () => {
  expect(contextPercent({ percent: 11.2 }, 400_000)).toBe(11.2)
  expect(contextPercent({ tokens: '112000', percent: 11.2 }, 400_000)).toBe(11.2)
  expect(contextPercent({}, 400_000)).toBeUndefined()
  expect(contextPercent(undefined, undefined)).toBeUndefined()
})

test('releaseHold: a hold from the old basis is judged by hold.threshold, not hold.percent', () => {
  const old: Hold = { kind: 'latch', session: 's1', threshold: 25, percent: 30 }
  expect(releaseHold(old, { percent: 28, threshold: 25, session: 's1' })).toBe(false)
  expect(releaseHold(old, { percent: 20, threshold: 25, session: 's1' })).toBe(true)
})

test('HANDOFF_HEADER is a non-empty prefix', () => {
  expect(HANDOFF_HEADER.length).toBeGreaterThan(10)
})
