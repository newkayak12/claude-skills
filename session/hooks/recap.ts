// The recap /handoff makes, and what is kept of it. Pure: callers do the $ calls.

export const RECAP_PROMPT = `Write a recap of this session that a fresh context can continue from. Use the session's language.
Keep only what the next steps need; leave out finished work they do not depend on.
Sections:
1. Goal: what the user is trying to achieve
2. Direction: the next concrete steps, in order
3. In progress: what was being done when this recap was written — file:line, the exact snippet or error text the next step needs
4. Decisions: what was settled that the next steps must respect, with the reason; finished work only as one line with its commit
5. Open: unfinished work and known problems not covered by Direction
6. Corrections: things the user had to correct more than once, one per line starting with "- "; write "- none" if there were none
7. Facts: numbers and findings verified this session that a later question may ask about — versions, commits, test counts, percentages, thresholds, which component caused what, what is pushed or not. One per line, exact values; mark unverified ones
Plain text, no preamble.`

export type Recap = { text: string; ts: number; sessionId: string }

export const RECAP_MAX = 8000
export const LESSONS_MAX = 20
export const RECAP_FRESH_MS = 7 * 24 * 60 * 60 * 1000

export const recapKey = (root: string) => `recap.project:${root}`
export const lessonsKey = (root: string) => `lessons.project:${root}`

export const makeRecap = (text: string, ts: number, sessionId: string): Recap => ({
  text: text.length > RECAP_MAX ? `${text.slice(0, RECAP_MAX)}\n…(cut)` : text,
  ts,
  sessionId,
})

export const isFresh = (r: Recap | undefined, now: number): r is Recap =>
  r !== undefined && typeof r.text === 'string' && now - r.ts < RECAP_FRESH_MS

// The "- " lines under the Corrections heading, up to the next numbered heading; "none" is dropped.
export function corrections(text: string): string[] {
  const lines = text.split('\n')
  const start = lines.findIndex(l => /^\s*(6\.|#+)?\s*\**\s*corrections\b/i.test(l))
  if (start < 0) return []
  const out: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (/^\s*\d+\.\s/.test(line)) break
    const m = line.match(/^\s*[-*]\s+(.+?)\s*$/)
    if (m && !/^none\.?$/i.test(m[1]!)) out.push(m[1]!)
  }
  return out
}

export type JournalMark = '•' | '×' | '–' | '!'
export type Journal = { goal: string; lines: { mark: JournalMark; text: string }[]; more: number }

export const JOURNAL_ROWS = 9 // band rows under the header
export const JOURNAL_LINE_MAX = 100 // chars per item before "…"

const HEADING =
  /^\s*(?:\d+[.)]\s*|#+\s*)?\**\s*(goal|direction|in progress|decisions|open|corrections|facts|목표|다음 단계|진행 중|결정 사항|결정|미해결|교정 사항|교정|사실|확인된 사실|확인 사항)\**\s*(?::\**\s*(.*)|$)/i

// Korean headings (the recap follows the session's language) as the English section names.
const SECTION: Record<string, string> = {
  목표: 'goal', '다음 단계': 'direction', '진행 중': 'in progress', '결정 사항': 'decisions', 결정: 'decisions', 미해결: 'open',
  '교정 사항': 'corrections', 교정: 'corrections', 사실: 'facts', '확인된 사실': 'facts', '확인 사항': 'facts',
}

const isCommit = (t: string): boolean =>
  /\bcommitted\b/i.test(t) ||
  /\bcommit\s+[0-9a-f]{7,40}\b/i.test(t) ||
  (t.match(/\b[0-9a-f]{7,40}\b/gi) ?? []).some(h => /[a-f]/i.test(h) && /\d/.test(h))

// The recap as a bullet journal: marks by section, "!" first; at most `rows` lines (the last one counts the rest).
export function handoffJournal(text: string, rows = JOURNAL_ROWS, width = JOURNAL_LINE_MAX): Journal {
  const cut = (s: string) => (s.length > width ? `${s.slice(0, width - 1)}…` : s)
  let goal = ''
  let section = ''
  const found: Record<JournalMark, string[]> = { '!': [], '•': [], '×': [], '–': [] }
  const add = (sec: string, raw: string) => {
    const t = raw.trim()
    if (!t || /^none\.?$/i.test(t) || t.startsWith('…(cut)')) return
    if (sec === 'goal') {
      if (!goal) goal = cut(t)
    } else if (sec === 'corrections') found['!'].push(cut(t))
    else if (sec === 'decisions') found[isCommit(t) ? '×' : '–'].push(cut(t))
    else if (sec === 'facts') found['–'].push(cut(t))
    else found['•'].push(cut(t))
  }
  for (const line of text.split('\n')) {
    const h = line.match(HEADING)
    if (h) {
      section = SECTION[h[1]!] ?? h[1]!.toLowerCase()
      add(section, h[2] ?? '')
      continue
    }
    if (section) add(section, line.replace(/^\s*(?:[-*•]\s+|\d+[.)]\s+)/, ''))
  }
  const all = (['!', '•', '×', '–'] as const).flatMap(mark => found[mark].map(t => ({ mark, text: t })))
  if (all.length <= rows) return { goal, lines: all, more: 0 }
  return { goal, lines: all.slice(0, rows - 1), more: all.length - (rows - 1) }
}

// Newest last; an exact duplicate is not added twice; the oldest go past the cap.
export function mergeLessons(kept: readonly string[], fresh: readonly string[]): string[] {
  const out = [...kept]
  for (const l of fresh) if (!out.includes(l)) out.push(l)
  return out.slice(-LESSONS_MAX)
}

export const fmtAgo = (ms: number): string => {
  const m = Math.floor(ms / 60000)
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  return h < 48 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`
}
