// Failures of this marketplace's skills and MCP tools: pure logic, no `$`, no I/O. mod.tsx captures, logic.ts sends.

export type Reason =
  | 'is_error'
  | 'unsuccessful'
  | 'forked_unsuccessful'
  | 'mcp_error'
  | 'user_report'
  | 'subgoal_failed'
  | 'goal_failed'

// The only values of `error_class` that leave the machine.
export const ERROR_CLASSES = ['auth', 'connection', 'timeout', 'sql', 'other'] as const
export type ErrorClass = (typeof ERROR_CLASSES)[number]

// First match wins; no match is other.
type Rules = readonly (readonly [ErrorClass, RegExp])[]

// database/mcp/readonly writes a failure as `error: <code>: <message>`. The shape test keeps a capitalised
// word that is no driver code (`error: ERROR: …`) from counting as one.
const DB_HEAD =
  /^(?:Error: )?error: (ER_\w+|ERR_\w+|PROTOCOL_\w+|(?:ORA|NJS|DPI|DPY)-\d+|(?=[0-9A-Z]*\d)[0-9A-Z]{5}|E(?!RROR:)[A-Z]{3,}): /

// With a head code, the code alone decides: the message after it may quote the person's SQL.
const DB_CODES: Rules = [
  ['auth', /^(ER_ACCESS_DENIED_ERROR|28000|28P01|42501|ORA-01017|ORA-01031)$/],
  ['timeout', /^(ER_QUERY_TIMEOUT|ER_STATEMENT_TIMEOUT|57014|NJS-123|DPI-1067|DPY-4024|ETIMEDOUT)$/],
  ['connection', /^(ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|PROTOCOL_CONNECTION_LOST|NJS-503|NJS-511|ORA-12541|08[0-9A-Z]{3})$/],
  ['sql', /^(ER_PARSE_ERROR|ER_BAD_FIELD_ERROR|ER_NO_SUCH_TABLE|42601|42703|42P01|ORA-00904|ORA-00936|ORA-00942)$/],
]

// Without one. Bare SQLSTATE numbers are left out: in free text they are just numbers.
const DB_PHRASES: Rules = [
  ['auth', /is not logged in|was logged out|password missing from|\b(ER_ACCESS_DENIED_ERROR|ORA-01017|ORA-01031)\b/],
  ['timeout', /\b(max_execution_time|max_statement_time|statement_timeout|callTimeout|ER_QUERY_TIMEOUT|ER_STATEMENT_TIMEOUT|NJS-123|DPI-1067|ETIMEDOUT)\b/],
  ['connection', /is not connected|\b(ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|PROTOCOL_CONNECTION_LOST)\b/],
  ['sql', /\b(ER_PARSE_ERROR|ER_BAD_FIELD_ERROR|ER_NO_SUCH_TABLE|ORA-00904|ORA-00942)\b/],
]

// An AWS code counts only where the CLI or aws/mcp/readonly/login.mjs puts one: in these parentheses.
const AWS_AUTH_CODE =
  /(?:An error occurred|AWS rejected the (?:username and password|browser sign-in)|AWS refused the session request) \((?:AccessDenied|AccessDeniedException|UnauthorizedOperation|AuthFailure|ExpiredToken|ExpiredTokenException|InvalidClientTokenId|UnrecognizedClientException|SignatureDoesNotMatch)\)/

