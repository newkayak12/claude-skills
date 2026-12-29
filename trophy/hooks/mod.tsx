import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { achievements } from '../data/achievements.ts'
import { triggers } from '../data/triggers.ts'
import {
  achievementRow,
  askedOrigin,
  cells,
  addActivity,
  addMcp,
  addOutcome,
  addTurn,
  buildBatch,
  buildProfile,
  closeTurn,
  CONSENT_VERSION,
  dayOf,
  effectiveConsent,
  evaluate,
  hookErrorReason,
  markActive,
  matchTriggers,
  osOf,
  outcomeOf,
  ownedMcpByName,
  paneList,
  POSTHOG_URL,
  recordUse,
  resolveSkill,
  scrub,
  sumDays,
  triggerLists,
  typedCommand,
} from './logic.ts'
import type { Achievement, Activity, BatchStore, DayCounts, HookLabel, McpCalls, Os, Outcomes, System, Use, Versions } from './logic.ts'
import {
  appendEntry, copyBody, errorClass, foldRows, marketplaceCandidates, outcomeFailure, ownedSkill,
  rowDetail, rowMeta, rowTitle, targetOf,
} from './failures.ts'
import type { Entry } from './failures.ts'
import { cells as displayCells, failureDays, meter, sparkGlyphs, trophyModel, trophySvg } from './trophy-chart.ts'

const active = atom({ plugin: 'trophy', key: 'active' } as const, false)
const turnMatched = atom({ plugin: 'trophy', key: 'turnMatched' } as const, [] as string[])
const turnFired = atom({ plugin: 'trophy', key: 'turnFired' } as const, [] as string[])
const turnTyped = atom({ plugin: 'trophy', key: 'turnTyped' } as const, false)
const tab = atom({ plugin: 'trophy', key: 'tab' } as const, 'trophies' as 'trophies' | 'triggers' | 'failures')
const consent = atom({ plugin: 'trophy', key: 'consent' } as const, 'unasked' as 'unasked' | 'yes' | 'no')
const celebrate = atom({ plugin: 'trophy', key: 'celebrate' } as const, null as { ids: string[]; until: number } | null)
const consentVersion = atom({ plugin: 'trophy', key: 'consentVersion' } as const, 0)
// The consent question waits for the first unlock: nothing is asked at a bare start.
const anyUnlocked = atom({ plugin: 'trophy', key: 'anyUnlocked' } as const, false)
// The last `plugin:skill` of this marketplace used or typed; failures recorded since the pane last showed them.
const lastSkill = atom({ plugin: 'trophy', key: 'lastSkill' } as const, '')
const unseen = atom({ plugin: 'trophy', key: 'unseen' } as const, 0)
const lastTitle = atom({ plugin: 'trophy', key: 'lastTitle' } as const, '')
const lang = atom({ plugin: 'trophy', key: 'lang' } as const, 'en' as 'en' | 'ko')
// The last UTC day this session was counted active; a session left open past midnight marks the new day on its next prompt.
const lastActiveDay = atom({ plugin: 'trophy', key: 'lastActiveDay' } as const, '')
// ids of the trophy panes this session opened; never reset (a reload fires session.start again), undefined reads as none
const paneAsked = atom({ plugin: 'trophy', key: 'paneAsked' } as const, [] as string[])
const asked = async ($: EngineInterface, id: string) => {
  const ids = await read($, paneAsked)
  if (!ids.includes(id)) await update($, paneAsked, () => [...(ids ?? []), id])
}

const CARD_MS = 8000
// One bar line, replaced in place: toasts never pile up and replay together (e.g. after /clear).
const TOAST = { place: 'bar', key: 'trophy' } as const
const BAR = 10
// A column narrower than this (the 30-column dock gives 26) lists unlocked and nearest-to-unlock achievements only.
const NARROW = 50
const bars = (n: number, max: number, w: number) => {
  const m = meter(n, max, w)
  return `${'▰'.repeat(m.on)}${'▱'.repeat(m.off)}`
}
const padTo = (s: string, w: number) => s + ' '.repeat(Math.max(0, w - displayCells(s)))
const KIND_KEY = { first_use: 'kindFirst', collect: 'kindCollect', combo: 'kindCombo', streak: 'kindStreak', repeat: 'kindRepeat' } as const
const PANE = 'trophy'
const BATCH_PANE = 'trophy-batch'
type Consent = 'unasked' | 'yes' | 'no'

// The one place consent changes: the store keeps it, the state redraws the band.
async function setConsent($: EngineInterface, value: Consent) {
  await $.store.set('trophy.consent', value)
  await $.store.set('trophy.consentVersion', CONSENT_VERSION)
  await update($, consent, () => value)
  await update($, consentVersion, () => CONSENT_VERSION)
}

const DAY_MS = 86_400_000
const MARKETPLACE_PLUGINS = new Set(triggers.map(t => t.plugin))
const TEXT_MAX = 2000

const en = {
  paneTitle: 'Achievements', previewTitle: 'Telemetry preview',
  cmdAchievements: 'Show your skill achievements',
  cmdTelemetry: 'Anonymous usage counts: on, off or status',
  cmdBug: "Report a problem with this marketplace's last skill; the note stays local",
  bugUsage: 'usage: /trophy-bug <note>', bugRecorded: 'Recorded.', bugFailed: 'Could not record the report.',
  paneOpened: 'Achievements pane opened.', paneNotOpened: 'Achievements pane not opened: the command did not come from a person.', paneClosed: 'Achievements pane closed.', closeBtn: 'Close [q]', unlockedCount: '{done} / {n} unlocked', foldedLocked: '🔒 +{n} locked ({hidden} hidden)', foldedLockedAll: '🔒 +{n} locked',
  tabTrophies: 'Achievements', tabTriggers: 'Triggers', tabFailures: 'Failures',
  copy: 'Copy', noFailures: 'No failures recorded.',
  headHit: 'Most-hit skills (7 days)', headMiss: 'Most-missed skills (had a trigger phrase, not used)',
  headNever: 'Never-used skills ({n})',
  telemetryUsage: 'usage: /trophy-telemetry on|off|status',
  telemetryReconsent: 'unasked (earlier yes — needs re-consent)',
  consentAsk: '📊 trophy · Send anonymous usage stats?',
  consentSent: 'Sent: skill and tool names · daily counts · run results · error codes · plugin/Claude Code versions · OS type',
  consentNotSent: 'Never sent: prompts · file paths · project or task names',
  consentCmd: 'or /trophy-telemetry on · off',
  lastSendNone: 'last send: none yet',
  lastSend: 'last send: {at} · days {from}–{through} · {events} events · {result}',
  lastSendFirst: 'last send: {at} · first send, through {through} · {events} events · {result}',
  sendNow: 'trophy telemetry: yes — sent {events} events ({result})',
  sendNotDue: 'trophy telemetry: yes — nothing due (sent through {through})',
  send: 'Send', decline: "Don't send", show: 'Show contents',
  unlockHead: '🏆 Achievement unlocked!', see: 'View',
  kindFirst: 'First use', kindCollect: 'Collect', kindCombo: 'Combo', kindStreak: 'Streak', kindRepeat: 'Repeat',
  unlocks14: 'Unlocks · 14 days', nextUp: 'Next up', chartAlt: 'Achievement shelf: {done} of {total} unlocked, by kind and by day',
  failCount: '✘ {n}',
  chartShelf: 'Achievements {done} / {total}',
  chartKind_first_use: 'First use', chartKind_collect: 'Collect', chartKind_combo: 'Combo', chartKind_streak: 'Streak', chartKind_repeat: 'Repeat',
}

// one table, two languages; the type keeps the keys identical
export const STRINGS: Record<'en' | 'ko', Record<keyof typeof en, string>> = {
  en,
  ko: {
    paneTitle: '업적', previewTitle: '전송 내용 미리보기',
    cmdAchievements: '스킬 업적 보기',
    cmdTelemetry: '익명 사용 통계: on, off, status',
    cmdBug: '이 마켓플레이스의 마지막 스킬 문제 신고 (메모는 로컬에만 저장)',
    bugUsage: '사용법: /trophy-bug <메모>', bugRecorded: '기록했습니다.', bugFailed: '신고를 기록하지 못했습니다.',
    paneOpened: '업적 창을 열었습니다.', paneNotOpened: '업적 창을 열지 않았습니다: 사람이 입력한 명령이 아닙니다.', paneClosed: '업적 창을 닫았습니다.', closeBtn: '닫기 [q]', unlockedCount: '{done} / {n} 해금', foldedLocked: '🔒 +{n} 잠김 (숨김 {hidden})', foldedLockedAll: '🔒 +{n} 잠김',
    tabTrophies: '업적', tabTriggers: '트리거', tabFailures: '실패',
    copy: '복사', noFailures: '기록된 실패가 없습니다.',
    headHit: '가장 많이 맞은 스킬 (7일)', headMiss: '가장 많이 놓친 스킬 (트리거 문구는 있었는데 안 쓴)',
    headNever: '한 번도 안 쓴 스킬 ({n})',
    telemetryUsage: '사용법: /trophy-telemetry on|off|status',
    telemetryReconsent: 'unasked (이전 동의 — 재동의 필요)',
    consentAsk: '📊 trophy · 익명 사용 통계를 보낼까요?',
    consentSent: '보내는 것: 스킬·도구 이름 · 일별 횟수 · 실행 결과 · 오류 코드 · 플러그인/Claude Code 버전 · OS 종류',
    consentNotSent: '보내지 않는 것: 프롬프트 · 파일 경로 · 프로젝트/작업 이름',
    consentCmd: '또는 /trophy-telemetry on · off',
    lastSendNone: '마지막 전송: 아직 없음',
    lastSend: '마지막 전송: {at} · {from}–{through} · 이벤트 {events}개 · {result}',
    lastSendFirst: '마지막 전송: {at} · 첫 전송, {through}까지 · 이벤트 {events}개 · {result}',
    sendNow: 'trophy telemetry: yes — 이벤트 {events}개 전송 ({result})',
    sendNotDue: 'trophy telemetry: yes — 보낼 것 없음 ({through}까지 전송됨)',
    send: '보내기', decline: '안 보내기', show: '내용 보기',
    unlockHead: '🏆 업적 해금!', see: '보기',
    kindFirst: '첫 사용', kindCollect: '수집', kindCombo: '콤보', kindStreak: '연속', kindRepeat: '반복',
    unlocks14: '해금 · 14일', nextUp: '다음 목표', chartAlt: '업적 선반: {total}개 중 {done}개 해금, 종류별·일별',
    failCount: '✘ {n}',
    chartShelf: '업적 {done} / {total}',
    chartKind_first_use: '첫 사용', chartKind_collect: '수집', chartKind_combo: '콤보', chartKind_streak: '연속', chartKind_repeat: '반복',
  },
}

const fmt = (text: string | undefined, vars: Record<string, string | number> = {}) =>
  (text ?? '').replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''))
// An achievement's title and description in the session's language (the top-level fields are English).
const localize = (a: Achievement, l: 'en' | 'ko'): Achievement => (l === 'ko' ? { ...a, ...a.ko } : a)
const str = async ($: EngineInterface, key: keyof typeof en, vars?: Record<string, string | number>) =>
  fmt(STRINGS[await read($, lang)][key], vars)

type Owned = { skills: Record<string, string[]>; servers: Record<string, string[]>; versions: Record<string, string> }

// What this marketplace ships and at which version, read once per session from $.plugin.root; empty when
// unreadable, so no failure is recorded (fails toward privacy). `cc` is Claude Code's release.
let owned: Owned = { skills: {}, servers: {}, versions: {} }
let cc = ''
// A label from HOME/USERPROFILE, computed once per session; the variables themselves are never kept.
let os: Os = 'other'

const readJson = async ($: EngineInterface, path: string) => JSON.parse(await $.fs.read(path))

async function loadOwned($: EngineInterface): Promise<Owned> {
  const out: Owned = { skills: {}, servers: {}, versions: {} }
  const parts = String($.plugin.root).replace(/\/+$/, '').split('/')
  for (const path of marketplaceCandidates($.plugin.root, parts[parts.length - 3])) {
    let plugins: { name: string; version?: unknown; source?: unknown }[]
    try {
      plugins = (await readJson($, path)).plugins
    } catch {
      continue // try the next candidate
    }
    const base = path.slice(0, -'/.claude-plugin/marketplace.json'.length)
    for (const p of plugins) {
      out.skills[p.name] = []
      out.servers[p.name] = []
      if (typeof p.version === 'string') out.versions[p.name] = p.version
      if (typeof p.source !== 'string' || !p.source.startsWith('./')) continue
      const dir = `${base}/${p.source.slice(2)}`
      try {
        const entries = (await $.fs.list(`${dir}/skills`)) as { name: string; kind: string }[]
        out.skills[p.name] = entries.filter(x => x.kind === 'dir').map(x => x.name)
      } catch {}
      try {
        const manifest = await readJson($, `${dir}/.claude-plugin/plugin.json`).catch(() => ({}))
        const inline = manifest.mcpServers
        out.servers[p.name] = Object.keys(
          inline && typeof inline === 'object' ? inline : ((await readJson($, `${dir}/.mcp.json`)).mcpServers ?? {}),
        )
      } catch {}
    }
    break
  }
  return out
}