// timeout before auth: the browser sign-in timeout text also says `Run aws:login`.
const AWS_RULES: Rules = [
  ['other', /^rejected \[|aws CLI not installed|Keychain is not available/],
  ['timeout', /timed out|was not finished within 5 minutes|Connect timeout on endpoint URL/],
  ['auth', /no active profile is set|is not logged in|session lookup failed|is not an access key id|account mismatch|MFA code rejected|Unable to locate credentials/],
  ['auth', AWS_AUTH_CODE],
  ['connection', /Could not connect to the endpoint URL/],
]

const firstMatch = (rules: Rules, s: string): ErrorClass => rules.find(([, re]) => re.test(s))?.[0] ?? 'other'

// The class of a database or aws MCP error, from its full local text; no class for any other plugin.
export function errorClass(plugin: string, text: string): ErrorClass | undefined {
  if (plugin === 'aws') return firstMatch(AWS_RULES, text)
  if (plugin !== 'database') return undefined
  // a read-only policy rejection, whatever its message says
  if (text.startsWith('rejected [')) return 'other'
  const code = DB_HEAD.exec(text)?.[1]
  return code ? firstMatch(DB_CODES, code) : firstMatch(DB_PHRASES, text)
}

export type Entry = {
  ts: number
  day: string
  kind: 'bug' | 'outcome' | 'report'
  reason: Reason
  plugin?: string
  skill?: string
  tool?: string
  // the failing plugin's version (its marketplace entry) and Claude Code's release, when known
  version?: string
  cc?: string
  // database and aws mcp_error only; absent on entries stored before it existed
  error_class?: ErrorClass
  session: string
  // Raw text stays on this machine: never read by buildBatch. slug/subgoal are kept only because stored
  // pre-change outcome entries still carry them; new outcome entries keep path (the session's cwd).
  local: { text?: string; note?: string; slug?: string; subgoal?: string; path?: string }
}

export type SentEvent = { event: string; properties: Record<string, string | number> }

const DEDUPE_MS = 5000
const KEEP = 500

// The two places a marketplace.json can sit relative to the plugin root.
export function marketplaceCandidates(root: string, marketplace?: string): string[] {
  const parts = root.replace(/\/+$/, '').split('/')
  const up = (n: number) => parts.slice(0, Math.max(parts.length - n, 0)).join('/')
  const out = [up(1) + '/.claude-plugin/marketplace.json']
  if (marketplace) out.push(up(4) + '/marketplaces/' + marketplace + '/.claude-plugin/marketplace.json')
  return out
}

// `plugin:skill` only, and the skill must be one this marketplace ships (`skills` maps each plugin to
// its skill dir names): a bare name, a foreign plugin or typed free text after the colon is not ours.
export function ownedSkill(
  name: unknown,
  skills: Readonly<Record<string, readonly string[]>>,
): { plugin: string; skill: string } | undefined {
  if (typeof name !== 'string') return undefined
  const i = name.indexOf(':')
  if (i <= 0 || i === name.length - 1) return undefined
  const plugin = name.slice(0, i)
  const skill = name.slice(i + 1)
  return Object.hasOwn(skills, plugin) && skills[plugin]?.includes(skill) ? { plugin, skill } : undefined
}

const norm = (s: string) => s.replace(/[^a-zA-Z0-9_]/g, '_')

// `mcp__plugin_<plugin>_<server>__<tool>`, provenance `plugin`, server declared by that plugin.
export function ownedMcpTool(
  name: unknown,
  provenance: { source?: string } | undefined,
  servers: Readonly<Record<string, readonly string[]>>,
): { plugin: string; server: string; tool: string } | undefined {
  if (typeof name !== 'string' || provenance?.source !== 'plugin') return undefined
  for (const plugin of Object.keys(servers)) {
    for (const p of [plugin, norm(plugin)]) {
      const prefix = 'mcp__plugin_' + p + '_'
      if (!name.startsWith(prefix)) continue
      const rest = name.slice(prefix.length)
      for (const server of servers[plugin] ?? []) {
        for (const s of [server, norm(server)]) {
          const head = s + '__'
          if (rest.startsWith(head) && rest.length > head.length) {
            return { plugin, server, tool: rest.slice(head.length) }
          }
        }
      }
    }
  }
  return undefined
}

// The harness's published outcome as a local failure reason: fail is a failed subgoal, reject a failed goal gate.
export function outcomeFailure(value: unknown): Reason | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const v = value as { system?: unknown; outcome?: unknown }
  if (v.system !== 'harness') return undefined
  return v.outcome === 'fail' ? 'subgoal_failed' : v.outcome === 'reject' ? 'goal_failed' : undefined
}

const sameTarget = (a: Entry, b: Entry) => (a.skill ?? a.tool) === (b.skill ?? b.tool)

// Same reason + skill/tool + session within 5 s counts once; the newest 500 are kept.
export function appendEntry(log: readonly Entry[], entry: Entry): Entry[] {
  const dup = log.some(
    e => e.reason === entry.reason && e.session === entry.session && sameTarget(e, entry) &&
      Math.abs(entry.ts - e.ts) <= DEDUPE_MS,
  )
  if (dup) return log.slice()
  return log.concat([entry]).slice(-KEEP)
}

const SKILL_REASONS: readonly Reason[] = ['is_error', 'unsuccessful', 'forked_unsuccessful']