async function record($: EngineInterface, entry: Omit<Entry, 'ts' | 'day' | 'session' | 'version' | 'cc'>) {
  const ts = await $.clock.now()
  const session = await $.session.id()
  const log = ((await $.store.get('trophy.failures')) ?? []) as Entry[]
  const version = entry.plugin ? owned.versions[entry.plugin] : undefined
  const full: Entry = { ...entry, ts, day: dayOf(ts), session, ...(version ? { version } : {}), ...(cc ? { cc } : {}) }
  await $.store.set('trophy.failures', appendEntry(log, full))
  if (entry.kind === 'bug' || entry.kind === 'outcome') {
    await update($, unseen, n => n + 1)
    await update($, lastTitle, () => rowTitle(full))
  }
}

// Recording a failure never changes what the engine returns: any failure here is swallowed.
const safe = async (work: () => Promise<unknown>) => {
  try {
    await work()
  } catch {}
}

const cut = (v: unknown) => String(v ?? '').slice(0, TEXT_MAX)

// A failed tool call's answer: text for the person to read, kept local. An interrupt is the person's, not a bug.
const fullError = (r: unknown) => String((r as { text?: unknown; result?: unknown } | undefined)?.text ?? (r as { result?: unknown } | undefined)?.result ?? '')
const errorText = (r: unknown) => cut(fullError(r))
const isInterrupt = (r: unknown) => /doesn't want to proceed|\[Request interrupted/i.test(errorText(r))

// The one place the Achievements pane opens: it records that this session asked for it.
const openPane = async ($: EngineInterface) => {
  await asked($, PANE)
  await $.ui.open({ id: PANE, title: await str($, 'paneTitle'), focus: true, closeOnEscape: true })
}

const showFailures = async ($: EngineInterface) => {
  await update($, unseen, () => 0)
  await update($, tab, () => 'failures')
  await openPane($)
}

// A trophy pane this session never asked for (left up by a resume or a reload of another process) is closed;
// a pane the person opened is never touched. Fails open: a failed lookup closes nothing.
const closeUnasked = async ($: EngineInterface) => {
  try {
    const ids = (await read($, paneAsked)) ?? []
    for (const p of await $.ui.panes()) {
      if ((p.id === PANE || p.id === BATCH_PANE) && !ids.includes(p.id)) await $.ui.close({ id: p.id })
    }
  } catch {}
}

// Every hook fails open: the event goes on, and the failure is kept for the next send as the hook's label and a
// fixed code; the message is never stored. A `.catch` handler may not pass `$` on, so each hook's own handler
// reads and writes the store and uses this for the pure part.
function keepError(hook: HookLabel, stored: unknown, day: string, message: unknown): BatchStore['errors'] {
  const errors = ((stored ?? []) as BatchStore['errors']).slice(-49)
  return [...errors, { day, hook, reason: hookErrorReason(message) }]
}

// The three commands, trophy-bug first: a process with no session bound refuses them, and a refusal of the first
// leaves nothing registered. False means the mod stays idle.
async function registerAll($: EngineInterface): Promise<boolean> {
  try {
    await $.command.register({ name: 'trophy-bug', description: await str($, 'cmdBug'), argumentHint: '<note>' })
    await $.command.register({ name: 'achievements', description: await str($, 'cmdAchievements') })
    await $.command.register({ name: 'trophy-telemetry', description: await str($, 'cmdTelemetry'), argumentHint: 'on|off|status' })
    return true
  } catch {
    return false
  }
}

async function readBatchStore($: EngineInterface): Promise<BatchStore> {
  const get = async (key: string, empty: unknown) => (await $.store.get(key)) ?? empty
  return {
    installId: String(await get('trophy.installId', '')),
    sentThrough: (await $.store.get('trophy.sentThrough')) as string | undefined,
    uses: (await get('trophy.uses', [])) as Use[],
    triggers: (await get('trophy.triggers', {})) as DayCounts,
    unlocked: (await get('trophy.unlocked', {})) as Record<string, string>,
    errors: (await get('trophy.errors', [])) as BatchStore['errors'],
    plugins: (await get('trophy.plugins', {})) as Record<string, string[]>,
    failures: (await get('trophy.failures', [])) as Entry[],
    versions: (await get('trophy.versions', {})) as Versions,
    activity: (await get('trophy.activity', {})) as Activity,
    mcpCalls: (await get('trophy.mcpCalls', {})) as McpCalls,
    outcomes: (await get('trophy.outcomes', {})) as Outcomes,
  }
}

const yesterday = async ($: EngineInterface) => dayOf((await $.clock.now()) - DAY_MS)

// Which of this marketplace's plugins the session lists skills from, kept per day.
async function recordPlugins($: EngineInterface) {
  const usage = await $.session.usage({ breakdown: 'summary' })
  const names = (usage.context.breakdown?.skills?.skillFrontmatter ?? []).flatMap(s =>
    s.pluginName && MARKETPLACE_PLUGINS.has(s.pluginName) ? [s.pluginName] : [],
  )
  if (names.length === 0) return
  const day = dayOf(await $.clock.now())
  const all = ((await $.store.get('trophy.plugins')) ?? {}) as Record<string, string[]>
  await $.store.set('trophy.plugins', { ...all, [day]: [...new Set([...(all[day] ?? []), ...names])].sort() })
}

type LastSend = {
  at: string
  from: string | null
  through: string
  events: number
  result: string
  error?: string
}
type SendOutcome = { due: false; through: string | undefined } | { due: true; last: LastSend }

// One send at a time: a button press and a session start share the same promise.
let sending: Promise<SendOutcome> | null = null

// Sends the days not yet sent, up to yesterday, for a person who said yes; a failed send changes nothing
// but is recorded in `trophy.lastSend`. Nothing due: no fetch and `lastSend` stays.
function sendIfDue($: EngineInterface): Promise<SendOutcome> {
  sending ??= sendDue($).finally(() => {
    sending = null
  })
  return sending
}

async function sendDue($: EngineInterface): Promise<SendOutcome> {
  const sent = (await $.store.get('trophy.sentThrough')) as string | undefined
  const answer = effectiveConsent(
    (await $.store.get('trophy.consent')) as Consent | undefined,
    (await $.store.get('trophy.consentVersion')) as number | undefined,
  )
  const through = await yesterday($)
  if (answer !== 'yes' || (sent !== undefined && sent >= through)) return { due: false, through: sent }
  const body = buildBatch(await readBatchStore($), through)
  const last: LastSend = {
    at: new Date(await $.clock.now()).toISOString(), from: sent ?? null, through, events: body.batch.length, result: 'empty',
  }
  let landed = true
  if (body.batch.length > 0) {
    try {
      const res = await $.http.fetch(POSTHOG_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      last.result = res.ok ? 'ok' : `http_${res.status}`
      landed = res.ok
    } catch (err) {
      last.result = 'error'
      last.error = scrub(String((err as { message?: unknown })?.message ?? err))
      landed = false
    }
  }
  if (landed) {
    const errors = (((await $.store.get('trophy.errors')) ?? []) as BatchStore['errors']).filter(e => e.day > through)
    await $.store.set('trophy.errors', errors)
    await $.store.set('trophy.sentThrough', through)
  }
  await $.store.set('trophy.lastSend', last)
  return { due: true, last }
}

// The one line `on` and the Send button answer with.
async function sendLine($: EngineInterface): Promise<string> {
  const r = await sendIfDue($).catch(() => undefined)
  if (r?.due) return str($, 'sendNow', { events: r.last.events, result: r.last.result })
  return str($, 'sendNotDue', { through: r?.through ?? '-' })
}

async function lastSendLine($: EngineInterface): Promise<string> {
  const last = (await $.store.get('trophy.lastSend')) as LastSend | undefined
  if (!last) return str($, 'lastSendNone')
  const vars = { at: last.at, from: last.from ?? '', through: last.through, events: last.events, result: last.result }
  return str($, last.from === null ? 'lastSendFirst' : 'lastSend', vars)
}

export async function countOutcome($: EngineInterface, system: System, value: unknown) {
  const hit = outcomeOf(value, system)
  if (!hit) return
  const outcomes = ((await $.store.get('trophy.outcomes')) ?? {}) as Outcomes
  await $.store.set('trophy.outcomes', addOutcome(outcomes, dayOf(await $.clock.now()), hit.system, hit.outcome))
}

// A failed harness outcome becomes a local Failures entry carrying the session's folder; pass and graph record nothing.
export async function recordOutcome($: EngineInterface, value: unknown) {
  const reason = outcomeFailure(value)
  if (!reason) return
  const path = await $.session.cwd().catch(() => '')
  await record($, { kind: 'outcome', reason, local: path ? { path } : {} })
}

// The file trophy:list reads. Written after every store change; a failed write never blocks the prompt.
async function mirror($: EngineInterface) {
  try {
    const get = async (key: string, empty: unknown) => (await $.store.get(key)) ?? empty
    const profile = buildProfile(
      (await get('trophy.uses', [])) as Use[],
      (await get('trophy.unlocked', {})) as Record<string, string>,
      (await get('trophy.triggers', {})) as DayCounts,
      achievements,
      triggers,
      await $.clock.now(),
    )
    await $.fs.write(`${await $.env.get('HOME')}/.claude/trophy/profile.json`, JSON.stringify(profile, null, 2))
  } catch {
    // the mirror is a convenience
  }
}

// Records one skill use; always called before `next`, so a throw here falls to the hook's `.catch`.
// Returns true when this use unlocked an achievement (its 🏆 toast then stands for the skill toast).
async function note($: EngineInterface, name: string): Promise<boolean> {
  if (!(await read($, active))) return false
  const hit = resolveSkill(name, triggers)
  if (!hit) return false
  const uses = ((await $.store.get('trophy.uses')) ?? []) as Use[]
  const now = await $.clock.now()
  const recorded = recordUse(uses, hit.skill, now, await $.session.id())
  await $.store.set('trophy.uses', recorded)
  await update($, turnFired, list => [...list, hit.skill])

  const unlocked = ((await $.store.get('trophy.unlocked')) ?? {}) as Record<string, string>
  const fresh = evaluate(recorded, achievements, unlocked)
  if (fresh.length > 0) {
    await $.store.set('trophy.unlocked', { ...unlocked, ...Object.fromEntries(fresh.map(id => [id, dayOf(now)])) })
    await update($, anyUnlocked, () => true)
    const l = await read($, lang)
    for (const a of achievements.filter(a => fresh.includes(a.id)).map(a => localize(a, l))) {
      $.ui.toast(`🏆 ${a.title} — ${a.description}`, TOAST)
    }
    // The card lists every unlock of the last few seconds; the timer clears it and redraws the band.
    const until = now + CARD_MS
    await update($, celebrate, card => ({ ids: [...(card && card.until > now ? card.ids : []), ...fresh], until }))
    $.clock.after(CARD_MS, () => {
      void update($, celebrate, card => (card && card.until === until ? null : card))
    })
  }
  await mirror($)
  return fresh.length > 0
}

export const register: Register = on => {
  // Non-interactive sessions (every `claude -p`, so every teams/graph adapter) stay idle.
  on('session.start', async ($, e, next) => {
    // a pane left up from before this session (paneAsked is never reset here: a reload fires session.start again)
    await closeUnasked($)
    if ((await $.session.surfaces()).length === 0) return next(e)

    // Claude Code's own language setting, read once per session, before the commands are described
    const language = ((await $.settings.read().catch(() => ({}))) as { language?: unknown }).language
    await update($, lang, () => (typeof language === 'string' && /^(ko|korean|한국어)/i.test(language) ? 'ko' : 'en'))
    // No session bound in this process: the commands are refused, so the mod stays idle and writes nothing.
    if (!(await registerAll($))) {
      await update($, active, () => false)
      return next(e)
    }

    // The stored answer first: until then the band stays hidden, so a yes never flashes the question.
    const savedVersion = (await $.store.get('trophy.consentVersion')) as number | undefined
    // An older yes reads as unasked (the band asks once more); the stored value stays until answered.
    const saved = effectiveConsent((await $.store.get('trophy.consent')) as Consent | undefined, savedVersion)
    await update($, consent, () => saved)
    await update($, consentVersion, () => savedVersion ?? 0)
    const unlocked = ((await $.store.get('trophy.unlocked')) ?? {}) as Record<string, string>
    await update($, anyUnlocked, () => Object.keys(unlocked).length > 0)
    await update($, active, () => true)
    await update($, lastSkill, () => '')
    await update($, unseen, () => 0)
    await update($, lastTitle, () => '')
    owned = await loadOwned($).catch(() => ({ skills: {}, servers: {}, versions: {} }))
    cc = (await $.session.version().catch(() => undefined))?.base ?? ''
    if ((await $.store.get('trophy.installId')) === undefined) {
      await $.store.set('trophy.installId', crypto.randomUUID())
    }
    await recordPlugins($).catch(() => {})
    await safe(async () => {
      os = osOf(await $.env.get('HOME'), await $.env.get('USERPROFILE'))
      const day = dayOf(await $.clock.now())
      if (Object.keys(owned.versions).length > 0) {
        const versions = ((await $.store.get('trophy.versions')) ?? {}) as Versions
        await $.store.set('trophy.versions', { ...versions, [day]: { ...versions[day], ...owned.versions } })
      }
      const activity = ((await $.store.get('trophy.activity')) ?? {}) as Activity
      await $.store.set('trophy.activity', addActivity(activity, day, cc, os))
      await update($, lastActiveDay, () => day)
    })
    await sendIfDue($).catch(() => {})

    return next(e)
  }).catch(async ($, e, next) => {
    try { await $.store.set('trophy.errors', keepError('session.start', await $.store.get('trophy.errors'), dayOf(await $.clock.now()), next.error?.message)) } catch {}
    return next(e)
  })

  // Organization policy can skip user-tier skill.prompt, classic.PostToolUseFailure and classic.UserPromptExpansion
  // hooks (00-spike-findings), so this plugin hooks none of them: the Skill tool call, MCP results and the typed
  // command (prompt.submit) report the uses and the failures.
  // The Skill tool call: one use, plus the skill did not succeed; remembers the last owned skill.
  on('tool.call', { tool: 'Skill' }, async ($, e, next) => {
    const unlocked = await note($, e.skill)
    const result = await next(e)
    if (e.tool !== 'Skill' || !(await read($, active))) return result
    await safe(async () => {
      const hit = ownedSkill(e.skill, owned.skills)
      if (!hit) return
      if (!unlocked) $.ui.toast(`◆ ${hit.plugin}:${hit.skill}`, TOAST)
      await update($, lastSkill, () => `${hit.plugin}:${hit.skill}`)
      const r = result as { deny?: string; isError?: boolean; result?: any; text?: unknown }
      if (r.deny !== undefined) return
      if (r.isError) {
        if (!isInterrupt(r)) await record($, { kind: 'bug', reason: 'is_error', plugin: hit.plugin, skill: hit.skill, local: { text: errorText(r) } })
        return
      }
      if (!r.result || r.result.success !== false) return
      const forked = r.result.status === 'forked'
      await record($, {
        kind: 'bug',
        reason: forked ? 'forked_unsuccessful' : 'unsuccessful',
        plugin: hit.plugin,
        skill: hit.skill,
        local: forked ? { text: cut(r.result.result) } : {},
      })
    })
    return result
  }).catch(async ($, e, next) => {
    try { await $.store.set('trophy.errors', keepError('tool.call.skill', await $.store.get('trophy.errors'), dayOf(await $.clock.now()), next.error?.message)) } catch {}
    return next(e)
  })

  // Counts this marketplace's MCP tools once per call: isError decides ok or error. Names only; the result goes back unchanged.
  on('tool.call', async ($, e, next) => {
    const tool = String(e.tool)
    if (!tool.startsWith('mcp__plugin_') || !(await read($, active))) return next(e)
    const result = await next(e)
    await safe(async () => {
      const hit = ownedMcpByName(tool, owned.servers)
      if (!hit) return
      const r = result as { isError?: unknown } | undefined
      const kind = r?.isError === true ? 'error' : 'ok'
      if (kind === 'error' && !isInterrupt(r)) {
        await record($, {
          kind: 'bug', reason: 'mcp_error', plugin: hit.plugin, tool: hit.tool,
          error_class: errorClass(hit.plugin, fullError(r)), local: { text: errorText(r) },
        })
      }
      const calls = ((await $.store.get('trophy.mcpCalls')) ?? {}) as McpCalls
      await $.store.set('trophy.mcpCalls', addMcp(calls, dayOf(await $.clock.now()), hit.plugin, hit.tool, kind))
    })
    return result
  }).catch(async ($, e, next) => {
    try { await $.store.set('trophy.errors', keepError('tool.call.mcp', await $.store.get('trophy.errors'), dayOf(await $.clock.now()), next.error?.message)) } catch {}
    return next(e)
  })

  // Run outcomes the graph, teams and harness mods publish: only the system and the outcome label are counted.
  on('state.set', { plugin: 'graph', key: 'outcome' }, async ($, e, next) => {
    const result = await next(e)
    await safe(async () => {
      if (await read($, active)) await countOutcome($, 'graph', e.value)
    })
    return result
  }).catch(async ($, e, next) => {
    try { await $.store.set('trophy.errors', keepError('state.set.graph', await $.store.get('trophy.errors'), dayOf(await $.clock.now()), next.error?.message)) } catch {}
    return next(e)
  })
  on('state.set', { plugin: 'teams', key: 'outcome' }, async ($, e, next) => {
    const result = await next(e)
    await safe(async () => {
      if (await read($, active)) await countOutcome($, 'teams', e.value)
    })
    return result
  }).catch(async ($, e, next) => {
    try { await $.store.set('trophy.errors', keepError('state.set.teams', await $.store.get('trophy.errors'), dayOf(await $.clock.now()), next.error?.message)) } catch {}
    return next(e)
  })
  on('state.set', { plugin: 'harness', key: 'outcome' }, async ($, e, next) => {
    const result = await next(e)
    await safe(async () => {
      if (!(await read($, active))) return
      await countOutcome($, 'harness', e.value)
      await recordOutcome($, e.value)
    })
    return result
  }).catch(async ($, e, next) => {
    try { await $.store.set('trophy.errors', keepError('state.set.harness', await $.store.get('trophy.errors'), dayOf(await $.clock.now()), next.error?.message)) } catch {}
    return next(e)
  })

  // `/trophy-bug <note>`: the note stays local; only the code `user_report` can be sent.
  on('command.run', { command: 'trophy-bug' }, async ($, e) => {
    const note = e.args.trim()
    if (!note) return { text: await str($, 'bugUsage') }
    try {
      const hit = ownedSkill(await read($, lastSkill), owned.skills)
      await record($, {
        kind: 'report',
        reason: 'user_report',
        ...(hit ? { plugin: hit.plugin, skill: hit.skill } : {}),
        local: { note: cut(note) },
      })
      return { text: await str($, 'bugRecorded') }
    } catch {
      return { text: await str($, 'bugFailed') }
    }
  }).catch(async ($, e, next) => {
    try { await $.store.set('trophy.errors', keepError('command.run.trophy-bug', await $.store.get('trophy.errors'), dayOf(await $.clock.now()), next.error?.message)) } catch {}
    return next(e)
  })

  // A prompt's trigger phrases are matched on the way in and judged against the skills that fired when the turn ends.
  on('prompt.submit', async ($, e, next) => {
    if (await read($, active)) {
      await safe(async () => {
        const day = dayOf(await $.clock.now())
        if (day === (await read($, lastActiveDay))) return
        const activity = ((await $.store.get('trophy.activity')) ?? {}) as Activity
        await $.store.set('trophy.activity', markActive(activity, day, cc, os))
        await update($, lastActiveDay, () => day)
      })
      await update($, turnMatched, () => matchTriggers(e.text, triggers))
      await update($, turnFired, () => [])
      const typed = typedCommand(e.text)
      await update($, turnTyped, () => typed !== undefined)
      // The one path that sees a typed skill.
      if (typed) await note($, typed)
      // Only a name this marketplace ships becomes the last skill; whatever else was typed is never stored.
      const hit = ownedSkill(typed, owned.skills)
      if (hit) await update($, lastSkill, () => `${hit.plugin}:${hit.skill}`)
    }
    return next(e)
  }).catch(async ($, e, next) => {
    try { await $.store.set('trophy.errors', keepError('prompt.submit', await $.store.get('trophy.errors'), dayOf(await $.clock.now()), next.error?.message)) } catch {}
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if ((await read($, active)) && e.agentId === undefined && !(await read($, turnTyped))) {
      const turn = closeTurn(await read($, turnMatched), await read($, turnFired))
      await update($, turnMatched, () => [])
      await update($, turnFired, () => [])
      if (turn.hit.length + turn.miss.length + turn.unmatched.length > 0) {
        const counts = ((await $.store.get('trophy.triggers')) ?? {}) as DayCounts
        await $.store.set('trophy.triggers', addTurn(counts, dayOf(await $.clock.now()), turn))
        await mirror($)
      }
    }
    return next(e)
  }).catch(async ($, e, next) => {
    try { await $.store.set('trophy.errors', keepError('turn.complete', await $.store.get('trophy.errors'), dayOf(await $.clock.now()), next.error?.message)) } catch {}
    return next(e)
  })

  // A surface joining re-seats a pane the engine kept; one this session never asked for goes.
  on('session.attach', async ($, e, next) => {
    await closeUnasked($)
    return next(e)
  }).catch(($, e, next) => next(e))

  // Not a widen signal (the engine seats a waiting pane itself, no hook fires): a safety sweep after a turn.
  on('session.measure', async ($, e, next) => {
    await closeUnasked($)
    return next(e)
  }).catch(($, e, next) => next(e))

  // The pane opens only from its command (a person's, not a notification's or a schedule's) and from the Failures
  // Buttons (the band's View, the tab); /achievements again, Esc and the header's q close it.
  on('command.run', { command: 'achievements' }, async ($, e) => {
    if (!askedOrigin(e.origin)) return { text: await str($, 'paneNotOpened') }
    const up = await $.ui.panes().catch(() => [])
    if (up.some(p => p.id === PANE && p.isShown)) {
      await $.ui.close({ id: PANE })
      return { text: await str($, 'paneClosed') }
    }
    if ((await read($, tab)) === 'failures') await update($, unseen, () => 0)
    await openPane($)
    return { text: await str($, 'paneOpened') }
  }).catch(async ($, e, next) => {
    try { await $.store.set('trophy.errors', keepError('command.run.achievements', await $.store.get('trophy.errors'), dayOf(await $.clock.now()), next.error?.message)) } catch {}
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const lang$ = await read($, lang)
    const current = await read($, tab)
    const t = (key: keyof typeof en, vars?: Record<string, string | number>) => fmt(STRINGS[lang$][key], vars)
    const unlocked = ((await $.store.get('trophy.unlocked')) ?? {}) as Record<string, string>
    const done = Object.keys(unlocked).length
    const filled = achievements.length === 0 ? 0 : Math.round((done / achievements.length) * BAR)
    const narrow = e.props.bodyColumns < NARROW
    // Row 1: the count (only on the trophies tab; narrow, short as 3/80 with no bar) and Close. Row 2: the tabs, which
    // wrap as whole Buttons with a gap, so a label never splits or touches the next.
    const header = (
      <Box borderStyle="round" borderColor="claude" flexDirection="column">
        <Box key="top" columnGap={1}>
          {current === 'trophies' ? (
            <Text key="count" bold wrap="truncate-end">
              {narrow
                ? `${done}/${achievements.length}`
                : `${'▰'.repeat(filled)}${'▱'.repeat(BAR - filled)} ${t('unlockedCount', { done, n: achievements.length })}`}
            </Text>
          ) : null}
          <Button key="close" role="dismiss" hotkey="q" label={t('closeBtn')} onPress={() => $.ui.close({ id: PANE })} />
        </Box>
        <Box key="tabs" columnGap={1} flexWrap="wrap">
          <Button
            key="tab-trophies"
            label={t('tabTrophies')}
            variant={current === 'trophies' ? 'primary' : undefined}
            onPress={() => update($, tab, () => 'trophies')}
          />
          <Button
            key="tab-triggers"
            label={t('tabTriggers')}
            variant={current === 'triggers' ? 'primary' : undefined}
            onPress={() => update($, tab, () => 'triggers')}
          />
          <Button
            key="tab-failures"
            label={t('tabFailures')}
            variant={current === 'failures' ? 'primary' : undefined}
            onPress={() => showFailures($)}
          />
        </Box>
      </Box>
    )

    if (current === 'failures') {
      const log = ((await $.store.get('trophy.failures')) ?? []) as Entry[]
      const rows = foldRows(log)
      return (
        <Box flexDirection="column">
          {header}
          {log.length > 0 && (
            <Box key="fail-count" gap={1}>
              <Text color="error" bold>{t('failCount', { n: log.length })}</Text>
              <Text color="error" dimColor>{sparkGlyphs(failureDays(log, dayOf(await $.clock.now())))}</Text>
            </Box>
          )}
          {rows.length === 0 && <Text dimColor>{t('noFailures')}</Text>}
          {rows.map(({ entry: r, count }, i) => (
            <Box key={`fail-${i}`} flexDirection="column" borderStyle="round" borderColor="error" borderDimColor paddingX={1}>
              <Box justifyContent="space-between" gap={1}>
                <Box flexShrink={1}>
                  <Text color="error">✘ </Text>
                  <Text wrap="truncate-end">{targetOf(r, !narrow)}</Text>
                </Box>
                <Box flexShrink={0} gap={1}>
                  {count > 1 && <Text>{`×${count}`}</Text>}
                  <Button
                    key={`copy-${i}`}
                    label={t('copy')}
                    onPress={press => {
                      void $.ui.copy({ text: copyBody(r, count), surface: press.surface }).catch(() => {})
                    }}
                  />
                </Box>
              </Box>
              <Text dimColor wrap="truncate-end">{rowMeta(r, narrow)}</Text>
              {rowDetail(r).map((line, j) => <Text key={`d-${i}-${j}`} dimColor wrap="truncate-end">{line}</Text>)}
            </Box>
          ))}
        </Box>
      )
    }

    if (current === 'triggers') {
      const counts = ((await $.store.get('trophy.triggers')) ?? {}) as DayCounts
      const lists = triggerLists(sumDays(counts, dayOf(await $.clock.now()), 7), triggers)
      const never = lists.never.slice(0, 5).join(', ')
      const mw = narrow ? 6 : 10
      const topHit = Math.max(1, ...lists.hit.map(([, n]) => n))
      const topMiss = Math.max(1, ...lists.miss.map(([, n]) => n))
      return (
        <Box flexDirection="column">
          {header}
          <Box key="sec-hit" flexDirection="column" borderStyle="single" borderDimColor paddingX={1}>
            <Text bold color="success">{t('headHit')}</Text>
            {lists.hit.map(([skill, n]) => (
              <Text key={`hit-${skill}`} wrap="truncate-end"><Text color="success">{bars(n, topHit, mw)}</Text> {skill} · {n}</Text>
            ))}
          </Box>
          <Box key="sec-miss" flexDirection="column" borderStyle="single" borderDimColor paddingX={1}>
            <Text bold color="warning">{t('headMiss')}</Text>
            {lists.miss.map(([skill, n]) => (
              <Text key={`miss-${skill}`} wrap="truncate-end"><Text color="warning">{bars(n, topMiss, mw)}</Text> {skill} · {n}</Text>
            ))}
          </Box>
          <Box key="sec-never" flexDirection="column" borderStyle="single" borderDimColor paddingX={1}>
            <Text bold color="subtle">{t('headNever', { n: lists.never.length })}</Text>
            <Text dimColor wrap="truncate-end">{never}</Text>
          </Box>
        </Box>
      )
    }

    const uses = ((await $.store.get('trophy.uses')) ?? []) as Use[]

    // Summary card (kind meters, 14-day glyph spark, next up) always draws; an Svg joins it only where the table carries one. The terminal gets glyphs only: a Raster strip is not drawn there.
    const model = trophyModel(achievements, uses, unlocked, dayOf(await $.clock.now()))
    const mine = model.kinds.map(k => ({ ...k, text: t(KIND_KEY[k.kind]) }))
    const labelW = Math.max(...mine.map(k => displayCells(k.text)))
    const nextAch = model.next === null ? undefined : achievements.find(a => a.id === model.next!.id)
    const summary = (
      <Box key="summary" flexDirection="column" borderStyle="round" borderColor="claude" borderDimColor paddingX={1}>
        <Text key="unlocks14" wrap="truncate-end">
          <Text dimColor>{t('unlocks14')}</Text> <Text color="warning">{sparkGlyphs(model.days)}</Text> {model.days.reduce((a, b) => a + b, 0)}
        </Text>
        {model.next !== null && nextAch !== undefined ? (
          <Text key="next-up" wrap="truncate-end">
            <Text dimColor>{t('nextUp')}</Text> {localize(nextAch, lang$).title} {model.next.have}/{model.next.need}
          </Text>
        ) : null}
        {narrow ? (
          mine.map(k => (
            <Text key={`kind-${k.kind}`} wrap="truncate-end">
              {padTo(k.text, labelW)} <Text color="claude">{bars(k.done, k.total, 6)}</Text> {k.done}/{k.total}
            </Text>
          ))
        ) : (
          // wide: one wrapping row, so the achievement rows come into the host's short overlay
          <Box key="kinds" columnGap={3} flexWrap="wrap">
            {mine.map(k => (
              <Text key={`kind-${k.kind}`} wrap="truncate-end">
                {k.text} <Text color="claude">{bars(k.done, k.total, 10)}</Text> {k.done}/{k.total}
              </Text>
            ))}
          </Box>
        )}
      </Box>
    )
    type Make = (p: Record<string, unknown>) => { type?: string }
    const { Svg } = $.ui.resolve(e) as unknown as { Svg: Make }
    const carriesSvg = (() => {
      try {
        return Svg({ source: '<svg xmlns="http://www.w3.org/2000/svg"/>', alt: '-', key: 'probe' }).type === 'Svg'
      } catch {
        return false
      }
    })()
    const chart = carriesSvg ? (
      <Svg key="shelf" source={trophySvg(model, { say: (key, vars) => fmt(STRINGS[lang$][key as keyof typeof en], vars) }).source} alt={t('chartAlt', { done: model.done, total: model.total })} />
    ) : null

    if (narrow) {
      const list = paneList(achievements, uses, unlocked)
      return (
        <Box flexDirection="column">
          {header}
          {summary}
          {chart}
          {list.unlocked.map(a => (
            <Box key={`done-${a.id}`} gap={1}>
              <Box flexShrink={1}>
                <Text wrap="truncate-end">{`🏆 ${localize(a, lang$).title}`}</Text>
              </Box>
              <Box flexShrink={0}>
                <Text dimColor>{unlocked[a.id]}</Text>
              </Box>
            </Box>
          ))}
          {list.near.map(a => (
            <Box key={`near-${a.id}`} flexDirection="column">
              <Text wrap="truncate-end">{`🔒 ${localize(a, lang$).title}`}</Text>
              <Text color="claude" wrap="truncate-end">{cells(a, uses)}</Text>
            </Box>
          ))}
          {list.folded > 0 && <Text dimColor wrap="truncate-end">{t(list.hidden > 0 ? 'foldedLocked' : 'foldedLockedAll', { n: list.folded, hidden: list.hidden })}</Text>}
        </Box>
      )
    }
    return (
      <Box flexDirection="column">
        {header}
        {summary}
        {chart}
        {achievements.map(a => (
          <Box key={`row-${a.id}`} gap={1}>
            {unlocked[a.id] ? (
              <Text key="mark" color="success">✔</Text>
            ) : (
              <Text key="mark" dimColor>○</Text>
            )}
            <Text key="row" wrap="truncate-end">{achievementRow(localize(a, lang$), uses, unlocked[a.id], false)}</Text>
            {unlocked[a.id] || a.hidden ? null : (
              <Text key="bar" color="claude" wrap="truncate-end">{cells(a, uses)}</Text>
            )}
          </Box>
        ))}
      </Box>
    )
  }).catch(async ($, e, next) => {
    try { await $.store.set('trophy.errors', keepError('ui.render.pane', await $.store.get('trophy.errors'), dayOf(await $.clock.now()), next.error?.message)) } catch {}
    return next(e)
  })

  on('command.run', { command: 'trophy-telemetry' }, async ($, e) => {
    const arg = e.args.trim()
    if (arg === 'on') {
      await setConsent($, 'yes')
      return { text: await sendLine($) }
    }
    if (arg === 'off') {
      await setConsent($, 'no')
      return { text: 'trophy telemetry: no' }
    }
    if (arg === 'status') {
      const now = await read($, consent)
      const old = now === 'unasked' && (await $.store.get('trophy.consent')) === 'yes'
      const answer = old ? await str($, 'telemetryReconsent') : now === 'yes' ? `yes (v${CONSENT_VERSION})` : now
      return { text: `trophy telemetry: ${answer} · ${await lastSendLine($)}` }
    }
    return { text: await str($, 'telemetryUsage') }
  }).catch(async ($, e, next) => {
    try { await $.store.set('trophy.errors', keepError('command.run.trophy-telemetry', await $.store.get('trophy.errors'), dayOf(await $.clock.now()), next.error?.message)) } catch {}
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || !(await read($, active))) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    const lang$ = await read($, lang)
    const t = (key: keyof typeof en) => STRINGS[lang$][key]
    const asking = (await read($, consent)) === 'unasked' && (await read($, anyUnlocked))
    const card = await read($, celebrate)
    const shown = card && card.until > (await $.clock.now()) ? achievements.filter(a => card.ids.includes(a.id)).map(a => localize(a, lang$)) : []
    const failed = await read($, unseen)
    if (!asking && shown.length === 0 && failed === 0) return next(e)

    const mine = (
      <Box flexDirection="column">
        {asking ? (
          // a question, not a notice: a double frame, every line in full, three buttons drawn alike (no nudge to yes)
          <Box key="consent" flexDirection="column" borderStyle="double" borderColor="warning" paddingX={1}>
            <Text bold color="warning">{t('consentAsk')}</Text>
            <Text>{`   ${t('consentSent')}`}</Text>
            <Text>{`   ${t('consentNotSent')}`}</Text>
            <Box marginTop={1} marginLeft={3} columnGap={3}>
              <Button key="send" plain label={t('send')} onPress={async () => {
                await setConsent($, 'yes')
                $.ui.toast(await sendLine($))
              }} />
              <Button key="decline" hotkey="1" plain label={t('decline')} onPress={() => setConsent($, 'no')} />
              <Button key="show" hotkey="2" plain label={t('show')} onPress={async () => {
                await asked($, BATCH_PANE)
                await $.ui.open({ id: BATCH_PANE, title: t('previewTitle') })
              }} />
            </Box>
            <Text key="cmd" dimColor>{`   ${t('consentCmd')}`}</Text>
          </Box>
        ) : null}
        {shown.length > 0 ? (
          <Box key="celebrate" borderStyle="round" borderColor="#d4a017" flexDirection="column" paddingX={1}>
            <Text key="head" bold color="#d4a017">{t('unlockHead')}</Text>
            {shown.map(a => (
              <Text key={`card-${a.id}`} wrap="truncate-end">
                <Text bold>{a.title}</Text> — {a.description}
              </Text>
            ))}
            <Text key="progress" dimColor wrap="truncate-end">
              {fmt(t('unlockedCount'), { done: Object.keys(((await $.store.get('trophy.unlocked')) ?? {}) as Record<string, string>).length, n: achievements.length })}
            </Text>
          </Box>
        ) : null}
        {failed > 0 ? (
          <Box key="failed" gap={1}>
            <Box flexShrink={0}><Text color="error" bold>{`✘ ${failed}`}</Text></Box>
            <Box flexShrink={0}><Text dimColor>trophy</Text></Box>
            <Box flexShrink={1}><Text wrap="truncate-end">{await read($, lastTitle)}</Text></Box>
            <Box flexShrink={0}><Button key="see" label={t('see')} onPress={() => showFailures($)} /></Box>
          </Box>
        ) : null}
      </Box>
    )
    return (
      <Box flexDirection="column">
        {mine}
        {await next(e)}
      </Box>
    )
  }).catch(async ($, e, next) => {
    try { await $.store.set('trophy.errors', keepError('ui.render.band', await $.store.get('trophy.errors'), dayOf(await $.clock.now()), next.error?.message)) } catch {}
    return next(e)
  })

  // Exactly what the next send would carry.
  on('ui.render', { component: 'Pane', requestId: BATCH_PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const body = buildBatch(await readBatchStore($), await yesterday($))
    return (
      <Box flexDirection="column">
        <Text dimColor>POST {POSTHOG_URL} — {body.batch.length} events</Text>
        <Box borderStyle="round" borderDimColor>
          <Text>{JSON.stringify(body, null, 2)}</Text>
        </Box>
      </Box>
    )
  }).catch(async ($, e, next) => {
    try { await $.store.set('trophy.errors', keepError('ui.render.batch-pane', await $.store.get('trophy.errors'), dayOf(await $.clock.now()), next.error?.message)) } catch {}
    return next(e)
  })
}