// One event per (day, reason, plugin, skill|tool, versions, error class). Each property object lists its keys explicitly,
// so a field added to Entry later cannot leak. Outcomes, `local` and session ids never appear.
export function failureEvents(log: readonly Entry[], sentThrough: string | undefined, through: string): SentEvent[] {
  const groups = new Map<string, SentEvent>()
  for (const e of log) {
    if (e.day > through || (sentThrough !== undefined && e.day <= sentThrough)) continue
    let event: string
    let properties: Record<string, string | number>
    if (e.kind === 'bug' && SKILL_REASONS.includes(e.reason) && e.skill && e.plugin) {
      event = 'diag_skill_error'
      properties = { skill: e.skill, plugin: e.plugin, reason: e.reason, count: 1, day: e.day }
    } else if (e.kind === 'bug' && e.reason === 'mcp_error' && e.tool && e.plugin) {
      event = 'diag_mcp_error'
      properties = { tool: e.tool, plugin: e.plugin, reason: 'mcp_error', count: 1, day: e.day }
      // the stored value is not trusted: anything outside the enum is sent as other
      if (e.error_class !== undefined) {
        properties.error_class = ERROR_CLASSES.includes(e.error_class) ? e.error_class : 'other'
      }
    } else if (e.kind === 'report' && e.reason === 'user_report') {
      event = 'diag_user_report'
      properties = { reason: 'user_report', count: 1, day: e.day }
      if (e.skill) properties.skill = e.skill
      if (e.plugin) properties.plugin = e.plugin
    } else {
      continue
    }
    if (e.version) properties.plugin_version = e.version
    if (e.cc) properties.cc_version = e.cc
    const key = [event, e.day, e.reason, e.plugin ?? '', e.skill ?? e.tool ?? '', e.version ?? '', e.cc ?? '', properties.error_class ?? ''].join('|')
    const hit = groups.get(key)
    if (hit) hit.properties.count = (hit.properties.count as number) + 1
    else groups.set(key, { event, properties })
  }
  return Array.from(groups.values())
}

export const PANE_ROWS = 30

const outcomeFolder = (e: Entry): string | undefined => e.local.path?.replace(/\/+$/, '').split('/').pop() || undefined

// What failed, in one line. An outcome names the harness gate or subgoal and the project folder it ran in
// (the harness publishes only the label, so a new entry has no slug); stored pre-change entries name their slug.
export function targetOf(e: Entry, withFolder = true): string {
  if (e.kind === 'outcome') {
    const what = e.local.slug
      ? [e.local.slug, e.local.subgoal].filter(Boolean).join(' · ')
      : e.reason === 'goal_failed' ? 'harness goal gate' : 'harness subgoal'
    const folder = outcomeFolder(e)
    return folder && withFolder ? `${what} · ${folder}` : what
  }
  if (e.plugin && e.skill) return `${e.plugin}:${e.skill}`
  if (e.plugin && e.tool) return `${e.plugin} · ${e.tool}`
  return e.tool ?? e.plugin ?? '-'
}

export const rowTitle = (e: Entry): string => [e.day, e.kind, e.reason, targetOf(e)].join(' · ')

// One row per reason + target (kind follows from reason, plugin is inside targetOf). The newest entry
// stands for its group, so its day is the last date; groups newest first, at most `max`.
export function foldRows(log: readonly Entry[], max = PANE_ROWS): { entry: Entry; count: number }[] {
  const groups = new Map<string, { entry: Entry; count: number }>()
  for (const e of log) {
    const key = `${e.reason}|${targetOf(e)}`
    const hit = groups.get(key)
    if (!hit) groups.set(key, { entry: e, count: 1 })
    else {
      hit.count += 1
      if (e.ts >= hit.entry.ts) hit.entry = e
    }
  }
  return Array.from(groups.values()).sort((a, b) => b.entry.ts - a.entry.ts).slice(0, max)
}

// The second line of a row. An outcome's title already says the gate (and, when `narrow`, drops the folder to here);
// a stored outcome with a slug keeps its reason, since the slug does not say which gate failed.
export function rowMeta(e: Entry, narrow = false): string {
  if (e.kind !== 'outcome') return `${e.reason} · ${e.day}`
  const folder = narrow ? outcomeFolder(e) : undefined
  return [e.local.slug ? e.reason : undefined, e.day, folder].filter(Boolean).join(' · ')
}

// First five lines of the local raw text or note; an outcome with none says where it ran and when. The slug and
// subgoal are in the title, so they are not repeated; no detail is no line.
export function rowDetail(e: Entry): string[] {
  const raw = e.local.text ?? e.local.note
  if (!raw && e.kind === 'outcome') {
    const at = new Date(e.ts).toISOString().slice(11, 16) + ' UTC'
    // The folder's own name is in the title or line 2; the detail says only where it sits (its parent).
    const parent = e.local.path?.replace(/\/+$/, '').split('/').slice(0, -1).join('/') || undefined
    return [[at, parent ? `.harness-run/ in ${parent}` : '.harness-run/'].join(' · ')]
  }
  return raw ? raw.split('\n').slice(0, 5) : []
}

// A ready-to-file bug body; raw text stays on this machine unless the person pastes it.
export function copyBody(e: Entry, count = 1): string {
  return [
    `skill: ${targetOf(e)}`,
    `reason: ${e.reason}`,
    ...(count > 1 ? [`count: ${count}`] : []),
    `day: ${e.day}`,
    `version: ${e.version ?? '-'} · Claude Code ${e.cc ?? '-'}`,
    `text:`,
    e.local.text ?? e.local.note ?? [e.local.slug, e.local.subgoal].filter(Boolean).join(' '),
  ].join('\n')
}
