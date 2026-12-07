#!/usr/bin/env node
// portfolio:manage engine. Run from the workspace root; every subcommand prints one JSON object.
//   layout                         which workspace paths exist / are missing; touches nothing
//   layout also lists `legacy` [{from, to}]: template files still under their old Korean names
//   scaffold                       creates what the eight-step flow needs and the workspace lacks:
//       sources/선정.md, template/analysis.md (catalog's Palette/Type/Voice), template/next-render.md,
//       snapshot/render/, feedback/; first renames template/분석.md → analysis.md and
//       template/다음렌더-지침.md → next-render.md (NFC or NFD), printed as `renamed`;
//       before that, every decomposed (NFD) name in the workspace is renamed to NFC (`nfc_renamed`;
//       a name whose NFC form exists is left and listed in `nfc_conflicts`)
//   sync [--write]                 portfolio-skeleton.md slots (`key: value` under a `## … @sN` heading) against
//       portfolio-deck.mdx: { missing, different, slide_missing, deck_only }; written only with --write (a slide is never created, a deck_only slot never removed)
//   verify-build                   each skeleton slot's text is in build/deck.pptx; `[x]{sup}` marks and picture files exist
//   layout also lists `optional` (feedback, decisions, style, stable, scripts: present | absent) and `warnings`
//       for a stray deck.*.mdx in the root; snapshot --kind resume keeps snapshot/resume/resume-vX.Y.Z
//   selection                      sources/선정.md rows (글감 · 쓰임 본문|부록|제외 · 쪽 · 이유 · 대표)
//   keep-render --version vX.Y.Z   build/pages/*.png → snapshot/render/deck-vX.Y.Z/pages/ + 검토.md
//   snapshot --kind skeleton|deck --level major|minor|patch --note <text> [--by <who>] [--date YYYY-MM-DD]
//       skeleton: copies it to snapshot/skeleton/skeleton-v<cur>/, bumps `version:`, adds the history
//       line under it (`(date, <by> 결정)` with --by, `(date)` without: it never names a decider not given) and one row to snapshot/README.md; deck: its own count (newest deck-v* + level),
//       deck.mdx + assets/ + NOTES.md into snapshot/deck/deck-v<new>/, one row in the `## deck` table
//   renumber --map "3:4,4:3" [--file skeleton.md] [--dry-run] [--force]
//       (written only when verify finds no problem, or with --force; fenced code is left alone;
//       a target page the map leaves in place is refused)
//       one pass over headings `## N`, `N쪽`, `N·M쪽`, `N~M쪽` and every `쪽` table column, then moves
//       the page sections into the new order and verifies; history lines (`vX.Y.Z 변경`, `vX.Y.Z(`,
//       and the same quoted with `>`) are left as written
//   verify [--file skeleton.md]    heading numbers ascending; every page reference points at a heading
//   compare --before <scores.json> --after <scores.json>
//       per-item change between two `{ "<item>": <score> }` files scored with the same rubric;
//       names every item that dropped and the verdict (better | worse | mixed | same);
//       with --claims-before/--claims-after (two `claims` outputs) a claim that lost its ground makes it worse
//   claims [--file skeleton.md | --file deck.mdx]   (deck.mdx: one page per `## @sN`, cites in its comment)
//       each page's figures and reason sentences against the material its `글감:` line cites:
//       problems (uncited, unknown_id, not_in_material, unsupported = `근거 없음`, to_confirm = a reason
//       the items do not say; a leading slot label such as `해결:` is not a reason), listed (본인 확인,
//       user-stated, tone phrases, confirmed = a figure only a 확정사실.md line states), unused_results (figures
//       in cited items no page carries), uncited_items, settled (확정사실.md `## 서술 기준`/`## 구조` lines),
//       settled_note when 확정사실.md has neither section (settle prints it too). Ledger items: any grade (A1, B2, C3)
//   settle --findings <file>       feedback findings against 확정사실.md: <file> is a JSON array of {id, text}
//       inside the workspace; {kept, settled}: a finding is settled ({finding, line, share}) when it shares
//       >= 3 word stems with a `## 서술 기준`/`## 구조` line of >= 3 stems and >= half of that line's stems;
//       `## 정정` lines are never matched; no 확정사실.md → all kept
//   round --input <file | ->       records one round of the collect → build loop as snapshot/rounds/round-N.json
//       (the schema's one owner; SKILL.md cites this block). <file> is a path inside the workspace, `-` is stdin.
//       input  { round: N>=1, n: >=1 (round <= n), steps: [{ step: 1-7, criteria: non-empty, verdict: pass|fail|skipped,
//                by: actor | judge | command name, reason?, id?: criterion id (no slash, no whitespace; the same
//                id every round for the same criterion) }] (exactly seven entries, steps 1-7 once each),
//                feedback?: [{ id, text }] (the kept findings after settle), feedback_mode: panel | single-context
//                (required when feedback is non-empty, how `feedback` ran; null or absent otherwise),
//                blocked?: reason }  (steps[].answered_by?: user | noah | proposal, steps 2-4 only: who settled the
//                user-wait; `waiting_user` is refused: a user-wait never ends a round)
//       refused before anything is written: empty criteria or `by`, steps other than 1-7 once each, round > n, an
//       existing round-N.json (never overwritten), N>1 with no round-(N-1).json, a round-(N-1).json that is not a
//       record (object with round N-1, integer n, steps array, gate.gaps array of strings, feedback { mode, ids }
//       or the legacy array of {id}), and an n different from round-(N-1).json's (n is fixed across one loop)
//       the caller never supplies a derived field; node computes them from round-(N-1).json and the workspace:
//       record { round, n, started_from: { gaps, feedback }  (round N-1's gate.gaps and feedback ids; empty in
//                round 1),
//                steps (as given, criteria trimmed),
//                gate: { verdict: { "<step>": fail > skipped > pass },
//                        gaps: ["s<step>/<id>"] (or s<step>/<criteria, whitespace collapsed> when no id) for every
//                        fail or skipped step, deduplicated; skipped is never pass,
//                        diff: { resolved: in N-1 not now, carried: in both, new: now only },
//                        clauses: { no_new_gap, no_new_feedback, no_file_changed } | null },
//                changed: workspace files (sorted, relative) added, removed or with other bytes (sha256) than in
//                         snapshot/rounds/end-(N-1).json, the manifest written when round N-1 was recorded; a touch
//                         is not a change; leaves out snapshot/rounds/ and the --input file; [] in round 1 (a
//                         round N-1 recorded before end manifests existed falls back to mtime),
//                stop_reason, continue, feedback: { mode: panel | single-context | null, ids: [finding ids in
//                input order] } (round N-1 written as the legacy [{ id, text }] array is read the same),
//                blocked? }
//       clauses are evaluated only from round 2 on (null in round 1):
//       no_new_gap = diff.new is empty; no_new_feedback = every feedback id was already in N-1; no_file_changed =
//       changed is empty. nothing_new fires when ANY ONE of the three holds; the gate records each.
//       stop_reason, first match wins: blocked > nothing_new > n_reached (round >= n) > null; continue is true only for null
//       also writes snapshot/rounds/end-N.json ({ path: sha256 } of the workspace as the round left it)
//       prints { round, rounds: count of round-*.json, stop_reason, continue, gaps }
//   intake --feedback <file> [--round N]   the findings one portfolio:feedback output gives the round, parsed in node:
//       ids from the 개선 우선순위 items' `근거: <ID>` and (panel mode) the Clashes entries marked survived, text from
//       the appendix line starting with the ID; id is `<ID>#<sha256(text)[0:8]>` (IDs restart every run, the hash
//       keeps a reworded finding new). A dropped clash is not consumed; a priority citing no ID is in not_consumed.
//       mode: single-context when the Clashes block says 패널 미실행 or is absent, else panel. With --round N also
//       writes snapshot/rounds/findings-N.json (the `settle --findings` input). Prints { mode, findings, not_consumed, written? }.
//   step --input -                 records one step entry as it happens into snapshot/rounds/steps-N.json, stamped with
//       the engine's time: { round, step, criteria, id? } (criteria phase) then { round, step, verdict, by, reason?, answered_by? }
//       (verdict phase). Refused: a verdict before its criteria or twice, criteria for step s+1 before step s's
//       verdict, a step out of 1-7 order, a round already recorded. Prints { round, steps, next: { step, needs } | null }.
//       `round` with no `steps` in its input reads steps-N.json (seven verdicts required) and records gate.order
//       'recorded' with each step's criteria_at and verdict_at; steps given in the input record gate.order 'caller'.
//   chapter-review --round N --chapter K [--pages A-B] --mode subagent|single-context --findings <file>
//       records one step-3 review of chapter K (skeleton pages A-B, given with its first review) into
//       snapshot/rounds/chapters-N.json, apart from round-N.json: engine time, the findings parsed from the
//       reviewer's output (one per line starting with an ID such as R1, as intake reads them), the sha256 of the
//       chapter's text, and mode (the caller's word: the engine cannot tell another agent from the same one).
//       Closed = no findings or the 3rd review. Refused: chapter K before K-1 is closed, a review of a closed
//       chapter (so a 4th), overlapping pages, a round already recorded, review text with neither
//       an ID line nor `없음`. `--reopen --answers ID[,ID]` records one more review of a closed chapter edited since its last
//       review (once per chapter per round) and closes it again; each ID must be a finding of the round's recorded
//       whole review (`whole-review`), an empty or unknown one is refused. `step` refuses step 3's pass unless every page of the skeleton
//       is in a closed chapter of this round, and every recorded chapter (trailing `## 남은 검수` included) still hashes as reviewed.
//       `step` also refuses to start or pass step 3 while step 2's verdict is fail.
//   whole-review --round N --target skeleton|deck --mode subagent|single-context --findings <file>
//       records the review that spans chapters (step 3's whole review: `skeleton`; step 6's review of the deck
//       source: `deck`) into snapshot/rounds/whole-N.json: the IDs parsed as chapter-review does, mode, engine time.
//       One per target per round; `없음` records none.
//   round --read                   the read form: { rounds, last: { round, stop_reason, continue } | null, items: [one per
//       round-N.json in round order: { round, n, verdict, gaps, diff, clauses, changed, stop_reason, continue,
//       feedback, answered?: { "<step>": answered_by }, waiting_user? (older records), blocked? }] }, from the files alone; writes nothing
//   round also writes the round's record folder snapshot/rounds/round-NN/ (never overwriting a file): the
//       skeleton of that round, feedback.md (previous vs this version), feedback-before/after.json,
//       pattern-a/b.json, compare.json, noah.md (the user-proxy verdict, written apart every round),
//       overrides.md and report.md (every edit carries source, evidence file and reason). Files that
//       already exist beside the record (rounds/feedback-N.md) are copied in; the rest are templates.
//   round-check --round N          the record folder read back: `unfilled` files still templates, and `problems`:
//       a report edit row with no source/evidence/reason, a rejected finding with no reason, an empty
//       section or verification line, noah.md with no 판정
//   snapshot --stable [--note <text>] [--date YYYY-MM-DD]
//       freezes skeleton + deck source + resume sources + style/ into stable/<date>-skeleton-v<ver>/ (files
//       read-only, never overwritten) and appends a row (date, versions, note) to stable/README.md
//   questions --add --text <q> [--page N] [--date D]   appends `- [ ] D · N쪽 · q` to docs/확인할-것.md
//   questions --read               { open, answered }: answered ones are lines `- [x] … → 답: …`
//   layout also lists `known` (style files, consensus, decisions, stable, docs/확인할-것.md), `safe_area` from
//       style/레이아웃.md, and warns on a broken analysis/ link and on CLAUDE.md/style/*.md naming an engine
//       path (`…/skills/<skill>/scripts/<file>`) that does not exist
// A page heading is `## N`, `## N.`, `## N)` or `## N쪽`. A `# ` chapter heading bounds a block: pages
// sort inside their block, and blocks holding pages sort by their first page; other sections stay put.
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'

// Containment on real paths: a symlink inside the workspace that points out is outside. A path that does
// not exist yet resolves through its nearest existing ancestor; a dangling symlink counts as outside.
function realPath(p) {
  const rest = []
  let cur = resolve(p)
  for (;;) {
    try { return join(realpathSync(cur), ...rest.reverse()) } catch {
      let link = false
      try { link = lstatSync(cur).isSymbolicLink() } catch { /* not there */ }
      const up = dirname(cur)
      if (link || up === cur) return null
      rest.push(basename(cur))
      cur = up
    }
  }
}
function insideRoot(root, p) {
  const base = realPath(root)
  const real = realPath(p)
  if (base === null || real === null) return false
  const rel = relative(base, real)
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}
function assertInside(root, p) {
  if (!insideRoot(root, p)) throw new Error(`${relative(root, resolve(p))} must be a path inside the workspace root ${root}`)
}

// A Korean name synced or copied from macOS (iCloud, zip, rsync) is stored decomposed (NFD) and Linux
// matches names byte for byte: every workspace path is looked up in both forms, NFC first. The NFC
// path is returned when neither exists, so a new file is written composed.
export function at(base, ...parts) {
  const rel = join(...parts)
  for (const form of ['NFC', 'NFD']) {
    const p = join(base, rel.normalize(form))
    if (existsSync(p)) return p
  }
  return join(base, rel.normalize('NFC'))
}

// Workspace names, prefixed by what they build (portfolio-*, resume-*) and in English for the template
// folder's working files. A workspace started before 2.14 has the old names: every command reads
// either, layout reports the old ones as `legacy`, and `scaffold` renames them.
export const SKELETON = 'portfolio-skeleton.md'      // the design; every wording change starts here
export const DECK = 'portfolio-deck.mdx'             // build source carried over from the skeleton
export const ANALYSIS = 'template/analysis.md'       // step 5: Palette, Type, Voice, style rules, figure colours
export const NEXT_RENDER = 'template/next-render.md' // step 7: render problems held for the next render
export const RESUME_DECK = 'resume-deck.mdx'        // step 9's build source, designed in resume-skeleton.md
export const LEGACY_NAMES = { [SKELETON]: 'skeleton.md', [DECK]: 'deck.mdx', [RESUME_DECK]: 'resume.md', 'CLAUDE.md': 'README.md',
  [ANALYSIS]: 'template/분석.md', [NEXT_RENDER]: 'template/다음렌더-지침.md' }
function legacyFound(root) {
  return Object.entries(LEGACY_NAMES).filter(([now, old]) => !existsSync(join(root, now)) && existsSync(at(root, old)))
}
// Workspace files that still name a file by its old name after it was renamed: reported, never edited
// (the user's notes). Root, template/, style/, docs/ and scripts/ only — sources/, analysis/, snapshot/,
// _archive/ and build/ are records. README.md is too common a name to search for. A name inside a longer
// one (`portfolio-deck.mdx` holds `deck.mdx`) is not a hit. (2026-11-17: template/NOTES.md still sent
// readers to 다음렌더-지침.md after scaffold renamed it.)
export function staleRefs(root) {
  const olds = Object.entries(LEGACY_NAMES)
    .filter(([now, old]) => old !== 'README.md' && existsSync(join(root, now)) && !existsSync(at(root, old)))
  if (!olds.length) return []
  const files = []
  for (const dir of ['', 'template', 'style', 'docs', 'scripts']) {
    let names = []
    try { names = readdirSync(join(root, dir)) } catch { continue }
    for (const n of names) if (/\.(md|mdx|py|mjs|js|txt)$/.test(n)) files.push(dir ? `${dir}/${n.normalize('NFC')}` : n.normalize('NFC'))
  }
  const out = []
  for (const rel of files) {
    let text
    try { text = readFileSync(at(root, rel), 'utf8').normalize('NFC') } catch { continue }
    for (const [now, old] of olds) {
      const base = old.split('/').pop().normalize('NFC')
      const re = new RegExp(`(^|[^\\w.-])${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm')
      const lines = text.split('\n').map((l, i) => re.test(l) ? i + 1 : 0).filter(Boolean)
      if (lines.length) out.push({ file: rel, old, now, lines })
    }
  }
  return out
}

// The file under its current name, else under its old one, else the current name (to be created).
export function wsFile(root, rel) {
  const now = join(root, rel)
  if (existsSync(now) || !LEGACY_NAMES[rel]) return now
  const old = at(root, LEGACY_NAMES[rel])
  return existsSync(old) ? old : now
}

const LAYOUT = ['CLAUDE.md', SKELETON, DECK, 'template.pptx', 'deck.catalog.md', 'build', 'snapshot', 'sources', 'docs/확정사실.md',
  'sources/선정.md', ANALYSIS, NEXT_RENDER]

const OPTIONAL = ['feedback', 'decisions', 'style', 'consensus', 'stable', 'scripts', 'docs/확인할-것.md']
const STYLE_FILES = ['문체.md', '표기규칙.md', '레이아웃.md', '이력서-서식.md']
const QUESTIONS = 'docs/확인할-것.md'
const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

// `…/skills/<skill>/scripts/<file>` named in the workspace guide or a style file. A literal path (/…, ~/…)
// must exist; a variable or placeholder prefix (`${CLAUDE_PLUGIN_ROOT}/`, `<portfolio 플러그인>/`) is read
// against this plugin, when the skill is one of its own.
export function enginePathWarnings(root) {
  const files = ['CLAUDE.md', ...STYLE_FILES.map(f => `style/${f}`)]
  const out = []
  for (const rel of files) {
    let text = ''
    try { text = readFileSync(at(root, rel), 'utf8') } catch { continue }
    // `=` ends the prefix too: `R=~/.claude/…/resume.py` names the path after the assignment
    for (const m of text.matchAll(/([^\s`'"()<>|,=]*)(skills\/([\w-]+)\/scripts\/[\w.-]+)/g)) {
      const tail = m[2].replace(/\.+$/, '')
      const prefix = m[1]
      const named = `${prefix}${tail}`
      if (/\/plugins\/cache\/[^/]+\/[^/]+\/\d+\.\d+\.\d+\//.test(prefix)) {
        out.push(`${rel}: names ${named}, a version-pinned plugin cache path that goes stale on update; write the command without an install path`)
      } else if (/^[/~]/.test(prefix)) {
        if (!existsSync(prefix.startsWith('~') ? join(homedir(), named.slice(1)) : named)) out.push(`${rel}: names ${named}, which does not exist on disk; write the command without an install path`)
      } else if (existsSync(join(PLUGIN_ROOT, 'skills', m[3])) && !existsSync(join(PLUGIN_ROOT, tail))) {
        out.push(`${rel}: names ${named}, but the ${m[3]} skill has no ${tail.split('/').slice(2).join('/')}`)
      }
    }
  }
  return out
}

// style/레이아웃.md `- top: 36` lines (pt) → { top, bottom, left, right }, only when all four are numbers.
export function safeArea(root) {
  let text = ''
  try { text = readFileSync(at(root, 'style', '레이아웃.md'), 'utf8') } catch { return null }
  const v = {}
  for (const k of ['top', 'bottom', 'left', 'right']) {
    const m = text.match(new RegExp(`^\\s*-\\s*${k}\\s*:\\s*(\\d+(?:\\.\\d+)?)\\s*(?:pt)?\\s*$`, 'm'))
    if (m) v[k] = Number(m[1])
  }
  return Object.keys(v).length === 4 ? v : safeAreaTable(text)
}

// The same margins from a table whose header names a 여백 (margin) column, one row per side — the
// form a workspace wrote (2026-11-20); office_render.safe_area_table reads it the same way.
const SIDES = { top: 'top', 위: 'top', bottom: 'bottom', 아래: 'bottom', left: 'left', 왼쪽: 'left', right: 'right', 오른쪽: 'right' }
export function safeAreaTable(text) {
  let col = null
  const v = {}
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (!t.startsWith('|')) { col = null; continue }
    const cells = t.replace(/^\||\|$/g, '').split('|').map(c => c.trim())
    if (col === null) {
      const i = cells.findIndex(c => ['여백', 'margin'].includes(c.toLowerCase()))
      col = i < 0 ? null : i
      continue
    }
    const side = SIDES[cells[0].toLowerCase()]
    const m = side && col < cells.length && cells[col].match(/^(\d+(?:\.\d+)?)/)
    if (m) v[side] = Number(m[1])
  }
  return Object.keys(v).length === 4 ? v : null
}

const listMd = d => { try { return readdirSync(d).filter(f => /\.md$/.test(f)).map(f => f.normalize('NFC')).sort() } catch { return [] } }
const listDirs = d => { try { return readdirSync(d, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort() } catch { return [] } }

// The template is where deck.mdx's front matter `template:` says, else the root template.pptx.
export function layout(root) {
  let template = 'template.pptx'
  try {
    const m = readFileSync(wsFile(root, DECK), 'utf8').match(/^template:[ \t]*["']?([^"'\n]+?)["']?[ \t]*$/m)
    if (m) template = m[1]
  } catch {
    // no deck source yet (it is listed missing): the one pptx under template/ stands for the template
    let under = []
    try { under = readdirSync(join(root, 'template')).filter(f => /\.pptx$/i.test(f)) } catch { /* no template/ */ }
    if (!existsSync(at(root, template)) && under.length === 1) template = `template/${under[0]}`
  }
  const paths = LAYOUT.map(p => (p === 'template.pptx' ? template : p))
  // a file under its old name is present (and listed in `legacy` below)
  const has = p => existsSync(at(root, p)) || (LEGACY_NAMES[p] !== undefined && existsSync(at(root, LEGACY_NAMES[p])))
  const out = { present: paths.filter(has), missing: paths.filter(p => !has(p)) }
  const legacy = legacyFound(root).map(([to, from]) => ({ from, to }))
  if (legacy.length) out.legacy = legacy   // old names: `scaffold` renames them
  // known folders a workspace may or may not keep: present or absent, never missing
  out.optional = { present: OPTIONAL.filter(has), absent: OPTIONAL.filter(p => !has(p)) }
  // a sync-conflict copy of a deck source in the root (`deck.conflict-….mdx`): named, left for the user
  let stray = []
  try { stray = readdirSync(root).filter(f => /^(portfolio-|resume-)?deck\..+\.mdx$/.test(f.normalize('NFC'))).sort() } catch { /* unreadable root */ }
  const warnings = stray.map(f => `${f}: a conflict copy of a deck source in the root; compare it with the real one, then move it to _archive/`)
  // analysis/ is the link to the user's raw archive outside the workspace: read-only, and a broken link is said
  try {
    if (lstatSync(join(root, 'analysis')).isSymbolicLink()) {
      const target = readlinkSync(join(root, 'analysis'))
      const ok = existsSync(join(root, 'analysis'))
      out.analysis = { link: target, ok }
      if (!ok) warnings.push(`analysis/: a broken link to ${target}; the archive is not reachable, re-link it (read-only, never copy it into the workspace)`)
    }
  } catch { /* no analysis/ */ }
  warnings.push(...enginePathWarnings(root))
  if (warnings.length) out.warnings = warnings
  const styleDir = at(root, 'style')
  out.known = {
    style: STYLE_FILES.filter(f => existsSync(join(styleDir, f.normalize('NFC'))) || existsSync(join(styleDir, f.normalize('NFD')))),
    consensus: listMd(at(root, 'consensus')), decisions: listMd(at(root, 'decisions')),
    stable: listDirs(at(root, 'stable')),
  }
  const sa = safeArea(root)
  if (sa) out.safe_area = sa
  const replaced = scriptReplacements(root)
  if (replaced.length) out.scripts = replaced
  return out
}

// What a workspace script run after the build did, and the line that does it inside the build.
// Measured 2026-11-17: the same deck source lost 15 of 31 pages to the user's hand-finished build
// while it leaned on such scripts, and won 11 / lost 3 once their work was written in deck.mdx.
const SCRIPT_JOBS = [
  { job: 'moves shapes by their names', test: /\bLAYOUT\s*=\s*\{|"(TextBox|Picture|Rectangle) \d+"/,
    instead: '`place:` on that slide, slot ids from `deck.py shapes --deck <deck> --pages N` (shape name → slot)' },
  { job: 'deletes `[ … ]` captions and grows the picture', test: /drop_captions|'\[ …? ?\]'|캡션을 지우/,
    instead: '`captions: into-picture` in the front matter' },
  { job: 'sets a picture under the text above it', test: /fit_pictures|GAP\s*=|그림을 그 아래/,
    instead: '`panel_margin: <pt>` in the front matter; render measures the text and keeps each picture 10pt under it' },
  { job: 'raises footnote numbers', test: /superscript|윗첨자|baseline="30000"/,
    instead: '`[1)]{sup}` right after the word' },
  { job: 'recolours runs', test: /WHITEN|GREY\d*|lumMod|schemeClr/,
    instead: '`[글]{#RRGGBB}` on the run' },
  { job: 'turns off the Hangul–Latin autospace in the PDF', test: /ParaIsCharacterDistance/,
    instead: 'nothing: deck-builder render already does it' },
  { job: 'strips alt text / checks AI traces', test: /AI-generated|strip_alt|check_ai_traces|흔적/,
    instead: 'nothing: build and render run the final AI-trace check' },
  { job: 'formats the resume after its build', test: /\.docx[\s\S]*<?w:(sz|spacing|ind)\b|<?w:(sz|spacing|ind)\b[\s\S]*\.docx/,
    instead: 'resume front matter `look:`, `spacing:`, `keep:` (resume-builder)' },
]
export function scriptReplacements(root) {
  let names = []
  try { names = readdirSync(join(root, 'scripts')).filter(f => /\.(py|mjs|js|sh)$/.test(f)).sort() } catch { return [] }
  const out = []
  for (const f of names) {
    let text = ''
    try { text = readFileSync(join(root, 'scripts', f), 'utf8') } catch { continue }
    const jobs = SCRIPT_JOBS.filter(j => j.test.test(text)).map(({ job, instead }) => ({ job, instead }))
    if (jobs.length) out.push({ script: `scripts/${f}`, jobs })
  }
  return out
}

// The parts of the eight-step flow a workspace may still lack, created empty and never overwritten:
// step 2's selection table, step 5's template analysis (catalog's Palette, Type and Voice copied in),
// and the folders steps 7 and 8 keep per deck version.
const SELECTION_HEAD = '# 선정\n\n| 글감 | 쓰임 | 쪽 | 이유 | 대표 |\n|---|---|---|---|---|\n'
const NEXT_RENDER_HEAD = ['# next-render', '',
  '미리보기나 PowerPoint에서 발견한 문제를 모아 두는 곳. 다음 빌드 전에 모두 반영하고, 반영한 줄의 마지막 칸에 반영일과 덱 버전을 쓴다.', '',
  '| 쪽 | 칸 | 증상 | 확인 | 적용 |', '|---|---|---|---|---|', ''].join('\n')
// style/: the user's fixed rules, empty templates with their headings. Read before any sentence is written
// (voice, notation), by deck-builder (layout) and by resume-builder (resume format).
const STYLE_TEMPLATES = {
  '문체.md': ['# 문체', '', '## 규칙', '', '- ', '', '## 내 문단', '',
    '내가 직접 쓴 글만 붙인다. AI가 고치거나 쓴 글은 넣지 않는다. 문단마다 어디서 가져왔는지 한 줄.', '', '- ', ''].join('\n'),
  '표기규칙.md': ['# 표기규칙', '', '## 띄어쓰기와 문장부호', '', '- ', '', '## 각주', '',
    '- 각주는 번호 표시로 쓴다: 본문 `[1]{sup}`, 같은 쪽 아래에 같은 번호의 풀이. 번호는 쪽마다 1부터.', '', '## 캡션', '', '- ', '',
    '## 용어', '', '같은 대상은 덱 전체에서 한 이름으로 부른다. deck-builder `check`가 쓰지 않는 말을 찾는다.', '',
    '| 쓰는 말 | 쓰지 않는 말 |', '|---|---|', ''].join('\n'),
  '레이아웃.md': ['# 레이아웃', '', '## 안전 영역 (pt)', '',
    '덱의 어떤 글, 그림, 사진도 이 여백을 넘지 않는다. 숫자만 쓴다 (deck-builder가 읽는다).', '',
    '- top: ', '- bottom: ', '- left: ', '- right: ', ''].join('\n'),
  '이력서-서식.md': ['# 이력서 서식', '', '## 글자와 간격', '', '| 요소 | 글자 크기 | 줄 간격 | 비고 |', '|---|---|---|---|', '',
    '## 머리글과 사진', '', '- ', '', '## ATS·파서 규칙', '', '- 파서가 먼저 읽는다: 표 안 표, 텍스트 상자, 머리글 바닥글 속 본문을 쓰지 않는다.', '- ', ''].join('\n'),
}
const QUESTIONS_HEAD = ['# 확인할 것', '',
  '한 라운드가 정하지 못한 질문. 한 줄에 하나: `- [ ] 날짜 · N쪽 · 질문`. 답은 같은 줄 끝에 ` → 답: …`을 붙이고 `[x]`로 바꾼다.', '', ''].join('\n')

// CLAUDE.md, which every Claude Code session opened in the workspace loads: the names and the first
// command, so a session that was told nothing still keeps the workspace in shape. Written only when
// the workspace has none (never over the user's own).
const WORKSPACE_GUIDE = `# 포트폴리오 작업 공간

이 폴더는 portfolio:manage 작업 공간이다. 지시가 없어도 작업을 시작할 때마다 먼저
\`manage.mjs scaffold\`를 돌린다 (옛 이름을 새 이름으로 바꾸고, 없는 부분만 만들며, 있는 파일은 덮지 않는다).
엔진 경로는 portfolio:manage 스킬이 알려 준다. 플러그인 설치 경로(버전 폴더)는 이 파일과 style/에 적지 않는다.
그다음 \`docs/확정사실.md\`와 \`docs/확인할-것.md\`(답이 달린 것)를 읽는다.

## 기본 원칙

- 안전 영역: 글, 캡션, 사진은 style/레이아웃.md의 여백을 넘지 않고 다른 상자에 닿지 않는다.
- 시인성이 먼저다: 글자 크기와 줄 간격을 줄여 맞추지 않는다. 글을 줄인다.
- 내 말투: 문장은 style/문체.md와 내가 직접 쓴 글(sources/)을 따른다. AI가 고친 글을 표본으로 쓰지 않는다.
- 이력서는 파서가 먼저 읽는다: style/이력서-서식.md의 ATS 규칙이 모양보다 앞선다.
- 산출물(덱, 이력서)에 AI나 도구의 흔적을 남기지 않는다. 빌더(deck-builder, resume-builder)의 마지막 확인으로 잡는다.

## 이름

| 파일 | 담는 것 |
|---|---|
| \`portfolio-skeleton.md\` | 포트폴리오 설계. 문구는 여기서 먼저 고친다 |
| \`portfolio-deck.mdx\` | 포트폴리오 빌드 원본 (출력 build/deck.pptx) |
| \`resume-skeleton.md\` | 이력서 설계. 사실은 portfolio-skeleton.md에서 가져온다 |
| \`resume-deck.mdx\` | 이력서 빌드 원본 (template/resume.docx → build/resume.docx, PDF) |
| \`template/analysis.md\` | 템플릿 분석: Palette · Type · Voice · 스타일 규칙 · 그림 색 |
| \`template/next-render.md\` | 렌더에서 본 문제. 다음 렌더 전에 한꺼번에 적용 |
| \`template/NOTES.md\` | 템플릿 특이사항 |
| \`docs/확정사실.md\` | 확정된 사실, 정정, 서술 기준 |
| \`docs/확인할-것.md\` | 한 라운드가 정하지 못한 질문 (날짜, 쪽). 답이 달리면 \`[x]\`로 읽는다 |
| \`style/문체.md\` | 문체 규칙과 내가 직접 쓴 문단 (AI가 고친 글은 넣지 않는다) |
| \`style/표기규칙.md\` | 띄어쓰기, 각주(번호 표시), 캡션 |
| \`style/레이아웃.md\` | 덱의 안전 영역 여백(pt). deck-builder가 읽는다 |
| \`style/이력서-서식.md\` | 글자·간격 표, 머리글과 사진, ATS·파서 규칙 |
| \`snapshot/rounds/round-NN/\` | 라운드 기록: 그 판의 skeleton, 피드백과 점수, noah 판정, override, report.md(고친 곳마다 이유) |
| \`stable/<날짜>-skeleton-v<버전>/\` | 고정한 기준본(skeleton, 덱·이력서 원본, style). README 표에 한 줄. 고치지 않는다 |
| \`consensus/<날짜>-<주제>.md\` | 토론 기록 원문. 고치지 않는다 |
| \`decisions/NN-<주제>.md\` | 정한 것과 이유 |
| \`analysis/\` | 바깥 원본 보관소로 가는 링크. 읽기만 하고 작업 공간에 복사하지 않는다 |

새 파일은 이 표의 이름을 따른다. 정리는 \`_archive/\`로 옮기고 지우지 않는다. 루트에는 skeleton과
deck(portfolio-*, resume-*)과 이 파일만 둔다.
`
// Every decomposed (NFD) file or directory name under the workspace becomes composed (NFC): Claude's
// Read/Edit tools normalize paths to NFC and cannot open the NFD name. Children go before their
// directory; a name whose NFC form already exists is left as it is and reported, never overwritten.
// A directory or entry that cannot be read or renamed is listed in `failed` ({path, code}) and the walk goes on.
export function nfcNames(root) {
  const renamed = [], conflicts = [], failed = []
  const SKIP = new Set(['.git', '.hg', '.svn', '.jj', 'node_modules'])
  const walk = (dir) => {
    let ents
    try { ents = readdirSync(dir, { withFileTypes: true }) } catch (err) { failed.push({ path: relative(root, dir).normalize('NFC'), code: err.code }); return }
    const names = new Set(ents.map(e => e.name))
    for (const e of ents) {
      if (SKIP.has(e.name)) continue
      const p = join(dir, e.name)
      if (e.isDirectory()) walk(p)
      const nfc = e.name.normalize('NFC')
      if (nfc === e.name) continue
      const rel = relative(root, p).normalize('NFC')
      if (names.has(nfc)) { conflicts.push(rel); continue }
      try { renameSync(p, join(dir, nfc)); renamed.push(rel) } catch (err) { failed.push({ path: rel, code: err.code }) }
    }
  }
  walk(root)
  return { renamed, conflicts, failed }
}

export function scaffold(root) {
  const created = []
  const nfc = nfcNames(root)
  // a file under its old Korean name is renamed, never copied: one file, its content untouched
  const renamed = legacyFound(root).map(([to, from]) => { renameSync(at(root, from), join(root, to)); return { from, to } })
  const make = (rel, body) => {
    const p = at(root, rel)
    if (existsSync(p)) return
    mkdirSync(join(p, '..'), { recursive: true })
    if (body === null) mkdirSync(p, { recursive: true })
    else writeFileSync(p, body)
    created.push(rel)
  }
  make('CLAUDE.md', WORKSPACE_GUIDE)
  // a CLAUDE.md the user already had (or the README renamed into it) keeps every line; the guide is
  // appended below it once, so the next session still reads the names and the scaffold rule
  const appended = []
  const guide = join(root, 'CLAUDE.md')
  if (!created.includes('CLAUDE.md') && !readFileSync(guide, 'utf8').includes('manage.mjs scaffold')) {
    writeFileSync(guide, readFileSync(guide, 'utf8').trimEnd() + '\n\n' + WORKSPACE_GUIDE)
    appended.push('CLAUDE.md')
  }
  make('sources/선정.md', SELECTION_HEAD)
  let catalog = ''
  try { catalog = readFileSync(join(root, 'deck.catalog.md'), 'utf8') } catch { /* no catalog yet */ }
  const section = name => (catalog.match(new RegExp(`^## ${name}\\b[^\\n]*\\n[\\s\\S]*?(?=^## |(?![\\s\\S]))`, 'm')) || [''])[0].trimEnd()
  const fromCatalog = ['Palette', 'Type', 'Voice'].map(section).filter(Boolean)
  make(ANALYSIS, ['# 템플릿 분석', '',
    ...(fromCatalog.length ? fromCatalog.flatMap(s => [s, '']) : ['(deck-builder catalog를 먼저 돌리면 Palette · Type · Voice가 여기 들어온다)', '']),
    '## 스타일 규칙', '', '- 간격 · 정렬 · 강조 방식 (템플릿에서 본 것만)', '',
    '## 그림 색', '', '- 그림(write:diagram)이 쓰는 색: Palette에서 고른다',
    '- 덱과 같은 색 계열 하나로 그린다. 한 가지 색(단색)으로만 칠하지 않는다.',
    '- 가장 중요한 부분이 한눈에 보이게 한다 (강조색은 그 부분에만).', ''].join('\n'))
  // an analysis written before the catalog existed still holds the placeholder line: fill it in place,
  // the rest of the file (style rules the user wrote) untouched
  const filled = []
  const ap = at(root, ANALYSIS)
  if (!created.includes(ANALYSIS) && fromCatalog.length && existsSync(ap)) {
    const text = readFileSync(ap, 'utf8')
    const ph = '(deck-builder catalog를 먼저 돌리면 Palette · Type · Voice가 여기 들어온다)'
    if (text.includes(ph)) { writeFileSync(ap, text.replace(ph, fromCatalog.join('\n\n'))); filled.push(ANALYSIS) }
  }
  make(NEXT_RENDER, NEXT_RENDER_HEAD)
  make('snapshot/render', null)
  make('feedback', null)   // feedback/YYYY-MM-DD.md, one review per day, ending with its fix table
  for (const [name, body] of Object.entries(STYLE_TEMPLATES)) make(`style/${name}`, body)
  make(QUESTIONS, QUESTIONS_HEAD)
  const stale = staleRefs(root)
  return { created, ...(nfc.renamed.length && { nfc_renamed: nfc.renamed }), ...(nfc.conflicts.length && { nfc_conflicts: nfc.conflicts }),
    ...(nfc.failed.length && { nfc_failed: nfc.failed }),
    ...(renamed.length && { renamed }), ...(appended.length && { appended }), ...(filled.length && { filled }),
    ...(stale.length && { stale_refs: stale }) }
}

// sources/선정.md rows: 글감 · 쓰임 (본문 | 부록 | 제외) · 쪽 · 이유 · 대표.
// a plan, draft or proposal line (or heading) states no outcome
const PLAN_LINE = /초안|최초안|계획|예정|목표|제안|후보|가정|대안|Draft|DRAFT|RFC|반복 횟수|회 반복|테스트 케이스|~~/
// a measured outcome: a duration, a rate, a share, or a before → after
// a bare arrow is a conclusion, not a measurement (bench22b's B2B passed on "약 9% → Jira의 약 10배")
const MEASURED = /\d\s*(?:ms|초|분|req\/s|건\/s|TPS|RPS)(?![과기A-Za-z])|\d[^→\n]{0,12}→\s*[^\n]{0,6}\d\s*(?:ms|초|분|%|건)|p9\d/i
// lines that discuss rather than report: cautions, deck notes, history, settings
// lock and wait settings are configuration, not an outcome (bench22b's B2B passed on "분산락 … 5초, 3초")
const NOT_OUTCOME = /주의|덱 반영|이력|미측정|거짓|타임아웃|timeout|TTL|대기 시간 \d|유지 \d|설정|최대 \d+초 대기|leaseTime|waitTime|구현 리뷰/i

// `안 씀: 149건, 14건; 3건` (or `쓰지 않음:`) in a 선정.md row's 이유: the figures that item never shows.
// The list runs to a sentence stop (`. `) or the cell; `,` and `;` both separate (a run's rows used `;`
// and only the first figure was held, 2026-11-26). A decimal point (7.5%, 2.7초) is no stop.
export function heldFigs(why) {
  const m = String(why || '').match(/(?:안 씀|쓰지 않음)\s*[:：]\s*((?:[^|.]|\.(?=\d))+)/)
  return new Set(m ? figs(m[1]) : [])
}

export function selection(root) {
  let text = ''
  try { text = readFileSync(at(root, 'sources', '선정.md'), 'utf8') } catch { return null }
  const rows = text.split('\n').filter(l => /^\s*\|/.test(l) && !/^\s*\|[\s:|-]+\|\s*$/.test(l))
    .map(l => l.split('|').slice(1, -1).map(c => c.trim()))
    .filter(c => c[0] && c[0] !== '글감')
    .map(([id, use, page, why, lead]) => ({ id, use, page, why, lead }))
  const bad = rows.filter(r => !['본문', '부록', '제외'].includes(r.use)).map(r => `${r.id}: 쓰임 "${r.use}" is not 본문 | 부록 | 제외`)
  // a 본문 row is a lead item (grade A): a B or C item supports the page its A item leads, cited
  // there, or goes to 부록 — the user's own table held 14 body rows, all A; skill builds held 25–27
  // by giving every supporting decision its own row (2026-11-24)
  for (const r of rows) {
    const g = String(r.id).match(/\/([ABC])\d+/)
    // the same holds for 부록: the user's table classified only the A items (27), so 부록 held 8, not 30
    if ((r.use === '본문' || r.use === '부록') && g && g[1] !== 'A')
      bad.push(`${r.id}: a ${r.use} row must be a grade-A lead item — this is a ${g[1]} item, which supports the page its A item leads (cite it there) or is left out`)
  }
  // the body holds chapters with a measured result: a project whose 본문 items state no measured
  // outcome (not held back with `안 씀:`, not a plan or draft line) goes to 부록 whole (three runs
  // of one skill put the unfinished B2B project in the body 3, 0 and 0 times, 2026-11-24)
  const items = readMaterial(root)
  const heldOf = r => heldFigs(r.why)
  const byProject = new Map()
  for (const r of rows.filter(r => r.use === '본문' && r.id.includes('/') && items.has(r.id))) {
    const p = r.id.split('/')[0]
    if (!byProject.has(p)) byProject.set(p, [])
    byProject.get(p).push(r)
  }
  // a weak scene (`> 장면: … (weak)`) is still an A item: 부록, never 제외 (three runs split 02/A3,
  // 02/A5 and 04/A2 between 부록 and 제외; the user kept all three in 부록, 2026-11-24)
  for (const r of rows.filter(r => r.use === '제외' && items.has(r.id))) {
    const scene = (items.get(r.id).text.match(/^>\s*장면\s*[:：].*$/m) || [''])[0]
    if (/\(weak\)/.test(scene)) bad.push(`${r.id}: its scene is a weak pass — a weak A item goes to 부록, not 제외`)
  }
  for (const [p, rs] of byProject) {
    const measured = rs.some(r => {
      const held = heldOf(r)
      return items.get(r.id).rows.some(x => !/근거 없음/.test(x.evidence) && !PLAN_LINE.test(x.evidence) && !PLAN_LINE.test(x.head || '')
        && MEASURED.test(x.evidence) && !NOT_OUTCOME.test(x.head || '') && !NOT_OUTCOME.test(x.evidence) && x.figs.some(f => !held.has(f)))
    })
    if (!measured) for (const r of rs) bad.push(`${r.id}: project ${p} states no measured result in its 본문 items — the body holds chapters with one; put the project in 부록`)
  }
  // a figure 확정사실 states that no item holds (not banned there): the drafter cannot cite or explain
  // it (three chapter runs asked what 98.1% was; its base was in the analysis increment, 2026-11-25)
  const all = [...items.values()].map(i => i.text).join('\n')
  const heldAny = new Set(rows.flatMap(r => [...heldOf(r)]))
  const factOnly = confirmedFacts(root).flatMap(c => c.figs.filter(f => !(c.banned || []).includes(f) && !all.includes(f) && !heldAny.has(f))
    .map(f => `${f} — ${c.text.slice(0, 80)}`))
  return { rows, problems: bad, fact_only: [...new Set(factOnly)] }
}

// After a render: build/pages/*.png kept under snapshot/render/deck-<v>/pages/ (build/ is regenerated
// in full), with a 검토.md holding one row per page to fill (쪽 · 본 것 · 문제 · next-render: what goes
// into template/next-render.md).
export function keepRender(root, version) {
  if (!/^v\d+\.\d+\.\d+$/.test(String(version))) throw new Error('--version vX.Y.Z (the deck version rendered) is required')
  const src = join(root, 'build', 'pages')
  let pages = []
  try { pages = readdirSync(src).filter(f => /^p-\d+\.png$/.test(f)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) } catch { /* none */ }
  if (!pages.length) throw new Error('build/pages has no previews: run deck-builder render first')
  const dir = join(root, 'snapshot', 'render', `deck-${version}`)
  mkdirSync(join(dir, 'pages'), { recursive: true })
  for (const f of pages) copyFileSync(join(src, f), join(dir, 'pages', f))
  const review = at(dir, '검토.md')
  if (!existsSync(review)) {
    writeFileSync(review, [`# 렌더 검토 · deck-${version}`, '', '| 쪽 | 본 것 | 문제 | next-render |', '|---|---|---|---|',
      ...pages.map((_, i) => `| ${i + 1} | | | |`), ''].join('\n'))
  }
  return { kept: pages.length, dir, review }
}

export function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) out[a.slice(2)] = true
      else { out[a.slice(2)] = next; i++ }
    } else out._.push(a)
  }
  return out
}

const VERSION = /^version:[ \t]*v(\d+)\.(\d+)\.(\d+)[ \t]*$/m
const CHANGE_LINE = /^\s*(?:>\s*)?v\d+\.\d+\.\d+(?:\s*변경|\s*\()/

export function bump(v, level) {
  const [a, b, c] = v
  if (level === 'major') return [a + 1, 0, 0]
  if (level === 'minor') return [a, b + 1, 0]
  if (level === 'patch') return [a, b, c + 1]
  throw new Error(`level must be major|minor|patch, got ${level}`)
}

export function snapshot(root, { kind, level, note, by, date }) {
  if (!['skeleton', 'deck', 'resume'].includes(kind)) throw new Error('kind must be skeleton|deck|resume')
  if (!note) throw new Error('--note is required')
  const skelPath = wsFile(root, SKELETON)
  const skel = readFileSync(skelPath, 'utf8')
  const m = skel.match(VERSION)
  if (!m) throw new Error(`${basename(skelPath)} has no \`version: vX.Y.Z\` line`)
  const cur = [Number(m[1]), Number(m[2]), Number(m[3])]
  const curS = `v${cur.join('.')}`
  const day = date || new Date().toISOString().slice(0, 10)
  const readme = join(root, 'snapshot', 'README.md')
  if (kind === 'deck' || kind === 'resume') return deckSnapshot(root, { kind, level, note, day, skelS: curS, readme })
  const dir = join(root, 'snapshot', kind, `${kind}-${curS}`)
  for (const p of [dir, skelPath, readme]) assertInside(root, p)
  if (existsSync(dir)) throw new Error(`${dir} exists: snapshot of ${curS} already taken`)
  // every argument is checked before anything is written: a bad --level once left the copy behind
  // and the corrected call then refused as "already taken" (2026-11-22)
  const next = `v${bump(cur, level).join('.')}`
  mkdirSync(dir, { recursive: true })
  copyFileSync(skelPath, join(dir, basename(skelPath)))

  // the history line follows the file's own form: quoted `> vX.Y.Z(날짜, 누가): …` when it already uses it
  const quoted = /^>\s*v\d+\.\d+\.\d+\(/m.test(skel)
  // `--by` names who decided; without it the line names no one (never a 본인 결정 the user did not make)
  const when = typeof by === 'string' && by.trim() ? `${day}, ${by.trim()} 결정` : day
  const line = quoted ? `> ${next}(${when}): ${note}` : `${next} 변경(${when}): ${note}`
  const updated = skel.replace(VERSION, `version: ${next}\n${line}`)
  writeFileSync(skelPath, updated)
  const head = '| 버전 | 날짜 | 장수 | 바뀐 것 |\n|---|---|---|---|\n'
  const body = existsSync(readme) ? readFileSync(readme, 'utf8') : `# 스냅샷\n\n${head}`
  writeFileSync(readme, readmeRow(body, { cur: curS, next, day, pages: pageCount(skel), note }))
  return { kind, snapshot: dir, from: curS, to: next, level, readme }
}

// The deck counts its own versions, apart from skeleton: the next one after the newest
// snapshot/deck/deck-vX.Y.Z (v1.0.0 when there is none). The folder holds that version: deck.mdx,
// assets/ when there is one, and a NOTES.md with the note; the row goes into README's `## deck` table.
// kind `resume` is the same with its own count under snapshot/resume/, copying resume-skeleton.md and
// resume-deck.mdx (whichever exist).
function deckSnapshot(root, { kind = 'deck', level, note, day, skelS, readme }) {
  const base = join(root, 'snapshot', kind)
  let names = []
  try { names = readdirSync(base) } catch { /* first deck snapshot */ }
  const vers = names.map(n => n.match(new RegExp(`^${kind}-v(\\d+)\\.(\\d+)\\.(\\d+)$`))).filter(Boolean).map(m => m.slice(1).map(Number))
  const newest = vers.sort((x, y) => y[0] - x[0] || y[1] - x[1] || y[2] - x[2])[0]
  const next = `v${(newest ? bump(newest, level) : [1, 0, 0]).join('.')}`
  const dir = join(base, `${kind}-${next}`)
  assertInside(root, dir)
  assertInside(root, readme)
  mkdirSync(dir, { recursive: true })
  const sources = kind === 'deck' ? [wsFile(root, DECK)] : ['resume-skeleton.md', RESUME_DECK].map(p => wsFile(root, p)).filter(existsSync)
  for (const f of sources) copyFileSync(f, join(dir, basename(f)))
  if (existsSync(join(root, 'assets'))) cpSync(join(root, 'assets'), join(dir, 'assets'), { recursive: true })
  writeFileSync(join(dir, 'NOTES.md'), `# ${kind}-${next}\n\n${day}. skeleton ${skelS} 반영. ${note}\n`)
  if (existsSync(readme)) writeFileSync(readme, readmeRow(readFileSync(readme, 'utf8'), { cur: next, day, note }, kind))
  return { kind, snapshot: dir, from: newest ? `v${newest.join('.')}` : null, to: next, skeleton: skelS, readme }
}

// The page count the skeleton states in its head (`28장`), else the number of page headings.
export function pageCount(skel) {
  const m = skel.split('\n').slice(0, 15).join('\n').match(/(\d+)\s*장/)
  return m ? Number(m[1]) : headings(skel).length
}

// One row for the snapshot table: into the table under a `## skeleton` (or `## deck`) heading when
// there is one, cells filled by that table's column names; else appended at the end of the file.
// A skeleton row says what the next version changes (`→ vB: …`); a deck row is that version's own note.
export function readmeRow(body, { cur, next, day, pages, note }, kind = 'skeleton') {
  const lines = body.split('\n')
  const sec = lines.findIndex(l => new RegExp(`^##\\s+${kind}\\b`, 'i').test(l))
  if (sec >= 0) {
    let h = sec + 1
    while (h < lines.length && !/^\s*\|/.test(lines[h]) && !/^#/.test(lines[h])) h++
    if (h < lines.length && /^\s*\|/.test(lines[h])) {
      let end = h
      while (end + 1 < lines.length && /^\s*\|/.test(lines[end + 1])) end++
      const cols = lines[h].split('|').slice(1, -1).map(c => c.trim())
      const tick = end > h + 1 && lines[h + 2].includes('`')
      const cell = c => (/버전/.test(c) ? (tick ? `\`${kind}-${cur}\`` : cur) : /날짜/.test(c) ? day : /장수/.test(c) ? String(pages)
        : /바뀐|한 줄|메모|내용/.test(c) ? (next ? `→ ${next}: ${note}` : note) : '')
      // newest first when the table already reads that way (its first row is the higher version)
      const ver = l => (l || '').match(/v(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number)
      const [a, b] = [ver(lines[h + 2]), ver(lines[h + 3])]
      const newestFirst = a && b && (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0
      lines.splice(newestFirst ? h + 2 : end + 1, 0, `| ${cols.map(cell).join(' | ')} |`)
      return lines.join('\n')
    }
  }
  return `${body.replace(/\n*$/, '\n')}| ${cur} | ${day} | ${pages} | → ${next}: ${note} |\n`
}

export function parseMap(s) {
  const map = new Map()
  for (const pair of String(s).split(',').map(x => x.trim()).filter(Boolean)) {
    const [a, b] = pair.split(':').map(Number)
    if (!Number.isInteger(a) || !Number.isInteger(b)) throw new Error(`bad map entry "${pair}"`)
    if (map.has(a)) throw new Error(`page ${a} mapped twice`)
    map.set(a, b)
  }
  const targets = [...map.values()]
  if (new Set(targets).size !== targets.length) throw new Error('two pages map to the same new number')
  return map
}

const HEADING = /^(##\s+)(\d+)(?=쪽|[.)\s])/
const REF = /(\d+)(?:([·~])(\d+))?쪽/g

// Lines inside a ``` or ~~~ fence are code, never a heading or a reference.
export function fenced(lines) {
  let open = null
  return lines.map(l => {
    const m = l.match(/^\s*(```|~~~)/)
    if (m && (!open || m[1] === open)) { const inside = !!open; open = open ? null : m[1]; return inside || !!open }
    return !!open
  })
}

export function headings(text) {
  const lines = text.split('\n')
  const code = fenced(lines)
  return lines.map((l, i) => !code[i] && l.match(HEADING)).filter(Boolean).map(m => Number(m[2]))
}

// Every number is looked up once against the original map, so a 3→4 and 4→3 swap cannot apply twice.
// A target that is a page the map leaves in place would make two pages share a number: refused.
export function renumber(text, map) {
  const present = new Set(headings(text))
  for (const [from, target] of map) {
    if (target !== from && present.has(target) && !map.has(target)) throw new Error(`page ${from} → ${target}: page ${target} stays, add it to the map`)
  }
  const to = n => (map.has(n) ? map.get(n) : n)
  const warnings = []
  let changes = 0
  const swap = n => { const v = to(n); if (v !== n) changes++; return v }
  let pageCol = -1
  const src = text.split('\n')
  const code = fenced(src)
  const lines = src.map((line, i) => {
    if (code[i] || CHANGE_LINE.test(line)) return line
    const h = line.match(HEADING)
    if (h) {
      // the heading's own number (and its `쪽`) is swapped once; references later in its text are swapped as refs
      pageCol = -1
      const own = h[0].length + (line.slice(h[0].length).startsWith('쪽') ? 1 : 0)
      // a block order mark `(2/3)` in a moved heading is not renumbered: listed for a hand fix
      const nth = line.match(/\((\d+)\/(\d+)\)/)
      if (nth && to(Number(h[2])) !== Number(h[2])) warnings.push(`${Number(h[2])}쪽 → ${to(Number(h[2]))}쪽 heading keeps "${nth[0]}": check it by hand`)
      return `${h[1]}${swap(Number(h[2]))}${line.slice(h[0].length, own)}${refs(line.slice(own))}`
    }
    if (/^\s*\|/.test(line)) {
      const cells = line.split('|')
      if (cells.some(c => c.trim() === '쪽')) { pageCol = cells.findIndex(c => c.trim() === '쪽'); return line }
      if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) return line
      if (pageCol >= 0 && cells[pageCol] !== undefined) {
        // the `쪽` cell is swapped once as a column; refs run on the other cells only (`3쪽` in it is not swapped twice)
        return cells.map((c, k) => (k === pageCol ? c.replace(/\d+/g, n => String(swap(Number(n)))) : refs(c))).join('|')
      }
      return refs(line)
    }
    pageCol = -1
    return refs(line)
  })
  function refs(line) {
    return line.replace(REF, (all, a, sep, b) => {
      if (!sep) return `${swap(Number(a))}쪽`
      // a `·` pair is written in ascending order after the swap (7·8쪽 stays 7·8쪽, not 8·7쪽)
      if (sep === '·') return `${[swap(Number(a)), swap(Number(b))].sort((x, y) => x - y).join('·')}쪽`
      // a range maps as the set of its pages: kept as min~max when that set is still contiguous
      const lo = Number(a), hi = Number(b)
      const pages = []
      for (let n = lo; n <= hi; n++) pages.push(to(n))
      const min = Math.min(...pages), max = Math.max(...pages)
      if (max - min + 1 !== pages.length || new Set(pages).size !== pages.length) {
        warnings.push(`range ${all} is no longer contiguous: ${[...pages].sort((x, y) => x - y).join('·')}쪽`)
        return all
      }
      if (min !== lo || max !== hi) changes++
      return `${min}~${max}쪽`
    })
  }
  return { text: reorder(lines).join('\n'), changes, warnings }
}

const H1 = /^#\s/
const pageOf = sec => { const m = sec[0].match(HEADING); return m ? Number(m[2]) : null }
const blankTail = sec => { let n = 0; while (n < sec.length - 1 && sec[sec.length - 1 - n] === '') n++; return n }

// Sorts the items whose key is not null into ascending key order, in the slots those items held;
// each slot keeps its own trailing blank lines, so blank-line rhythm does not move with an item.
function slotSort(items, key) {
  const slots = items.map((it, i) => (key(it) === null ? -1 : i)).filter(i => i >= 0)
  const sorted = slots.map(i => items[i]).sort((x, y) => key(x) - key(y))
  const out = [...items]
  slots.forEach((slot, k) => {
    const c = [...sorted[k]]
    while (c.length > 1 && c.at(-1) === '') c.pop()
    out[slot] = [...c, ...Array(blankTail(items[slot])).fill('')]
  })
  return out
}

// Pages sort inside each `# ` block in the slots pages held (unnumbered `##` sections keep their
// place); then blocks that hold pages sort by their first page, in the slots such blocks held.
function reorder(lines) {
  const code = fenced(lines)
  const h1s = lines.map((l, i) => (!code[i] && H1.test(l) ? i : -1)).filter(i => i >= 0)
  const cuts = [0, ...h1s.filter(i => i > 0)]
  const blocks = cuts.map((c, k) => [lines.slice(c, cuts[k + 1] ?? lines.length), code.slice(c, cuts[k + 1] ?? lines.length)]).map(([block, bcode]) => {
    const starts = block.map((l, i) => (!bcode[i] && /^##\s/.test(l) ? i : -1)).filter(i => i >= 0)
    if (!starts.length) return { lines: block, first: null }
    const head = block.slice(0, starts[0])
    const secs = slotSort(starts.map((s, k) => block.slice(s, starts[k + 1] ?? block.length)), pageOf)
    const pages = secs.map(pageOf).filter(n => n !== null)
    return { lines: [...head, ...secs.flat()], first: pages.length ? Math.min(...pages) : null }
  })
  const movable = b => (H1.test(b.lines[0] || '') ? b.first : null)
  return slotSort(blocks.map(b => Object.assign(b.lines, { first: movable(b) })), b => b.first).flat()
}

export function verify(text) {
  const hs = headings(text)
  const problems = []
  for (let i = 1; i < hs.length; i++) if (hs[i] <= hs[i - 1]) problems.push(`heading ${hs[i]} after ${hs[i - 1]}`)
  const known = new Set(hs)
  const all = text.split('\n')
  const code = fenced(all)
  const live = all.filter((l, i) => !code[i] && !CHANGE_LINE.test(l)).join('\n')
  for (const m of live.matchAll(REF)) {
    for (const n of [m[1], m[3]].filter(Boolean).map(Number)) if (!known.has(n)) problems.push(`${m[0]} points at no heading`)
  }
  return { headings: hs, problems }
}

// Items scored on only one side are listed apart: a rubric that changed between rounds is not a comparison.
// With two `claims` results, a claim that lost its ground (a problem the earlier round did not have)
// makes the round worse whatever the scores say.
export function compare(before, after, claimsBefore, claimsAfter) {
  const items = Object.keys(before).filter(k => k in after).map(item => ({ item, before: before[item], after: after[item], delta: after[item] - before[item] }))
  const unmatched = [...Object.keys(before), ...Object.keys(after)].filter(k => !(k in before && k in after))
  const dropped = items.filter(i => i.delta < 0).map(i => i.item)
  const rose = items.filter(i => i.delta > 0).map(i => i.item)
  let verdict = dropped.length && rose.length ? 'mixed' : dropped.length ? 'worse' : rose.length ? 'better' : 'same'
  if (!claimsBefore || !claimsAfter) return { verdict, items, dropped, unmatched }
  // a figure problem is the same problem when its kind and figure are, whatever the sentence around it
  // became; counted, so a figure that now fails in one more place is still new
  const key = p => { const f = String(p.text).match(/^(\S+) — /); return `${p.kind}|${f ? f[1] : p.text}` }
  const had = new Map()
  for (const p of claimsBefore.problems) had.set(key(p), (had.get(key(p)) || 0) + 1)
  const lostGround = claimsAfter.problems.filter(p => {
    const n = had.get(key(p)) || 0
    if (n) { had.set(key(p), n - 1); return false }
    return true
  })
  if (lostGround.length) verdict = 'worse'
  return { verdict, items, dropped, unmatched, lost_ground: lostGround }
}

// ── claims: the skeleton's claims checked against the material, both ways ──
// A page cites its material with one line `글감: <id>, <id>` (an item folder under sources/material/
// or material/, or a ledger item `NN_프로젝트/A1`). A figure is a number with a unit or a percentage.
// (a Korean particle may follow the unit: `3배가`; `12만 건` is one figure; digits glued to a name,
// `HS256`, `S3`, are not a figure)
const FIG = /(?<![A-Za-z\d.])(\d[\d,]*(?:\.\d+)?)\s*((?:[만억천]\s*)?(?:%|ms|초|분|시간|개월|일|주|배|건|명|회|개|대|원|GB|MB|KB|TB|TPS|QPS|RPS|x)|[만억천])(?![A-Za-z])/gu
const CITE = /^\s*(?:[-*]\s*)?글감\s*:\s*(.+)$/
// a sentence that gives a reason, cause or solution; grounded only when the cited items say it
const REASON = /때문|위해|위한|그래서|따라서|덕분|인해|원인|해결|선택했|결정했|판단했/
const LABEL = /^\s*[^\s:：]{1,6}\s*[:：]\s*/
// phrases the user rejected as machine-written; listed, not failed
const TONE = ['효율적으로', '획기적', '극대화', '성공적으로', '원활한', '원활하게', '시너지', '견고한', '혁신적', '함으로써', '다양한 ', '핵심적인', '도모']
// `30 → 50초`, `4~6개`: the unit after the second number belongs to the first as well
const RANGE = /(?<![A-Za-z\d.])(\d[\d,]*(?:\.\d+)?)(\s*(?:→|->|~|～|–)\s*\d[\d,]*(?:\.\d+)?\s*)((?:[만억천]\s*)?(?:%|ms|초|분|시간|개월|일|주|배|건|명|회|개|대|원|GB|MB|KB|TB|TPS|QPS|RPS|x))(?![A-Za-z])/gu
// Not a figure: a number inside a date or time (`2024-02`, `09:30`, `3/4`), and a number set apart from
// a Korean unit that is only the first syllable of the next word (`2024-02, 배치`, `3 대응`).
const PARTICLE = /^(은|는|이|가|을|를|의|에|로|도|만|와|과|씩|째|당|간|까지|부터|보다|처럼|으로)/
export const figs = s => [...String(s).replace(RANGE, '$1$3$2$3').matchAll(FIG)].filter(m => {
  const str = m.input, at = m.index
  if (at > 0 && /[-/:]/.test(str[at - 1]) && /\d/.test(str[at - 2] || '')) return false
  const after = str.slice(at + m[0].length)
  if (/[-/:]\d/.test(after.slice(0, 2)) && !/[가-힣%]/.test(m[2])) return false
  const spaced = /\s/.test(m[0].slice(m[1].length, m[0].length - m[2].length))
  if (spaced && /^[가-힣]$/.test(m[2]) && /^[가-힣]/.test(after) && !PARTICLE.test(after)) return false
  return true
}).map(m => `${m[1].replace(/,/g, '')}${m[2].replace(/\s+/g, '')}`)
const stems = s => (String(s).match(/[\p{L}\p{N}]+/gu) || [])
  .filter(w => w.length >= 2 && !REASON.test(w))
  .map(w => (/^[\p{Script=Hangul}]/u.test(w) ? w.slice(0, 2) : w.toLowerCase()))

// result.md rows: `| number | evidence source | label |`
function resultRows(text) {
  return text.split('\n').filter(l => /^\s*\|/.test(l) && !/^\s*\|[\s:|-]+\|\s*$/.test(l))
    .map(l => l.split('|').slice(1, -1).map(c => c.trim()))
    .filter(c => c.length >= 3 && c[0] && c[0] !== 'number')
    .map(([number, evidence, label]) => ({ figs: figs(number), evidence, label }))
}

export function readMaterial(root) {
  const items = new Map()
  const read = p => { try { return readFileSync(p, 'utf8') } catch { return '' } }
  const ls = d => { try { return readdirSync(d, { withFileTypes: true }) } catch { return [] } }
  for (const base of [join(root, 'sources', 'material'), join(root, 'material')]) {
    for (const e of ls(base).filter(e => e.isDirectory())) {
      if (items.has(e.name)) continue
      const parts = ['problem', 'decision', 'result', 'learned', 'meta'].map(p => read(join(base, e.name, `${p}.md`)))
      const result = parts[2]
      items.set(e.name, { id: e.name, text: parts.join('\n'), rows: resultRows(result), cited: false })
    }
  }
  for (const p of ls(join(root, 'sources')).filter(e => e.isDirectory() && /^\d+_/.test(e.name))) {
    // every grade's file (A1, B2, C3 …), not only A: a page may cite any of them. Grades are A, B, C
    // as material's ledger reads them; X_ files (topics not to use) are never items
    for (const f of ls(join(root, 'sources', p.name)).filter(e => e.isFile() && /^[ABC]\d+.*\.md$/.test(e.name))) {
      const text = read(join(root, 'sources', p.name, f.name))
      // a ledger has no result table: each line holding a figure is its row, `근거 없음` on that line marks it
      // each row keeps the heading it sits under: a figure under a draft, plan or rejected-option
      // heading is the plan's, not an outcome (claims never offers it as a result)
      let head = ''
      const rows = []
      for (const l of text.split('\n')) {
        if (/^#{1,4}\s/.test(l)) { head = l; continue }
        if (!figs(l).length) continue
        rows.push({ figs: figs(l), evidence: /근거 없음/.test(l) ? '근거 없음' : l, label: /본인 확인/.test(l) ? '본인 확인' : '', head })
      }
      const id = `${p.name.normalize('NFC')}/${f.name.match(/^[A-Z]\d+/)[0]}`
      items.set(id, { id, text, rows, cited: false })
    }
  }
  return items
}

// deck.mdx read as pages for `claims`: each `## @sN <comment>` slide is the next page (or the `N쪽`
// its comment names), its `글감: <id>, …` cites from the comment, and every slot value is a body line
// (`notes:`, pictures and `!drop` are not claims).
// The words an SVG figure shows, one line per <text> (tspans joined, tags and entities out).
export function svgLines(svg) {
  const ent = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
  return [...svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)]
    .map(m => m[1].replace(/<[^>]+>/g, ' ').replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => ent[e]).replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

// `readSvg(path)` returns a figure's source or null: with it, a slide's .svg figures are read as body
// lines too, so their figures are checked against the cited material like the slide's own text
// (2026-11-22: redrawn figures carried Jira 14 where the material says 15, and 3 tables for 11).
export function deckPages(text, readSvg = null) {
  const out = []
  let page = 0
  for (const l of text.replace(/^---\n[\s\S]*?\n---\n/, '').split('\n')) {
    const s = l.match(/^##\s+(@s\d+)\b(.*)$/)
    if (s) {
      page = Number(s[2].match(/(\d+)쪽/)?.[1] ?? page + 1)
      out.push(`## ${page}쪽 · ${s[1]}`)
      const c = s[2].match(/글감\s*:\s*([^·|]+)/)
      if (c) out.push(`글감: ${c[1].trim()}`)
      continue
    }
    if (/^#\s/.test(l)) { out.push(l); continue }
    if (!out.length) continue
    const kv = l.match(/^([A-Za-z_][\w]*):\s*(.*)$/)
    if (kv) {
      const fig = readSvg && kv[2].match(/^(\S+\.svg)(\s*\|.*)?$/i)
      if (fig) {
        const src = readSvg(fig[1])
        if (src) out.push(...svgLines(src))
        continue
      }
      if (kv[1] === 'notes' || /^!drop$|\.(png|jpe?g|svg|gif)(\s*\|.*)?$/i.test(kv[2])) continue
      // a slot whose whole value is a short label (`text6: 해결`, `text1: 문제`) is no sentence
      // (bench17: a `해결` label slot raised to_confirm; only bare lines were filtered)
      if (kv[2] && !/^[^\s\d:：.]{1,6}$/.test(kv[2].trim())) out.push(kv[2])
    } else if (l.trim()) out.push(l.trim().replace(/^[-|]\s*/, ''))
  }
  return out.join('\n')
}

// resume.md read as pages for `claims`: every `##`/`###` heading (a section, a company entry) is the
// next page; its `글감:` lines cite, its bullets are the lines.
export function resumePages(text) {
  const out = []
  let page = 0
  for (const l of text.replace(/^---\n[\s\S]*?\n---\n/, '').split('\n')) {
    if (/^#{2,3}\s/.test(l)) { out.push(`## ${++page}쪽`); continue }
    if (/^#\s/.test(l) || !page) continue
    if (l.trim()) out.push(l.trim().replace(/^[-*]\s+/, ''))
  }
  return out.join('\n')
}

// Settled writing bases and structure decisions the checks must not raise again: the lines under
// `## 서술 기준` and `## 구조` in docs/확정사실.md, handed to feedback and drift checks as they are.
export function settled(root) {
  let text = ''
  try { text = readFileSync(at(root, 'docs', '확정사실.md'), 'utf8') } catch { return [] }
  const out = []
  let on = false
  for (const l of text.split('\n')) {
    if (/^##\s/.test(l)) on = /^##\s+(서술 기준|구조)/.test(l)
    else if (on && /^\s*-\s+\S/.test(l)) out.push(l.replace(/^\s*-\s+/, '').trim())
  }
  return out
}

// A 확정사실.md that is missing, unreadable or has neither section leaves every settled decision
// unread: said, never silent.
export function settledNote(root) {
  let text
  try { text = readFileSync(at(root, 'docs', '확정사실.md'), 'utf8') } catch (e) {
    return e.code === 'ENOENT' ? 'docs/확정사실.md not found: no settled decision or confirmed fact is read'
      : `docs/확정사실.md cannot be read (${e.code || e.message}): no settled decision or confirmed fact is read`
  }
  return /^##\s+(서술 기준|구조)/m.test(text) ? undefined
    : 'docs/확정사실.md has no `## 서술 기준` or `## 구조` section: no settled decision is read; write them there'
}

// The lines of docs/확정사실.md holding a figure: facts the user confirmed, ground for a page figure
// its cited items do not carry (listed as confirmed, never not_in_material).
export function confirmedFacts(root) {
  let text = ''
  try { text = readFileSync(at(root, 'docs', '확정사실.md'), 'utf8') } catch { return [] }
  return text.split('\n').filter(l => figs(l).length).map(l => ({ figs: figs(l), banned: bannedFigs(l), text: l.trim() }))
}

// Figures a 확정사실 line rules out: struck through (~~2.7초~~), or in a clause that says not to use
// it ("2.7초는 쓰지 않는다", "4~10분과 … 금지"). A clause ends at . ; — or a bracket.
const BAN = /쓰지 않|쓰지 말|금지|말 것|빼고|빼라|안 쓴/
export function bannedFigs(line) {
  const out = new Set()
  for (const m of line.matchAll(/~~([^~]+)~~/g)) figs(m[1]).forEach(f => out.add(f))
  for (const clause of line.split(/[.;—(（)）]|\s-\s/)) if (BAN.test(clause)) figs(clause).forEach(f => out.add(f))
  return [...out]
}

// A finding re-raises a settled line when it shares >= SETTLE_MIN word stems with it and at least half
// of the line's stems; a line of fewer than SETTLE_MIN stems never matches. The best line per finding
// decides; `kept` keeps the input order and the original objects.
const SETTLE_SHARE = 0.5
const SETTLE_MIN = 3
export function settle(findings, lines) {
  const sets = lines.map(line => ({ line, st: [...new Set(stems(line))] })).filter(l => l.st.length >= SETTLE_MIN)
  const kept = []
  const out = []
  for (const finding of findings) {
    const have = new Set(stems(finding?.text ?? ''))
    let best = null
    for (const { line, st } of sets) {
      const shared = st.filter(w => have.has(w)).length
      const share = shared / st.length
      if (shared >= SETTLE_MIN && share >= SETTLE_SHARE && (!best || share > best.share)) best = { line, share }
    }
    if (best) out.push({ finding, line: best.line, share: Math.round(best.share * 100) / 100 })
    else kept.push(finding)
  }
  return { kept, settled: out }
}

// With a selection (sources/선정.md), a page citing an item marked 제외 is a problem, the reverse
// lists cover only 본문/부록 items, and items the table does not name are listed `unselected`.
// A cover, contents or appendix-attachment page by its title; the deck source keeps only `@sN`, so
// the archetypes the skeleton gives such titles are read from it (`frameSlots`).
const FRAME_TITLE = /표지|내지|목차|첨부|부록|프로필|핵심 역량|·\s*\d+장\s/
export function frameSlots(skeleton) {
  return new Set(String(skeleton || '').split('\n').filter(l => HEADING.test(l) && FRAME_TITLE.test(l))
    .flatMap(l => l.match(/@s\d+\b/g) || []))
}

export function claims(text, items, settledLines = [], sel = null, confirmed = [], frameSlots = new Set()) {
  const use = new Map((sel?.rows || []).map(r => [r.id, r.use]))
  // `안 씀: 149건, 14건` (or `쓰지 않음:`) in a row's 이유: figures that item never shows
  const held = new Map((sel?.rows || []).map(r => {
    return [r.id, heldFigs(r.why)]
  }))
  const problems = [], listed = { self_confirmed: [], user_stated: [], tone: [], confirmed: [], summary: [], in_text: [] }
  const carried = new Map()   // item id → figures some page carries
  const summary = []          // uncited lines with figures, kept for the summary check below
  const grounded = new Set()  // figures a citing page carries with ground (not `근거 없음`)
  const lines = text.split('\n')
  const pages = []
  let cur = null
  for (const l of lines) {
    const h = l.match(HEADING)
    if (h) { cur = { page: Number(h[2]), title: l, body: [], ids: [] }; pages.push(cur); continue }
    if (/^#{1,2}\s/.test(l)) { cur = null; continue }
    if (!cur || CHANGE_LINE.test(l)) continue
    const c = l.match(CITE)
    // an HTML comment is a note to the writer, and a bare slot name (`해결`, `문제`) is no sentence:
    // both were read as unsupported reasons on 10 pages of a sandbox build (2026-11-21)
    // a skeleton slot line `text6: 해결` is its value: a bare label once the key is off (two runs
    // dropped label slots to stop `해결` raising to_confirm, 2026-11-26)
    const text = l.replace(/<!--.*?-->/g, '').trim().replace(/^[a-z][a-z0-9_]*:\s*/, '')
    // a parenthetical after the ids is a note (`(새 글감 없음. 3 ~ 23쪽)`), not ids (card 188)
    if (c) cur.ids.push(...c[1].replace(/\([^)]*\)|（[^）]*）/g, '').split(/[,;]/).map(s => s.trim()).filter(Boolean))
    else if (text && !/^<!--/.test(text) && !/^[^\s\d:：]{1,6}[:：]?$/.test(text)) cur.body.push(text)
  }
  for (const p of pages) {
    const known = p.ids.filter(id => items.has(id))
    for (const id of p.ids.filter(id => !items.has(id))) problems.push({ page: p.page, kind: 'unknown_id', text: id })
    for (const id of known) items.get(id).cited = true
    for (const id of known.filter(id => use.get(id) === '제외')) problems.push({ page: p.page, kind: 'excluded', text: id })
    const ground = known.map(id => items.get(id))
    // a page citing items that state results, yet carrying none of their figures, reads as a claim
    // without evidence (blind bench 2026-11-21: the skill's deck lost pages 06, 12, 13, 14, 16, 18, 23
    // for leaving out 491/19,500, 98.1%, 4~10분, 357건/초 — all in the cited items)
    // results first: a share, a rate, a large count, then a duration — a team size or a count of 4 last
    const weight = f => (/%|\/|배/.test(f) ? 4 : 0) + (Number(f.replace(/[^\d.]/g, '')) >= 100 ? 2 : 0) + (/초|분|ms/.test(f) ? 1 : 0)
    // never offer a figure 확정사실 rules out (2026-11-22: "4~10분" went on a page the facts ban it from)
    const banned = new Set(confirmed.flatMap(c => c.banned || []))
    // a plan, draft or proposal line states no outcome (bench17 was offered a rejected rollout plan's
    // 25/50/75% and a test loop's 10000회 as results, 2026-11-22)
    const PLAN = PLAN_LINE
    // a figure the selection keeps off the deck (`안 씀: 149건` in the item's 이유): never offered, and
    // a problem wherever a page citing the item shows it, its figures included (bench17 p18 drew
    // "149건" although its own selection row said not to lead with it; user: "정상적으로 온콜이
    // 149건인게 나에게 이로울 수 없다")
    const heldBy = new Map(known.map(id => [id, held.get(id) || new Set()]))
    for (const [id, hs] of heldBy) for (const line of p.body) for (const f of figs(line)) {
      if (hs.has(f)) problems.push({ page: p.page, kind: 'held', text: `${f} — ${line} (선정.md ${id}: 안 씀)` })
    }
    const offer = ground.flatMap(it => it.rows.filter(r => !/근거 없음/.test(r.evidence) && !PLAN.test(r.evidence) && !PLAN.test(r.head || '')).flatMap(r => r.figs.filter(f => !banned.has(f) && !heldBy.get(it.id).has(f)).map(f => ({ f, s: `${f} (${it.id})` }))))
      .sort((a, b) => weight(b.f) - weight(a.f)).map(x => x.s)
    const pageFigs = p.body.flatMap(figs)
    // a cover, contents or appendix attachment shows no result of its own: the document is the
    // evidence there (three full-skeleton runs were left with 10, 14 and 19 such pages, 2026-11-26)
    const slot = (p.title || '').match(/@s\d+\b/)?.[0]
    const frame = FRAME_TITLE.test(p.title || '') || (slot && frameSlots.has(slot))
    if (offer.length && !pageFigs.length && !frame)
      problems.push({ page: p.page, kind: 'no_figure', text: `cites ${known.join(', ')} but carries none of their figures — put one on the page: ${[...new Set(offer)].slice(0, 4).join(', ')}` })
    for (const line of p.body) {
      for (const t of TONE) if (line.includes(t)) listed.tone.push({ page: p.page, phrase: t.trim(), text: line })
      const fs = figs(line)
      // a template label (`해결:`, `문제:`) is a slot name, not a reason: read what follows it
      const reason = REASON.test(line.replace(LABEL, '')) && !/\[확인 필요/.test(line)
      if ((fs.length || reason) && !known.length) {
        // a page that needs no item (a profile): a line whose every figure 확정사실.md states passes
        const facts = fs.map(f => confirmed.find(c => c.figs.includes(f)))
        if (!reason && facts.every(Boolean)) fs.forEach((f, i) => listed.confirmed.push({ page: p.page, text: `${f} — ${line}`, fact: facts[i].text }))
        else if (!reason) summary.push({ page: p.page, fs, line })
        else problems.push({ page: p.page, kind: 'uncited', text: line })
        continue
      }
      for (const f of fs) {
        const hit = ground.map(it => ({ it, row: it.rows.find(r => r.figs.includes(f)) })).find(x => x.row)
        if (!hit) {
          const fact = confirmed.find(c => c.figs.includes(f))
          // a number the cited item states outside its results (a team of 3, one server): context, listed
          const said = ground.find(it => figs(it.text).includes(f))
          if (said) { grounded.add(f); listed.in_text.push({ page: p.page, id: said.id, text: `${f} — ${line}` }) }
          else if (fact) listed.confirmed.push({ page: p.page, text: `${f} — ${line}`, fact: fact.text })
          else problems.push({ page: p.page, kind: 'not_in_material', text: `${f} — ${line}` })
          continue
        }
        if (!carried.has(hit.it.id)) carried.set(hit.it.id, new Set())
        carried.get(hit.it.id).add(f)
        const { evidence, label } = hit.row
        if (/근거 없음/.test(evidence)) { problems.push({ page: p.page, kind: 'unsupported', text: `${f} — ${line}` }); continue }
        grounded.add(f)
        if (/본인 확인/.test(label)) listed.self_confirmed.push({ page: p.page, id: hit.it.id, text: `${f} — ${line}` })
        else if (/user-stated/.test(label)) listed.user_stated.push({ page: p.page, id: hit.it.id, text: `${f} — ${line}` })
      }
      if (reason) {
        // grounded when at least half of the sentence's word stems appear in the cited items
        const own = stems(line)
        const pool = new Set(stems(ground.map(it => it.text).join('\n')))
        const share = own.length ? own.filter(s => pool.has(s)).length / own.length : 1
        if (share < 0.5) problems.push({ page: p.page, kind: 'to_confirm', text: line })
      }
    }
  }
  // a summary page (cover, contents, strengths) repeats figures a citing page grounds: listed `summary`
  for (const s of summary) {
    if (s.fs.every(f => grounded.has(f) || confirmed.some(c => c.figs.includes(f)))) listed.summary.push({ page: s.page, text: s.line })
    else problems.push({ page: s.page, kind: 'uncited', text: s.line })
  }
  // the other way: figures in cited items no page carries, and items no page cites
  const unused = []
  for (const it of items.values()) {
    if (!it.cited) continue
    for (const r of it.rows) for (const f of r.figs) if (!carried.get(it.id)?.has(f) && !/근거 없음/.test(r.evidence)) unused.push({ id: it.id, figure: f })
  }
  const chosen = it => !use.size || ['본문', '부록'].includes(use.get(it.id))
  const uncitedItems = [...items.values()].filter(it => !it.cited && chosen(it)).map(it => it.id)
  const out = { ok: problems.length === 0, pages: pages.length, problems, listed, unused_results: unused.filter(u => chosen(items.get(u.id))), uncited_items: uncitedItems, settled: settledLines }
  if (use.size) out.unselected = [...items.keys()].filter(id => !use.has(id))
  return out
}

// ── round: the record is described in the header (`round --input`) ──
const ROUNDS_DIR = 'snapshot/rounds'
const VERDICTS = ['pass', 'skipped', 'fail'] // worst last: a step's gate verdict is its worst entry
// who settled a user-wait point (steps 2, 3, and a structure change in 4): the user, else noah, else the proposal
const ANSWERERS = ['user', 'noah', 'proposal']
function checkAnsweredBy(s, where) {
  if (s.answered_by === undefined) return
  if (!ANSWERERS.includes(s.answered_by)) throw new Error(`${where}answered_by must be user, noah or proposal`)
  if (s.step < 2 || s.step > 4) throw new Error(`${where}answered_by is only for the user-wait steps 2-4`)
}
const FEEDBACK_MODES = ['panel', 'single-context']
const isInt = v => Number.isInteger(v) && v >= 1
const isText = v => typeof v === 'string' && v.trim() !== ''

function checkRoundInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('round input must be a JSON object')
  if (!isInt(input.round)) throw new Error('round must be a positive integer')
  if (!isInt(input.n)) throw new Error('n must be a positive integer')
  if (!Array.isArray(input.steps)) throw new Error('steps must be an array')
  input.steps.forEach((s, i) => {
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error(`steps[${i}] must be an object`)
    if (!Number.isInteger(s.step) || s.step < 1 || s.step > 7) throw new Error(`steps[${i}].step must be an integer 1-7`)
    if (!isText(s.criteria)) throw new Error(`steps[${i}].criteria must be a non-empty string`)
    if (!VERDICTS.includes(s.verdict)) throw new Error(`steps[${i}].verdict must be pass, fail or skipped`)
    if (!isText(s.by)) throw new Error(`steps[${i}].by must be a non-empty string`)
    if (s.reason !== undefined && typeof s.reason !== 'string') throw new Error(`steps[${i}].reason must be a string`)
    checkAnsweredBy(s, `steps[${i}].`)
    if (s.id !== undefined && (typeof s.id !== 'string' || !/^[^\s/]+$/.test(s.id))) {
      throw new Error(`steps[${i}].id must be a non-empty string without a slash or whitespace (the criterion id)`)
    }
  })
  const feedback = input.feedback ?? []
  if (!Array.isArray(feedback)) throw new Error('feedback must be an array of {id, text}')
  feedback.forEach((f, i) => {
    if (!f || typeof f !== 'object' || Array.isArray(f) || typeof f.id !== 'string' || typeof f.text !== 'string') {
      throw new Error(`feedback[${i}] must be an object with string id and string text`)
    }
  })
  if (feedback.length > 0 && !FEEDBACK_MODES.includes(input.feedback_mode)) {
    throw new Error(`feedback_mode must be ${FEEDBACK_MODES.join(' or ')} when feedback is not empty`)
  }
  if (feedback.length === 0 && input.feedback_mode != null && !FEEDBACK_MODES.includes(input.feedback_mode)) {
    throw new Error(`feedback_mode must be ${FEEDBACK_MODES.join(' or ')} when given`)
  }
  if (input.waiting_user !== undefined && input.waiting_user !== null) {
    throw new Error('waiting_user is not an input: a user-wait is answered by the user, else noah, else the proposal; record who as the step\'s answered_by (rounds.md: User-wait points)')
  }
  if (input.blocked !== undefined && input.blocked !== null && !isText(input.blocked)) throw new Error('blocked must be a non-empty string when given')
  const seen = input.steps.map(s => s.step).sort((a, b) => a - b)
  if (seen.length !== 7 || seen.some((s, i) => s !== i + 1)) {
    throw new Error(`steps must be exactly seven entries, one for each of steps 1-7 (rounds.md: the seven-step rule); got [${seen.join(', ')}]`)
  }
  if (input.round > input.n) throw new Error(`round ${input.round} is past n ${input.n}: a loop has no round beyond n (after a finished loop, give a new n ≥ ${input.round}: n counts from round 1)`)
}

// The predecessor is read as a record, never as "whatever parses": a wrong shape is refused before any .map.
function readPrevRecord(root, input) {
  const prevPath = join(root, ROUNDS_DIR, `round-${input.round - 1}.json`)
  const rel = relative(root, prevPath)
  if (!existsSync(prevPath)) throw new Error(`round ${input.round} needs ${rel} and it is missing: rounds run in order, never skipping one`)
  const bad = why => new Error(`previous record malformed: ${rel} ${why}`)
  let prev
  try { prev = JSON.parse(readFileSync(prevPath, 'utf8')) } catch (e) { throw bad(`cannot be read as JSON: ${e.message}`) }
  if (!prev || typeof prev !== 'object' || Array.isArray(prev)) throw bad('must be a JSON object')
  if (prev.round !== input.round - 1) throw bad(`field round must be ${input.round - 1}`)
  if (!isInt(prev.n)) throw bad('field n must be a positive integer')
  if (!Array.isArray(prev.steps)) throw bad('field steps must be an array')
  if (!prev.gate || typeof prev.gate !== 'object' || Array.isArray(prev.gate)) throw bad('field gate must be an object')
  if (!Array.isArray(prev.gate.gaps) || prev.gate.gaps.some(g => typeof g !== 'string')) throw bad('field gate.gaps must be an array of strings')
  // feedback is `{ mode, ids }`, or the legacy `[{ id, text }]` array
  const legacy = Array.isArray(prev.feedback)
  const prevIds = legacy ? prev.feedback.map(f => f?.id) : prev.feedback?.ids
  if (!Array.isArray(prevIds) || prevIds.some(id => typeof id !== 'string')) {
    throw bad('field feedback must be { mode, ids: [string] } or an array of objects with a string id')
  }
  // n is fixed within one loop; a finished loop (round n recorded) lets the next round open a new one with its own n
  if (prev.n !== input.n && prev.round < prev.n) throw new Error(`n ${input.n} differs from n ${prev.n} in ${rel}: n is fixed across the rounds of one loop`)
  return { prev, prevPath, prevIds }
}

// sha256 of every file under root (never following a symlink), minus the rounds folder and `skip`.
function manifest(root, skip) {
  const out = {}
  const walk = rel => {
    for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (r === ROUNDS_DIR || skip.has(r) || e.isSymbolicLink()) continue
      if (e.isDirectory()) walk(r)
      else if (e.isFile()) out[r.normalize('NFC')] = createHash('sha256').update(readFileSync(join(root, r))).digest('hex')
    }
  }
  walk('')
  return out
}

// Files added, removed or with other bytes than in `before` (a touch is not a change).
function changedFrom(before, now, skip) {
  const nfc = m => Object.fromEntries(Object.entries(m).map(([k, v]) => [k.normalize('NFC'), v]))
  before = nfc(before); now = nfc(now)
  const paths = new Set([...Object.keys(before), ...Object.keys(now)])
  return [...paths].filter(p => !skip.has(p) && before[p] !== now[p]).sort()
}

// Legacy fallback for a round N-1 recorded before end-N manifests: files whose mtime is later than `since`.
function changedSince(root, since, skip) {
  const out = []
  const walk = rel => {
    for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (r === ROUNDS_DIR || skip.has(r) || e.isSymbolicLink()) continue
      if (e.isDirectory()) walk(r)
      else if (e.isFile() && statSync(join(root, r)).mtimeMs > since) out.push(r)
    }
  }
  walk('')
  return out.sort()
}

// The findings one feedback run gives the round (rounds.md § Feedback each round), parsed from its text:
// ids from the 개선 우선순위 items' `근거: <ID>` and the Clashes entries marked survived, text from the
// appendix line that starts with the ID. The id carries a hash of that text, so an ID reused with new text
// (IDs restart every run) is a new finding. A dropped clash and a priority citing no ID are not consumed.
const FINDING_ID = /[CALRF]\d+/
export function intake(text) {
  const lines = text.split('\n')
  const blockOf = title => {
    const at = lines.findIndex(l => l.includes(`**[${title}`))
    if (at < 0) return null
    const end = lines.findIndex((l, i) => i > at && (/^\*\*\[/.test(l.trim()) || /^\*\*부록/.test(l.trim()) || l.trim() === '---'))
    return lines.slice(at + 1, end < 0 ? undefined : end).filter(l => l.trim() !== '')
  }
  const prio = blockOf('개선 우선순위')
  if (!prio) throw new Error('no [개선 우선순위 / Improvement Priorities] block: not a portfolio:feedback output')
  const clashes = blockOf('충돌') ?? []
  const mode = clashes.some(l => l.includes('패널 미실행')) || clashes.length === 0 ? 'single-context' : 'panel'
  const appendix = new Map()
  for (const l of lines) {
    const m = l.match(new RegExp(`^(${FINDING_ID.source})\\s+(.+)$`))
    if (m && !m[2].startsWith('—') && !appendix.has(m[1])) appendix.set(m[1], m[2].trim()) // `ID — who — survived` is a clash line
  }
  const ids = []
  const notConsumed = []
  for (const l of prio) {
    const m = l.match(new RegExp(`근거:\\s*(${FINDING_ID.source})`))
    if (m && appendix.has(m[1])) ids.push(m[1])
    else if (/^\s*\d+[.)]/.test(l)) notConsumed.push(l.trim())
  }
  if (mode === 'panel') {
    for (const l of clashes) {
      const m = l.match(new RegExp(`^(${FINDING_ID.source})\\s+—.*—\\s*survived\\s*$`))
      if (m && appendix.has(m[1])) ids.push(m[1])
    }
  }
  const findings = [...new Set(ids)].map(id => {
    const t = appendix.get(id)
    return { id: `${id}#${createHash('sha256').update(t).digest('hex').slice(0, 8)}`, text: t }
  })
  return { mode, findings, not_consumed: notConsumed }
}

// One step entry as it happens: criteria first, then its verdict, steps 1-7 in order. The engine stamps
// each with its own time into snapshot/rounds/steps-N.json, so the order is read from the record.
const STEP2_FAILED = 'step 3 cannot start or pass: step 2 failed'
export function step(root, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('step input must be a JSON object')
  if (!isInt(input.round)) throw new Error('round must be a positive integer')
  if (!Number.isInteger(input.step) || input.step < 1 || input.step > 7) throw new Error('step must be an integer 1-7')
  const path = join(root, ROUNDS_DIR, `steps-${input.round}.json`)
  assertInside(root, path)
  if (existsSync(join(root, ROUNDS_DIR, `round-${input.round}.json`))) throw new Error(`round ${input.round} is already recorded`)
  const list = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : []
  const cur = list.at(-1)
  const at = new Date().toISOString()
  if (input.step === 3 && list.find(s => s.step === 2)?.verdict === 'fail') throw new Error(STEP2_FAILED)
  if (input.verdict !== undefined) {
    const entry = list.find(s => s.step === input.step)
    if (!entry) throw new Error(`step ${input.step} has no criteria yet: criteria come before the verdict`)
    if (entry.verdict !== undefined) throw new Error(`step ${input.step} already has its verdict`)
    if (!VERDICTS.includes(input.verdict)) throw new Error('verdict must be pass, fail or skipped')
    if (!isText(input.by)) throw new Error('by must be a non-empty string')
    if (input.reason !== undefined && typeof input.reason !== 'string') throw new Error('reason must be a string')
    checkAnsweredBy(input, '')
    Object.assign(entry, {
      verdict: input.verdict, by: input.by.trim(), ...(input.reason !== undefined && { reason: input.reason }),
      ...(input.answered_by !== undefined && { answered_by: input.answered_by }), verdict_at: at,
    })
  } else {
    const expected = cur ? cur.step + 1 : 1
    if (cur && cur.verdict === undefined) throw new Error(`step ${cur.step} has no verdict yet: the gate comes before step ${input.step}`)
    if (input.step !== expected) throw new Error(`next step is ${expected}: steps run 1-7 in order`)
    if (!isText(input.criteria)) throw new Error('criteria must be a non-empty string')
    if (input.id !== undefined && (typeof input.id !== 'string' || !/^[^\s/]+$/.test(input.id))) throw new Error('id must be a non-empty string without a slash or whitespace')
    list.push({ step: input.step, ...(input.id !== undefined && { id: input.id }), criteria: input.criteria.trim(), criteria_at: at })
  }
  if (input.verdict === 'pass' && input.step === 3) {
    chaptersClosed(root, input.round)
  }
  if (input.verdict === 'pass' && input.step === 6) deckReviewed(root, input.round)
  mkdirSync(join(root, ROUNDS_DIR), { recursive: true })
  writeFileSync(path, `${JSON.stringify(list, null, 2)}\n`)
  const last = list.at(-1)
  const next = last.verdict === undefined ? { step: last.step, needs: 'verdict' } : last.step < 7 ? { step: last.step + 1, needs: 'criteria' } : null
  return { round: input.round, steps: list.map(s => ({ step: s.step, verdict: s.verdict ?? null })), next }
}

// Step 3's chapter reviews, apart from round-N.json: snapshot/rounds/chapters-N.json =
// { "<k>": { pages: [a, b], reviews: [{ review, at, findings: [{ id, text }], mode, sha256, closed }] } }.
// A chapter is the skeleton's page sections a..b; its text runs from page a's heading to the next heading after page b.
const CHAPTER_MODES = ['subagent', 'single-context']
const MAX_REVIEWS = 3
const chaptersPath = (root, n) => join(root, ROUNDS_DIR, `chapters-${n}.json`)

function chapterText(skel, [a, b]) {
  const lines = skel.split('\n')
  const code = fenced(lines)
  const isHead = i => !code[i] && /^#{1,2}\s/.test(lines[i]) && !/^##\s+남은 검수/.test(lines[i]) // the chapter's own 남은 검수 is part of it
  const pageAt = i => { const m = !code[i] && lines[i].match(HEADING); return m ? Number(m[2]) : null }
  const start = lines.findIndex((_, i) => pageAt(i) === a)
  const last = lines.findIndex((_, i) => pageAt(i) === b)
  if (start < 0 || last < 0 || last < start) throw new Error(`pages ${a}-${b} are not page headings of ${SKELETON} in that order`)
  const end = lines.findIndex((_, i) => i > last && isHead(i))
  return lines.slice(start, end < 0 ? undefined : end).join('\n')
}
const sha = t => createHash('sha256').update(t).digest('hex')
// a reopen review's hash is of the chapter above its last `## 남은 검수` heading (heading and all after it dropped, trailing
// blank lines trimmed), the same whether the heading existed at reopen time or was added later; the leftover-findings area
// under it is free text, and no page heading may follow it
const chapterSha = (skel, pages, reopened) => {
  const t = chapterText(skel, pages)
  if (!reopened) return sha(t)
  const lines = t.split('\n')
  const at = lines.findLastIndex(l => /^##\s+남은 검수/.test(l))
  if (at >= 0 && lines.slice(at + 1).some(l => HEADING.test(l))) throw new Error('a page heading follows `## 남은 검수` in the chapter: the list closes the chapter')
  const body = at < 0 ? lines : lines.slice(0, at)
  while (body.length && body.at(-1).trim() === '') body.pop()
  return sha(body.join('\n'))
}

// Findings in a reviewer's output: one per line starting with an ID (the appendix-line shape intake reads), counted once per ID.
// A list marker and bold around the ID are accepted (`- R4 …`, `**R1** …`).
export function reviewFindings(text) {
  const seen = new Map()
  for (const l of text.split('\n')) {
    const m = l.match(new RegExp(`^\\s*(?:[-*+]\\s+|\\d+[.)]\\s+)?(?:\\*\\*|__)?(${FINDING_ID.source})[:.]?(?:\\*\\*|__)?[:.]?\\s+(.+)$`))
    if (m && !m[2].startsWith('—') && !seen.has(m[1])) seen.set(m[1], m[2].trim())
  }
  return [...seen].map(([id, t]) => ({ id, text: t }))
}

// The reviews that span chapters, apart from chapters-N.json: snapshot/rounds/whole-N.json =
// { "skeleton"|"deck": { at, findings: [{ id, text }], mode } }, one per target per round (step 3's whole review,
// step 6's review of the deck source). `chapter-review --reopen --answers` reads the skeleton's IDs.
const WHOLE_TARGETS = ['skeleton', 'deck']
const wholePath = (root, n) => join(root, ROUNDS_DIR, `whole-${n}.json`)
const readWhole = (root, n) => (existsSync(wholePath(root, n)) ? JSON.parse(readFileSync(wholePath(root, n), 'utf8')) : {})

export function wholeReview(root, input) {
  if (!input || typeof input !== 'object') throw new Error('whole-review input must be an object')
  if (!isInt(input.round)) throw new Error('round must be a positive integer')
  if (!WHOLE_TARGETS.includes(input.target)) throw new Error(`target must be ${WHOLE_TARGETS.join(' or ')}`)
  if (!CHAPTER_MODES.includes(input.mode)) throw new Error(`mode must be ${CHAPTER_MODES.join(' or ')}: whether the reviewer was another agent is the caller's word, recorded as given`)
  if (typeof input.findings !== 'string' || input.findings.trim() === '') throw new Error('empty review — write 없음 or finding IDs')
  const path = wholePath(root, input.round)
  assertInside(root, path)
  if (existsSync(join(root, ROUNDS_DIR, `round-${input.round}.json`))) throw new Error(`round ${input.round} is already recorded`)
  const rec = readWhole(root, input.round)
  if (rec[input.target]) throw new Error(`the ${input.target} review of round ${input.round} is already recorded: one per round`)
  const findings = reviewFindings(input.findings)
  if (findings.length === 0 && input.findings.split('\n').some(l => l.trim() !== '' && l.trim().replace(/[*_\s.!。]/g, '') !== '없음')) {
    throw new Error('no finding IDs found — write R1… or 없음')
  }
  // a finding names its pages (`R1 3쪽 …`, `R1 3-5쪽 …`), so a reopen can be tied to the chapter it answers
  const named = findings.map(f => {
    // every leading page token counts: `R8 12쪽 23쪽 …`, `R1 3-5쪽, 9쪽 …`, `R8 12쪽과 23쪽 …`
    const ranges = []
    let rest = f.text
    for (let m; (m = rest.match(/^(?:[\s,·、]|과|와|및)*(\d+)(?:\s*[-~]\s*(\d+))?\s*쪽/));) {
      ranges.push([Number(m[1]), Number(m[2] ?? m[1])])
      rest = rest.slice(m[0].length)
    }
    if (!ranges.length) throw new Error(`${f.id}: name its pages first (\`${f.id} 3쪽 …\` or \`${f.id} 3-5쪽 …\`)`)
    return { ...f, pages: ranges.length === 1 ? ranges[0] : ranges }
  })
  const entry = { at: new Date().toISOString(), findings: named, mode: input.mode }
  mkdirSync(join(root, ROUNDS_DIR), { recursive: true })
  writeFileSync(path, `${JSON.stringify({ ...rec, [input.target]: entry }, null, 2)}\n`)
  return { round: input.round, target: input.target, findings: findings.length, mode: input.mode, at: entry.at }
}

export function chapterReview(root, input) {
  if (!input || typeof input !== 'object') throw new Error('chapter-review input must be an object')
  if (!isInt(input.round)) throw new Error('round must be a positive integer')
  if (!isInt(input.chapter)) throw new Error('chapter must be a positive integer')
  if (!CHAPTER_MODES.includes(input.mode)) throw new Error(`mode must be ${CHAPTER_MODES.join(' or ')}: whether the reviewer was another agent is the caller's word, recorded as given`)
  if (typeof input.findings !== 'string') throw new Error('findings must be the reviewer output text')
  const path = chaptersPath(root, input.round)
  assertInside(root, path)
  if (existsSync(join(root, ROUNDS_DIR, `round-${input.round}.json`))) throw new Error(`round ${input.round} is already recorded`)
  const rec = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
  const k = input.chapter
  const prev = rec[k - 1]
  if (k > 1 && !(prev && prev.reviews.at(-1).closed)) throw new Error(`chapter ${k - 1} is not closed: chapter ${k} comes after it (closed = no findings, or ${MAX_REVIEWS} reviews)`)
  const cur = rec[k]
  // `reopen`: a whole-review finding on a closed chapter, edited since its last review, gets one more recorded
  // review (once per chapter per round); it closes the chapter again whatever it finds
  if (input.reopen) {
    if (input.mode !== 'subagent') throw new Error('--reopen needs --mode subagent: the re-review is another agent\'s')
    // what the reopen answers: IDs of the recorded whole review (`whole-review`), never a file that says 없음
    const answers = Array.isArray(input.answers) ? input.answers : []
    if (!answers.length) throw new Error('--reopen needs --answers <ID>[,<ID>]: the whole-review finding(s) this edit answers')
    const whole = readWhole(root, input.round).skeleton
    if (!whole) throw new Error(`no whole review is recorded for round ${input.round}: record it with whole-review --target skeleton, then reopen`)
    const unknown = answers.filter(id => !whole.findings.some(f => f.id === id))
    if (unknown.length) throw new Error(`--answers ${unknown.join(', ')} is not a finding of round ${input.round}'s whole review (recorded: ${whole.findings.map(f => f.id).join(', ') || 'none'})`)
    if (whole.mode !== 'subagent') throw new Error(`round ${input.round}'s whole review was recorded as ${whole.mode}: a reopen answers another agent's review (subagent)`)
    const pagesOf = cur?.pages
    if (pagesOf && !answers.some(id => {
      const p = whole.findings.find(f => f.id === id).pages
      return (Array.isArray(p[0]) ? p : [p]).some(([a, b]) => a <= pagesOf[1] && pagesOf[0] <= b) // old records hold one [a, b]
    })) {
      throw new Error(`none of --answers ${answers.join(', ')} names a page of chapter ${k} (${pagesOf.join('-')}): answer a finding of this chapter's pages`)
    }
    if (!cur?.reviews.at(-1).closed) throw new Error(`chapter ${k} is not closed: --reopen is for a closed chapter`)
    if (cur.reviews.some(r => r.reopened)) throw new Error(`chapter ${k} was already reopened this round: one reopen per chapter`)
    if (sha(chapterText(readFileSync(wsFile(root, SKELETON), 'utf8'), cur.pages)) === cur.reviews.at(-1).sha256) throw new Error(`chapter ${k} is unchanged since its last review: edit it, then reopen`)
  } else if (cur?.reviews.at(-1).closed) throw new Error(`chapter ${k} is already closed (${cur.reviews.length} review${cur.reviews.length > 1 ? 's' : ''}): a fourth review is never recorded (a whole-review finding: --reopen after the edit)`)
  let pages = cur?.pages
  if (input.pages !== undefined) {
    const m = String(input.pages).match(/^(\d+)(?:[-~](\d+))?$/)
    if (!m) throw new Error('pages must be N or N-M')
    const given = [Number(m[1]), Number(m[2] ?? m[1])]
    if (pages && (pages[0] !== given[0] || pages[1] !== given[1])) throw new Error(`chapter ${k} was recorded with pages ${pages.join('-')}`)
    pages = given
  }
  if (!pages) throw new Error('pages (N-M) is required with a chapter\'s first review')
  for (const [j, c] of Object.entries(rec)) {
    if (Number(j) !== k && pages[0] <= c.pages[1] && c.pages[0] <= pages[1]) throw new Error(`pages ${pages.join('-')} overlap chapter ${j} (${c.pages.join('-')})`)
  }
  const hash = chapterSha(readFileSync(wsFile(root, SKELETON), 'utf8'), pages, input.reopen === true)
  const findings = reviewFindings(input.findings)
  if (input.findings.trim() === '') throw new Error('empty review — write 없음 or finding IDs')
  if (findings.length === 0 && input.findings.split('\n').some(l => l.trim() !== '' && l.trim().replace(/[*_\s.!。]/g, '') !== '없음')) {
    throw new Error('no finding IDs found — write R1… or 없음')
  }
  const reviews = cur?.reviews ?? []
  const closed = input.reopen === true || findings.length === 0 || reviews.length + 1 >= MAX_REVIEWS
  const entry = { review: reviews.length + 1, at: new Date().toISOString(), findings, mode: input.mode, sha256: hash, closed, ...(input.reopen === true && { reopened: true, answers: input.answers }) }
  rec[k] = { pages, reviews: [...reviews, entry] }
  mkdirSync(join(root, ROUNDS_DIR), { recursive: true })
  writeFileSync(path, `${JSON.stringify(rec, null, 2)}\n`)
  return { round: input.round, chapter: k, pages, review: entry.review, findings: findings.length, closed, mode: input.mode, sha256: hash, at: entry.at }
}


// Step 3 passes only when every page of the skeleton is in a closed chapter (this round's chapter reviews, whatever
// earlier rounds reviewed), and every recorded chapter's text still hashes as its last review saw it.
function chaptersClosed(root, n) {
  let skel
  try { skel = readFileSync(wsFile(root, SKELETON), 'utf8') } catch { return } // no skeleton, nothing to review
  const pages = headings(skel)
  const path = chaptersPath(root, n)
  const rec = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
  if (pages.length === 0 && Object.keys(rec).length === 0) return
  if (Object.keys(rec).length === 0) throw new Error(`step 3 cannot pass: no chapter-review recorded for round ${n}`)
  const open = Object.entries(rec).filter(([, c]) => !c.reviews.at(-1).closed).map(([k]) => k)
  if (open.length) throw new Error(`step 3 cannot pass: chapter ${open.join(', ')} not closed`)
  const missing = pages.filter(p => !Object.values(rec).some(c => p >= c.pages[0] && p <= c.pages[1]))
  if (missing.length) throw new Error(`step 3 cannot pass: pages ${missing.join(', ')} are in no reviewed chapter`)
  const stale = Object.entries(rec).filter(([, c]) => chapterSha(skel, c.pages, !!c.reviews.at(-1).reopened) !== c.reviews.at(-1).sha256).map(([k]) => k)
  if (stale.length) throw new Error(`step 3 cannot pass: chapter ${stale.join(', ')} changed after its last review (hash differs)`)
  // a reopen review is the last one: its findings are listed, not edited, so each ID must stand under the chapter's `## 남은 검수`
  for (const [k, c] of Object.entries(rec)) {
    const last = c.reviews.at(-1)
    if (!last.reopened) continue
    const text = chapterText(skel, c.pages).split('\n')
    const heading = text.findLastIndex(l => /^##\s+남은 검수/.test(l))
    const left = heading < 0 ? '' : text.slice(heading + 1).join('\n')
    const unlisted = last.findings.map(f => f.id).filter(id => !new RegExp(`\\b${id}\\b`).test(left))
    if (unlisted.length) throw new Error(`step 3 cannot pass: chapter ${k}'s reopen review found ${unlisted.join(', ')}: list each ID under its \`## 남은 검수\``)
  }
  if (!readWhole(root, n).skeleton) throw new Error(`step 3 cannot pass: no whole review recorded for round ${n} (whole-review --target skeleton)`)
}

// Step 6 passes only with the round's recorded review of the deck source (`whole-review --target deck`),
// when the workspace has a deck source at all.
function deckReviewed(root, n) {
  if (!existsSync(wsFile(root, DECK))) return
  if (!readWhole(root, n).deck) throw new Error(`step 6 cannot pass: no review of the deck source recorded for round ${n} (whole-review --target deck)`)
}

export function round(root, input, { skip = [] } = {}) {
  let recorded = null
  if (input && typeof input === 'object' && !Array.isArray(input) && input.steps === undefined && isInt(input.round)) {
    const path = join(root, ROUNDS_DIR, `steps-${input.round}.json`)
    assertInside(root, path)
    recorded = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : []
    if (recorded.length !== 7 || recorded.some(s => s.verdict === undefined)) {
      throw new Error(`no steps in the input and ${relative(root, path)} does not hold seven verdicts: record each step with \`step\` first`)
    }
    input = { ...input, steps: recorded.map(({ criteria_at, verdict_at, ...s }) => s) }
  }
  checkRoundInput(input)
  const roundsDir = join(root, ROUNDS_DIR)
  assertInside(root, roundsDir)
  assertInside(root, join(roundsDir, `round-${input.round}.json`))
  const feedback = input.feedback ?? []
  const target = join(root, ROUNDS_DIR, `round-${input.round}.json`)
  if (existsSync(target)) throw new Error(`${relative(root, target)} already exists: rounds never overwrite`)
  const { prev, prevPath, prevIds } = input.round > 1 ? readPrevRecord(root, input) : {}
  // steps given in the input take the same step 3 gate as `step` (recorded steps were gated when recorded)
  if (!recorded && input.steps.some(s => s.step === 3 && s.verdict === 'pass')) {
    if (input.steps.some(s => s.step === 2 && s.verdict === 'fail')) throw new Error(STEP2_FAILED)
    chaptersClosed(root, input.round)
  }
  if (!recorded && input.steps.some(s => s.step === 6 && s.verdict === 'pass')) deckReviewed(root, input.round)
  const startedFrom = prev ? { gaps: prev.gate.gaps, feedback: prevIds } : { gaps: [], feedback: [] }
  const steps = input.steps.map((s, i) => ({
    step: s.step, ...(s.id !== undefined && { id: s.id }), criteria: s.criteria.trim(), verdict: s.verdict, by: s.by.trim(),
    ...(s.reason !== undefined && { reason: s.reason }), ...(s.answered_by !== undefined && { answered_by: s.answered_by }),
    ...(recorded && { criteria_at: recorded[i].criteria_at, verdict_at: recorded[i].verdict_at }),
  }))
  const gaps = [...new Set(steps.filter(s => s.verdict !== 'pass').map(s => `s${s.step}/${s.id ?? s.criteria.replace(/\s+/g, ' ')}`))]
  const verdict = {}
  for (const s of steps) {
    if (VERDICTS.indexOf(s.verdict) > VERDICTS.indexOf(verdict[s.step] ?? 'pass')) verdict[s.step] = s.verdict
    verdict[s.step] ??= 'pass'
  }
  const diff = {
    resolved: startedFrom.gaps.filter(g => !gaps.includes(g)),
    carried: gaps.filter(g => startedFrom.gaps.includes(g)),
    new: gaps.filter(g => !startedFrom.gaps.includes(g)),
  }
  const skipSet = new Set(skip)
  const now = manifest(root, new Set())
  const prevManifest = join(root, ROUNDS_DIR, `end-${input.round - 1}.json`)
  const changed = !prev ? []
    : existsSync(prevManifest) ? changedFrom(JSON.parse(readFileSync(prevManifest, 'utf8')), now, skipSet)
    : changedSince(root, statSync(prevPath).mtimeMs, skipSet)
  const clauses = prev ? {
    no_new_gap: diff.new.length === 0,
    no_new_feedback: feedback.every(f => startedFrom.feedback.includes(f.id)),
    no_file_changed: changed.length === 0,
  } : null
  const nothingNew = clauses !== null && Object.values(clauses).some(Boolean)
  const last = input.round >= input.n
  const blocked = isText(input.blocked)
  const stopReason = blocked ? 'blocked' : nothingNew ? 'nothing_new' : last ? 'n_reached' : null
  const cont = stopReason === null
  const record = {
    round: input.round, n: input.n, started_from: startedFrom, steps,
    gate: { verdict, gaps, diff, clauses, order: recorded ? 'recorded' : 'caller' }, changed, stop_reason: stopReason, continue: cont,
    feedback: { mode: feedback.length > 0 ? input.feedback_mode : null, ids: feedback.map(f => f.id) },
    ...(blocked && { blocked: input.blocked }),
  }
  mkdirSync(join(root, ROUNDS_DIR), { recursive: true })
  writeFileSync(target, `${JSON.stringify(record, null, 2)}\n`)
  // the workspace as this round left it: round N+1's `changed` is measured against it
  const endPath = join(root, ROUNDS_DIR, `end-${input.round}.json`)
  assertInside(root, endPath)
  writeFileSync(endPath, `${JSON.stringify(now)}\n`)
  const rounds = readdirSync(join(root, ROUNDS_DIR)).filter(f => /^round-\d+\.json$/.test(f)).length
  const { dir: record_dir } = writeRoundDir(root, input.round)
  return { round: input.round, rounds, stop_reason: stopReason, continue: cont, gaps, record_dir }
}

// The read form: every snapshot/rounds/round-N.json in round order, summarised from the files alone.
export function readRounds(root) {
  const dir = join(root, ROUNDS_DIR)
  assertInside(root, dir)
  const files = existsSync(dir) ? readdirSync(dir).filter(f => /^round-\d+\.json$/.test(f)) : []
  const items = files.map(f => JSON.parse(readFileSync(join(dir, f), 'utf8'))).sort((a, b) => a.round - b.round).map(r => ({
    round: r.round, n: r.n, verdict: r.gate.verdict, gaps: r.gate.gaps, diff: r.gate.diff, clauses: r.gate.clauses,
    changed: r.changed, stop_reason: r.stop_reason, continue: r.continue, feedback: r.feedback,
    ...(r.steps.some(s => s.answered_by) && { answered: Object.fromEntries(r.steps.filter(s => s.answered_by).map(s => [s.step, s.answered_by])) }),
    ...(r.waiting_user && { waiting_user: r.waiting_user }), ...(r.blocked && { blocked: r.blocked }),
  }))
  const l = items.at(-1)
  return { rounds: items.length, last: l ? { round: l.round, stop_reason: l.stop_reason, continue: l.continue } : null, items }
}

// Slot text, in the skeleton and in the deck source alike: under a `## … @sN …` heading, a line
// `key: value` (key lowercase ASCII) plus the indented lines after it. Not slots: `notes`, `place`, a
// picture path, `!drop`. Returns Map(slide id -> { order: [key], slots: Map(key -> value lines) }).
const SKIP_KEYS = new Set(['notes', 'place'])
// a slide's key: its archetype id, with its page when the heading names one (`@s12 6쪽`), since one
// archetype serves several pages
const slideKey = l => {
  const h = l.match(/^##\s.*@(s\d+)\b/)
  if (!h) return null
  const p = l.match(/(\d+)\s*쪽/)
  return p ? `${h[1]} ${p[1]}쪽` : h[1]
}
// every `key:` line of a deck, picture paths and `!drop` included (slotsOf leaves those out): `slide|key`
const deckLineKeys = text => {
  const out = new Set()
  let cur = null
  for (const l of text.replace(/^---\n[\s\S]*?\n---\n/, '').split('\n')) {
    const h = slideKey(l)
    if (h) { cur = h; continue }
    if (/^#{1,2}\s/.test(l)) { cur = null; continue }
    const m = cur && l.match(/^([a-z][a-z0-9_]*):/)
    if (m) out.add(`${cur}|${m[1]}`)
  }
  return out
}
export function slotsOf(text) {
  const out = new Map()
  let cur = null
  let key = null
  for (const l of text.replace(/^---\n[\s\S]*?\n---\n/, '').split('\n')) {
    const h = slideKey(l)
    if (h) { cur = { order: [], slots: new Map() }; out.set(h, cur); key = null; continue }
    if (/^#{1,2}\s/.test(l)) { cur = null; key = null; continue }
    if (!cur) continue
    // a table row naming its slots in backticks: `| 제목 \`text4\` | value |`, or several slots matched
    // to as many cells (`| \`text11\`·\`text10\` | a | b |`) or to one cell split at ` · `
    // (an indented `| a | b |` line is a table inside a slot value, read below as its continuation)
    const row = l.match(/^\|(.*)\|\s*$/)
    if (row) {
      key = null
      const cells = row[1].split('|').map(c => c.trim())
      const ids = [...(cells[0] || '').matchAll(/`([a-z][a-z0-9_]*)`/g)].map(m => m[1]).filter(k => !SKIP_KEYS.has(k))
      // a picture range (`pic1`~`pic3`) names the slots between too
      for (const m of (cells[0] || '').matchAll(/`pic(\d+)`\s*~\s*`pic(\d+)`/g)) {
        for (let n = Number(m[1]) + 1; n < Number(m[2]); n++) if (!ids.includes(`pic${n}`)) ids.push(`pic${n}`)
      }
      if (!ids.length) continue
      let vals = cells.slice(1)
      if (ids.length > 1 && vals.length === 1) vals = vals[0].split(/\s+·\s+/)
      const paired = vals.length === ids.length
      ids.forEach((k, i) => {
        const v = (paired ? vals[i] : '').replace(/<!--[\s\S]*?-->/g, '').trim()
        // a picture slot is there whatever its cell holds (a path, `!drop`, nothing): the deck must give it a line (card 196)
        if (/^pic\d+$/.test(k)) { if (!cur.slots.has(k)) { cur.order.push(k); cur.slots.set(k, v ? [v.replace(/`/g, '')] : []) } return }
        if (!paired) return
        // not slot text: a drop, a picture path, an empty-slot note (`없음 …`)
        if (!v || /^`?!drop/.test(v) || /^`?[^\s`]+\.(png|jpe?g|svg|gif)\b/i.test(v) || /^없음(\s|\.|$)/.test(v)) return
        cur.order.push(k); cur.slots.set(k, v.split(/<br\s*\/?>|\s+\/\s+/).map(s => s.trim()).filter(Boolean))
      })
      continue
    }
    const kv = l.match(/^([a-z][a-z0-9_]*):[ \t]*(.*)$/)
    if (kv) {
      key = SKIP_KEYS.has(kv[1]) || /^!drop(\s+#.*)?\s*$/.test(kv[2]) || /\.(png|jpe?g|svg|gif)(\s*\|.*)?$/i.test(kv[2]) ? null : kv[1]
      if (key) { cur.order.push(key); cur.slots.set(key, kv[2] ? [kv[2].trim()] : []) }
    } else if (key && /^[ \t]+\S/.test(l)) cur.slots.get(key).push(l.replace(/^( {2}|\t)/, '').trimEnd())   // nesting kept
    else key = null
  }
  return out
}
// the words a slot says, without the deck's markup: `**`, `[text]{fmt}`, `<br>`, list dashes, spacing
// (a skeleton writes a line break as ` / ` and numbers a footnote `1) `; the deck splits lines and
// numbers footnotes itself; a deck line may end in `\`)
// a footnote's later lines (` / 2) …`, `<br>2) …`) lose their number too: the pptx numbers them itself
const plain = s => s.trim().replace(/(?:\s+\/\s+|<br\s*\/?>)\s*\d+\)\s+/g, ' ').replace(/\s*\[확인 필요[^\]]*\]/g, '').replace(/\\$/, '').replace(/\s+\/\s+/g, ' ').replace(/^\d+\)\s+/, '').replace(/\\(.)/g, '$1').replace(/\[([^\]]*)\]\{[^}]*\}/g, '$1').replace(/\*\*/g, '').replace(/<br\s*\/?>/g, ' ').replace(/^[-|·•]\s*/, '').replace(/\s+/g, ' ').trim()

// A skeleton slot holding an open `[확인 필요…]` while the deck's same slot carries content: the deck
// states what the skeleton still marks unconfirmed (`plain()` strips the marker, so no check sees it).
// A warning, not a gate (card 198).
export function openUnconfirmed(skelText, deckText) {
  const deck = slotsOf(deckText)
  const out = []
  for (const [sid, s] of slotsOf(skelText)) {
    for (const key of s.order) {
      const marker = s.slots.get(key).join(' ').match(/\[확인 필요[^\]]*\]/)
      const d = deck.get(sid)?.slots.get(key)
      if (marker && d && d.join('').trim()) out.push({ slide: sid, key, marker: marker[0], deck: d.join(' / ') })
    }
  }
  return out
}

// skeleton -> deck source: each skeleton slot absent from, or different in, the deck's same slide.
// Writes only with `write`: an absent slot is appended to its slide, a different one is only reported; a slide
// the deck lacks is reported and never created (structure is the user's).
// The first deck source, from the skeleton: deck.catalog.md's front matter (template, template_hash)
// and one `## @sN N쪽 · title · 글감: ids` heading per skeleton slide, in order; sync then fills the
// slots. (2026-11-22: two sandbox builds failed on ENOENT and wrote 33 headings by hand.)
export function starterDeck(root, skel) {
  let cat = ''
  try { cat = readFileSync(join(root, 'deck.catalog.md'), 'utf8') } catch {
    throw new Error('no deck source and no deck.catalog.md: run deck-builder `deck.py catalog` on the template first')
  }
  const fm = cat.match(/^---\n([\s\S]*?)\n---$/m)
  if (!fm) throw new Error('deck.catalog.md names no front matter block to start the deck from')
  // the catalog names the template as deck.py saw it; a manage workspace keeps it under template/
  // (two runs fixed `template: template.pptx` by hand, 2026-11-26)
  const front = fm[1].replace(/^(template:[ \t]*["']?)([^"'\n/]+?)(["']?[ \t]*)$/m, (all, a, f, z) =>
    !existsSync(join(root, f)) && existsSync(join(root, 'template', f)) ? `${a}template/${f}${z}` : all)
  const out = [`---\n${front}\noutput: build/deck.pptx\n---`, '']
  let cite = null
  const lines = skel.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i].match(/^##\s+(.*?)\s*@(s\d+)\b/)
    if (!h) continue
    cite = null
    for (let j = i + 1; j < lines.length && !/^#{1,2}\s/.test(lines[j]); j++) {
      const c = lines[j].match(CITE)
      if (c) { cite = c[1].trim(); break }
    }
    const title = h[1].replace(/\s*·\s*$/, '')
    out.push(`## @${h[2]} ${title}${cite ? ` · 글감: ${cite}` : ''}`, '')
  }
  return out.join('\n')
}

// `roles`: what the template can hold, read from deck.catalog.md, set against what the workspace's
// `template/roles.md` says each page kind needs (`## 필요`: 쪽 종류 | 글 | 목록 | 그림 minimums) and which
// archetype serves it (`## 대응`: 쪽 종류 | @sN, written by the skill from the template's original use).
// The engine judges nothing: it counts slots, groups equal compositions, checks the table and lists
// options for what does not fit. No page kind is named here; length is never asked.
export const ROLES = 'template/roles.md'
const mode = a => {
  const n = new Map()
  for (const x of a) n.set(x, (n.get(x) || 0) + 1)
  return [...n].sort((p, q) => q[1] - p[1] || p[0] - q[0])[0]?.[0] ?? null   // a tie: the smaller
}
export function catalogSlots(text) {
  const out = []
  let cur = null
  let fence = false
  for (const l of String(text).split('\n')) {
    if (/^```/.test(l)) { fence = !fence; continue }
    if (fence) continue
    const h = l.match(/^##\s+@(s\d+)\s*·\s*(.*?)(?:\s+\(layout:\s*([^)]*)\))?\s*$/)
    if (h) { cur = { id: `@${h[1]}`, title: h[2], layout: h[3] || '', slots: new Map() }; out.push(cur); continue }
    if (/^#{1,2}\s/.test(l)) { cur = null; continue }
    if (!cur) continue
    const row = l.match(/^\|\s*`([^`]+)`\s*\|(.*)\|\s*$/)
    if (!row) continue
    const cells = row[2].split('|').map(c => c.trim())
    if (cells.length === 3 && ['text', 'list', 'picture', 'table'].includes(cells[0])) {
      const size = cells[2].match(/(\d+(?:\.\d+)?)pt/)
      cur.slots.set(row[1], {
        id: row[1], type: cells[0], size: size ? Number(size[1]) : null,
        chars: Number(cells[2].match(/~(\d+) chars\/line/)?.[1]) || null,
        lines: Number(cells[2].match(/(\d+) lines before/)?.[1]) || 1,
      })
    } else if (cells.length === 2 && cur.slots.has(row[1])) {
      // the budget table: the 서체 cell holds the size, the 예산 cell the measured characters and lines
      const s = cur.slots.get(row[1])
      const size = cells[0].match(/(\d+(?:\.\d+)?)pt/)
      if (size) s.size = Number(size[1])
      const chars = cells[1].match(/(\d+)자/)
      if (chars) s.chars = Number(chars[1])
      const max = cells[1].match(/최대\s*(\d+)줄/)
      if (max) s.lines = Number(max[1])
      else if (/1줄|한 줄/.test(cells[1])) s.lines = 1
    }
  }
  // No 서체/예산 row for a slot (the table removed, or the slot absent from it): deck.py `slot_budget`'s
  // own rule. The size is what the slot-table's capacity cell gave, else the inherited default
  // (`Slot.eff_size` = 18pt); characters per line are the cell's `~N chars/line`; lines are the
  // cell's `N lines before the slide edge` for a list, one for a text (its frame height is not in the
  // catalog, so `slot_budget`'s row count cannot be rebuilt); the result is marked `estimated`.
  for (const a of out) for (const s of a.slots.values()) {
    if (s.type !== 'text' && s.type !== 'list') continue
    if (s.size === null) { s.size = 18; s.estimated = true }
  }
  return out
}
// A text slot below the body size is a `small` slot: a label, a tail line, a footnote cell. The body
// size is the most common size over all text and list slots of the catalog, title slots left out (ties: the smaller), so it
// is read from the template itself and does not lean on one kind of slot.
export function composition(archetypes) {
  // each archetype's title slot (its largest single text slot) is left out of the count: a title size
  // is not the body, and one big title per archetype would otherwise win a tie against the body size
  const title = new Map(archetypes.map(a => {
    const t = [...a.slots.values()].filter(s => s.type === 'text' && s.size).sort((p, q) => q.size - p.size)[0]
    return [a, t]
  }))
  const body = mode(archetypes.flatMap(a => [...a.slots.values()].filter(s => s !== title.get(a))).filter(s => (s.type === 'text' || s.type === 'list') && s.size).map(s => s.size))
  return archetypes.map(a => {
    const slots = [...a.slots.values()].map(s => ({
      id: s.id, kind: s.type === 'picture' ? 'pic' : s.type === 'text' && body && s.size && s.size < body ? 'small' : s.type,
      size: s.size, chars: s.chars, lines: s.lines, ...(s.estimated ? { estimated: true } : {}),
    }))
    const count = { text: 0, list: 0, small: 0, pic: 0, table: 0 }
    for (const s of slots) count[s.kind]++
    return { id: a.id, title: a.title, layout: a.layout, count, slots }
  })
}
// a table under `## <name>` of roles.md: cells per row, header and rule rows dropped
function mdTable(text, name) {
  const rows = []
  let on = false
  for (const l of String(text).split('\n')) {
    if (/^#{1,2}\s/.test(l)) { on = l.replace(/^#+\s*/, '').trim() === name; continue }
    if (!on || !/^\|/.test(l) || /^\|[\s:|-]+\|?\s*$/.test(l)) continue
    rows.push(l.replace(/^\||\|\s*$/g, '').split('|').map(c => c.trim()))
  }
  return rows.slice(1)
}
// what an archetype holds against a need: glyph slots (text + small), lists, pictures
const holds = (c, n) => c.text + c.small >= n.text && c.list >= n.list && c.pic >= n.pic
// options only, never a recommendation: other compositions that hold the need, and splitting the page.
// Splitting divides a need by what the archetype holds, so it applies only to kinds it has; a kind it
// has none of is listed with the archetypes that do have it (`with`), never divided by zero.
function optionsFor(arch, n, base, skip) {
  const per = c => c.text + c.small
  const have = base ? { text: per(base.count), list: base.count.list, pic: base.count.pic } : null
  const lacking = have ? ['text', 'list', 'pic'].filter(k => n[k] && !have[k]) : []
  const split = have && !lacking.length && (have.text || have.list || have.pic)
    ? { archetype: base.id, pages: Math.max(1, ...['text', 'list', 'pic'].filter(k => n[k]).map(k => Math.ceil(n[k] / have[k]))) }
    : null
  const withKind = Object.fromEntries(lacking.map(k => [k, arch.filter(a => (k === 'text' ? per(a.count) : a.count[k]) > 0).map(a => a.id)]))
  return { other: arch.filter(a => !skip.includes(a.id) && holds(a.count, n)).map(a => a.id), split, ...(lacking.length ? { with: withKind } : {}) }
}
// What each skeleton page carries, counted from its top-level bullets: a bullet with nested lines is a
// list (so is a run of bullets repeating one label), a bullet labelled as a figure a picture, any other
// bullet with a value a text. A page written
// in slot form (`text1: …`) has no such bullets and is not counted.
const FIGURE_LABEL = /^(그림|figure|picture)$/i
export function pageNeeds(text) {
  const out = new Map()
  let cur = null
  let item = null
  const close = () => { if (item) cur.items.push(item); item = null }
  // consecutive bullets repeating one label (`- 결과: a`, `- 결과: b`) are the items of one list
  const finish = () => {
    close()
    const { items, need } = cur
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      if (it.label && FIGURE_LABEL.test(it.label)) need.pic++
      else if (it.children) need.list++
      else if (it.label && items[i + 1]?.label === it.label && !items[i + 1].children) {
        while (items[i + 1]?.label === it.label && !items[i + 1].children) i++
        need.list++
      } else if (it.value) need.text++
    }
    delete cur.items
  }
  for (const l of text.replace(/^---\n[\s\S]*?\n---\n/, '').split('\n')) {
    if (/^#{1,2}\s/.test(l)) {
      if (cur) finish()
      const k = slideKey(l)
      cur = k ? { need: { text: 0, list: 0, pic: 0 }, items: [] } : null
      if (k) out.set(k, cur)
      continue
    }
    if (!cur) continue
    const b = l.match(/^-\s+(.*)$/)
    if (b) {
      close()
      // a bracketed note (`[확인 필요: …]`) or an HTML comment is not page content
      if (/^(\[|<!--)/.test(b[1])) continue
      const m = b[1].match(/^([^:：]{1,20})[:：]\s*(.*)$/)
      item = m ? { label: m[1].trim(), value: m[2].trim(), children: false } : { label: '', value: b[1].trim(), children: false }
    } else if (item && /^\s+\S/.test(l)) item.children = true
  }
  if (cur) finish()
  // a page written in slot form names its slots itself: nothing to count
  for (const [k, p] of slotsOf(text)) if (p.slots.size) out.delete(k)
  return out
}
export function readRoles(text) {
  const need = new Map(mdTable(text, '필요').map(r => [r[0], { text: Number(r[1]) || 0, list: Number(r[2]) || 0, pic: Number(r[3]) || 0 }]))
  const map = new Map(mdTable(text, '대응').map(r => [r[0], (r[1] || '').match(/@s\d+\b/g) || []]))
  return { need, map }
}
export function rolesCheck(catalogText, rolesText, skeleton = '') {
  const arch = composition(catalogSlots(catalogText))
  const byId = new Map(arch.map(a => [a.id, a]))
  // Grouping rule: two archetypes share a group when the same slot kinds are present in both (a kind
  // present or absent, not its count) and, for every kind, the group's running min and max with it
  // span at most one (`shape` is the first member, `range` the min and max). Nothing here names a template.
  const groups = []
  for (const a of arch) {
    const kindsOf = c => Object.keys(c).filter(k => c[k] > 0).join()
    // every member within one of every other: the group's running min and max with this one span <= 1
    let g = groups.find(x => kindsOf(x.shape) === kindsOf(a.count) && Object.keys(a.count).every(k => Math.max(x.range[k][1], a.count[k]) - Math.min(x.range[k][0], a.count[k]) <= 1))
    if (!g) { g = { shape: a.count, range: Object.fromEntries(Object.keys(a.count).map(k => [k, [a.count[k], a.count[k]]])), archetypes: [] }; groups.push(g) }
    for (const k of Object.keys(a.count)) g.range[k] = [Math.min(g.range[k][0], a.count[k]), Math.max(g.range[k][1], a.count[k])]
    g.archetypes.push({ id: a.id, title: a.title, slots: a.slots.map(s => `${s.id}:${s.kind}${s.size ? ` ${s.size}pt` : ''}${s.chars ? ` ${s.chars}자x${s.lines}` : ''}${s.estimated ? ' 추정' : ''}`) })
  }
  const out = { archetypes: arch.length, small: arch.reduce((n, a) => n + a.count.small, 0), groups }
  const pages = skeleton ? slotsOf(skeleton) : new Map()
  const used = [...pages.keys()].map(k => ({ key: k, id: `@${k.split(' ')[0]}` }))
  const hasRoles = rolesText !== null && rolesText !== undefined
  const { need, map } = readRoles(hasRoles ? rolesText : '')
  if (!hasRoles) out.problems = [`no ${ROLES}: the skill writes its 대응 table from \`history\` and \`basis\` before drafting; page kinds cannot be matched`]
  const kinds = [...new Set([...need.keys(), ...map.keys()])]
  if (hasRoles) { out.matched = []; out.unmatched = [] }
  for (const kind of hasRoles ? kinds : []) {
    // the 필요 table is the user's own minimum, read only when they wrote a row; the pages' own counts
    // are checked below (`over`)
    const n = need.get(kind) || { text: 0, list: 0, pic: 0 }
    const ids = map.get(kind) || []
    const missing = ids.filter(id => !byId.has(id))
    const short = ids.filter(id => byId.has(id) && !holds(byId.get(id).count, n))
    if (ids.length && !missing.length && !short.length) { out.matched.push({ kind, archetypes: ids }); continue }
    const reason = !ids.length ? '대응 없음' : missing.length ? `카탈로그에 없음: ${missing.join(', ')}` : `칸이 모자람: ${short.join(', ')}`
    // options only, never a recommendation: other compositions that hold it, and splitting the page
    const base = byId.get(ids.find(id => byId.has(id)))
    out.unmatched.push({ kind, need: n, reason, options: optionsFor(arch, n, base, ids) })
  }
  // The pages are the need: a page that carries more lists, pictures or text than its archetype has
  // slots for is a structure mismatch the user is asked about (the archetype is a ceiling).
  const over = []
  if (skeleton) {
    for (const [key, p] of pageNeeds(skeleton)) {
      const a = byId.get(`@${key.split(' ')[0]}`)
      if (!a) continue
      const have = { text: a.count.text + a.count.small, list: a.count.list, pic: a.count.pic }
      const exceeds = ['text', 'list', 'pic'].filter(k => p.need[k] > have[k])
      if (exceeds.length) over.push({ page: key, archetype: a.id, need: p.need, holds: have, exceeds, options: optionsFor(arch, p.need, a, [a.id]) })
    }
  }
  if (over.length) out.over = over
  // outside the table: only with a 대응 table to be outside of
  if (hasRoles) {
    const mapped = new Set([...map.values()].flat())
    const outside = used.filter(u => !mapped.has(u.id)).map(u => u.key)
    if (outside.length) out.outside = outside
  }
  // the same figure on more than one page (frame pages summarise by design and are left out); always run
  if (skeleton) {
    const frame = frameSlots(skeleton)
    const seen = new Map()
    for (const u of used) {
      if (frame.has(u.id)) continue
      const fs = new Set([...pages.get(u.key).slots.values()].flat().flatMap(figs))
      for (const f of fs) seen.set(f, [...(seen.get(f) || []), u.key])
    }
    const repeated = [...seen].filter(([, p]) => p.length > 1).map(([fig, p]) => ({ fig, pages: p }))
    if (repeated.length) out.repeated = repeated
  }
  return out
}
export function roles(root) {
  let cat
  try { cat = readFileSync(join(root, 'deck.catalog.md'), 'utf8') } catch { throw new Error('no deck.catalog.md: run deck-builder `deck.py catalog` on the template first') }
  let rolesText = null
  try { rolesText = readFileSync(join(root, ROLES), 'utf8') } catch { /* the skill writes it */ }
  let skel = ''
  try { skel = readFileSync(wsFile(root, SKELETON), 'utf8') } catch { /* no skeleton yet */ }
  const out = rolesCheck(cat, rolesText, skel)
  const h = history(root, cat)
  out.history = h.history
  if (h.excluded.length) out.history_excluded = h.excluded
  // what a page-kind match can lean on when no earlier deck says: the catalog's own names and the
  // user's notes beside the template (the files the engine owns are left out)
  let notes = []
  try { notes = readdirSync(at(root, 'template')).map(f => f.normalize('NFC')).filter(f => /\.md$/.test(f) && `template/${f}` !== ROLES && `template/${f}` !== ANALYSIS && `template/${f}` !== NEXT_RENDER).sort() } catch { /* no template/ */ }
  out.basis = {
    history: h.history.length,
    catalog: catalogSlots(cat).map(a => ({ id: a.id, title: a.title, layout: a.layout })),
    notes: notes.map(f => `template/${f}`),
  }
  return out
}

// Every earlier use of an archetype in this workspace: the `## … @sK …` headings of the skeleton and
// deck source now, in snapshot/ and in _archive/ (a heading is `## N쪽 · @sK · title` or `## @sK N쪽 · …`).
// A file whose front matter names a different template_hash than the catalog is left out (another
// template); one that names none is `unbound` and counts less. The engine reports, the skill decides.
const HISTORY_FILE = /^(portfolio-)?(skeleton|deck)\.(md|mdx)$/
const catalogHash = text => String(text).match(/^template_hash:[ \t]*(\S+)/m)?.[1] ?? null
function historyFiles(root) {
  const out = []
  for (const rel of [SKELETON, DECK]) {
    const p = wsFile(root, rel)
    if (existsSync(p)) out.push({ path: p, rel: relative(root, p).normalize('NFC'), loc: 3 })
  }
  const walk = (dir, loc, depth) => {
    let ents = []
    try { ents = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of ents.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = join(dir, e.name)
      if (e.isDirectory()) { if (depth < 6) walk(p, loc, depth + 1) } else if (HISTORY_FILE.test(e.name.normalize('NFC'))) out.push({ path: p, rel: relative(root, p).normalize('NFC'), loc })
    }
  }
  walk(at(root, 'snapshot'), 2, 0)
  walk(at(root, '_archive'), 1, 0)
  return out
}
export function history(root, catText) {
  const want = catalogHash(catText)
  const by = new Map()
  const excluded = []
  for (const f of historyFiles(root)) {
    let text
    try { text = readFileSync(f.path, 'utf8') } catch { continue }
    const fm = text.match(/^---\n([\s\S]*?)\n---\n/)
    const have = fm ? catalogHash(fm[1]) : null
    if (want && have && have !== want) { excluded.push({ file: f.rel, reason: `template_hash ${have} differs from the catalog's ${want}` }); continue }
    const bound = Boolean(want && have)
    const weight = bound ? f.loc : 1
    const pages = new Map()
    for (const l of text.split('\n')) {
      const h = l.match(/^##\s.*?@(s\d+)\b/)
      if (!h) continue
      const title = l.replace(/^##\s*/, '').replace(/@s\d+/g, '').split('·').map(s => s.replace(/`/g, '').trim())
        .filter(s => s && !/^\d+쪽$/.test(s) && !/^글감\s*:/.test(s))[0] || ''
      const e = pages.get(`@${h[1]}`) || { pages: 0, titles: [] }
      e.pages++
      if (title) e.titles.push(title)
      pages.set(`@${h[1]}`, e)
    }
    for (const [id, e] of pages) {
      const a = by.get(id) || { archetype: id, count: 0, weight: 0, titles: [], sources: [] }
      a.sources.push({ file: f.rel, weight, bound, pages: e.pages })
      a.titles.push({ weight, titles: e.titles })
      by.set(id, a)
    }
  }
  const known = new Set(catalogSlots(catText).map(a => a.id))
  const list = [...by.values()].map(a => {
    a.sources.sort((p, q) => q.weight - p.weight || q.pages - p.pages)
    const titles = [...new Set(a.titles.sort((p, q) => q.weight - p.weight).flatMap(t => t.titles))].slice(0, 3)
    // one page counted once: the same pages repeat from file to file, so the most any one file holds
    return { archetype: a.archetype, count: Math.max(...a.sources.map(s => s.pages)), weight: a.sources[0].weight, inCatalog: known.has(a.archetype), titles, sources: a.sources }
  })
  list.sort((p, q) => q.weight - p.weight || q.count - p.count || Number(p.archetype.slice(2)) - Number(q.archetype.slice(2)))
  return { history: list, excluded }
}

export function sync(root, { write = false } = {}) {
  const skelPath = wsFile(root, SKELETON)
  const deckPath = wsFile(root, DECK)
  if (!existsSync(deckPath)) {
    if (!write) return { skeleton: basename(skelPath), deck: basename(deckPath), deck_missing: true,
      next: 'sync --write creates it from deck.catalog.md and the skeleton headings, then fills the slots' }
    assertInside(root, deckPath)
    writeFileSync(deckPath, starterDeck(root, readFileSync(skelPath, 'utf8')))
  }
  const skel = slotsOf(readFileSync(skelPath, 'utf8'))
  const deckText = readFileSync(deckPath, 'utf8')
  const deck = slotsOf(deckText)
  const deckLines = deckLineKeys(deckText)
  const missing = []; const different = []; const noSlide = []; const deckOnly = []
  for (const [sid, s] of skel) {
    const d = deck.get(sid)
    if (!d) { if (s.slots.size) noSlide.push(sid); continue }
    // a slot the skeleton no longer has: reported, never removed (`!drop` or delete is a choice)
    for (const key of d.order) if (!s.slots.has(key)) deckOnly.push({ slide: sid, key, deck: d.slots.get(key).join(' / ') })
    for (const key of s.order) {
      const want = s.slots.get(key)
      // a `pic` slot is there when the deck has any line for it (an image path, `!drop`), never judged by its prose
      if (/^pic\d+$/.test(key)) { if (!deckLines.has(`${sid}|${key}`)) missing.push({ slide: sid, key, skeleton: want.join(' / ') }) }
      else if (!d.slots.has(key)) missing.push({ slide: sid, key, skeleton: want.join(' / ') })
      // line by line: a line split in two, or two joined, is a different slot (it lays out differently)
      // a `pic` slot's prose is the figure's brief, not text on the slide: never compared
      else if (!/^pic\d+$/.test(key) && JSON.stringify(slotLinesOf(d.slots.get(key))) !== JSON.stringify(slotLinesOf(want))) {
        different.push({ slide: sid, key, skeleton: want.join(' / '), deck: d.slots.get(key).join(' / ') })
      }
    }
  }
  const out = { skeleton: basename(skelPath), deck: basename(deckPath), missing, different, slide_missing: noSlide, deck_only: deckOnly, written: false }
  if (different.length) out.next = 'different slots not written: carry each into the deck by hand or fix the skeleton'
  if (write && missing.length) { // `different` slots are reported only: a deck slot may be a deliberate edit (table, `<br>`)
    assertInside(root, deckPath)
    const lines = deckText.split('\n')
    // walk the deck once, slide by slide; an edit rewrites a slot's lines or appends before the next heading
    const res = []
    let sid = null
    const flush = () => {
      const add = missing.filter(m => m.slide === sid)
      const tail = []
      while (add.length && res.length && res.at(-1).trim() === '') tail.push(res.pop())
      for (const m of add) res.push(...slotLines(m.key, skel.get(sid).slots.get(m.key)))
      res.push(...tail)
    }
    for (const l of lines) {
      const h = slideKey(l)
      if (h || /^#{1,2}\s/.test(l)) { if (sid) flush(); sid = h; res.push(l); continue }
      res.push(l)
    }
    if (sid) flush()
    writeFileSync(deckPath, res.join('\n'))
    out.written = true
  }
  return out
}
const slotLinesOf = vals => vals.flatMap(v => v.split(/\s+\/\s+/)).map(plain).filter(Boolean)
// written to the deck: the skeleton's ` / ` line breaks become lines, `·` bullets become `- `
const slotLines = (key, raw) => {
  const vals = raw.flatMap(v => v.split(/\s+\/\s+/))
  return vals.length === 1 ? [`${key}: ${vals[0]}`] : [`${key}:`, ...vals.map(v => `  ${v.replace(/^(\s*)[·•]\s*/, '$1- ')}`)]
}

// Read a pptx (zip) with the standard library: the text of every slide, `<a:t>` runs joined.
export function pptxText(path) {
  const buf = readFileSync(path)
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (end < 0) throw new Error(`${path} is not a zip file`)
  const count = buf.readUInt16LE(end + 10)
  let p = buf.readUInt32LE(end + 16)
  let text = ''
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10); const csize = buf.readUInt32LE(p + 20)
    const nlen = buf.readUInt16LE(p + 28); const elen = buf.readUInt16LE(p + 30); const clen = buf.readUInt16LE(p + 32)
    const lh = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nlen)
    p += 46 + nlen + elen + clen
    if (!/^ppt\/slides\/slide\d+\.xml$/.test(name)) continue
    const start = lh + 30 + buf.readUInt16LE(lh + 26) + buf.readUInt16LE(lh + 28)
    const raw = buf.subarray(start, start + csize)
    const xml = (method === 8 ? inflateRawSync(raw) : raw).toString('utf8')
    for (const t of xml.matchAll(/<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>/g)) text += `${t[1]} `
    text += '\n'
  }
  return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
}

// build/deck.pptx against the sources: every skeleton slot's text is in the pptx, every footnote mark
// (`[x]{sup}`) of the deck source is, and every picture the deck source names exists.
export function verifyBuild(root) {
  const deckPath = wsFile(root, DECK)
  const deckText = readFileSync(deckPath, 'utf8')
  const pptx = join(root, 'build', 'deck.pptx')
  if (!existsSync(pptx)) throw new Error('build/deck.pptx does not exist: build first')
  // render's orphan control puts word joiners (U+2060) in the text: not a difference (bench30c)
  const flat = s => s.replace(/[\s​-‍⁠﻿]+/g, '')
  const built = flat(pptxText(pptx))
  const absent = []
  let checked = 0
  // a slot the deck keeps as the template's (`!keep`) or drops, or a caption `captions: into-picture`
  // moved into the figure, has no text of its own to find (bench17: 75, then 20 false absents)
  const deckSlots = slotsOf(deckText)
  const deckLines = deckLineKeys(deckText)
  // slotsOf leaves `!drop` slots out: read them from the deck text, slide by slide
  const dropped = new Set()
  const deckSlides = new Set()
  {
    let cur = null
    for (const l of deckText.split('\n')) {
      const h = l.match(/^##\s.*@(s\d+)\b/)
      if (h) { const p = l.match(/(\d+)\s*쪽/); cur = p ? `${h[1]} ${p[1]}쪽` : h[1]; deckSlides.add(cur); continue }
      const m = cur && l.match(/^([a-z][a-z0-9_]*):\s*(.*)$/)
      if (!m) continue
      // `!drop # why` is a drop too
      if (/^!drop(\s+#.*)?\s*$/.test(m[2])) dropped.add(`${cur}|${m[1]}`)
    }
  }
  const intoPicture = /^captions:\s*into-picture\s*$/m.test(deckText.match(/^---\n[\s\S]*?\n---/)?.[0] ?? '')
  const skip = (sid, key, v) => {
    if (/^!(keep|drop)$/.test(v.trim())) return true
    const d = deckSlots.get(sid)?.slots.get(key)
    if (d && /^!(keep|drop)$/.test(d.join(' ').trim())) return true
    if (dropped.has(`${sid}|${key}`)) return true
    return intoPicture && /^\\?\[.*\\?\]$/.test(v.trim())
  }
  // an empty figure frame is a failure, not a choice: a skeleton slot that says `그림 필요` the deck
  // drops, and a page of an archetype made of pictures (2+ pic slots, no list or table) whose pictures
  // are all dropped
  const figures_dropped = []
  for (const [sid, s] of slotsOf(readFileSync(wsFile(root, SKELETON), 'utf8'))) {
    for (const key of s.order) {
      if (/^pic\d+$/.test(key) && dropped.has(`${sid}|${key}`) && s.slots.get(key).some(v => /그림 필요(?!\s*없)/.test(v))) figures_dropped.push({ slide: sid, key })
      // a `pic` slot holds a figure, not text: the deck must give it a line (an image, or `!drop`)
      if (/^pic\d+$/.test(key)) {
        // a slide the deck does not have by this key (its heading carries no `쪽`) is not judged here, as in sync
        if (deckSlides.has(sid) && !deckLines.has(`${sid}|${key}`)) absent.push({ slide: sid, key, text: s.slots.get(key).join(' / ') })
        continue
      }
      for (const v of s.slots.get(key)) {
        if (skip(sid, key, v)) continue
        // a footnote mark is checked on its own: the text matches with the mark or without it
        // (a table row's cell bars are not text: `| a | b |` is checked as `ab`)
        const want = flat(plain(v.replace(/\[[^\]]*\]\{[^}]*\bsup\b[^}]*\}/g, '')).replace(/\|/g, ''))
        const marked = flat(plain(v).replace(/\|/g, ''))
        if (!want) continue
        checked++
        if (!built.includes(want) && !built.includes(marked)) absent.push({ slide: sid, key, text: v })
      }
    }
  }
  const figure_led_empty = []
  {
    let cat = ''
    try { cat = readFileSync(join(root, 'deck.catalog.md'), 'utf8') } catch { /* no catalog: only the skeleton rule applies */ }
    const led = new Map(composition(catalogSlots(cat)).filter(a => a.count.pic >= 2 && !a.count.list && !a.count.table)
      .map(a => [a.id.slice(1), a.slots.filter(s => s.kind === 'pic').map(s => s.id)]))
    for (const sid of deckSlides) {
      const pics = led.get(sid.split(' ')[0])
      if (pics && pics.every(k => dropped.has(`${sid}|${k}`))) figure_led_empty.push({ slide: sid, pics })
    }
  }
  const footnotes = [...deckText.matchAll(/\[([^\]]+)\]\{[^}]*\bsup\b[^}]*\}/g)].map(m => m[1])
  const footnotes_absent = footnotes.filter(f => !built.includes(flat(f)))
  const assets_absent = [...deckText.matchAll(/^\s*[a-z][a-z0-9_]*:[ \t]*(\S+\.(?:png|jpe?g|svg|gif))(?:\s*\|.*)?$/gim)]
    .map(m => m[1]).filter(f => !existsSync(join(dirname(deckPath), f)))
  // checking nothing proves nothing: a skeleton whose headings carry no `@sN` matched 0 slots and
  // still reported ok (bench29a, 2026-11-26)
  const none = checked ? undefined : 'no skeleton slot was checked: page headings carry no `@sN` (write `## N쪽 · @sK · 제목`)'
  const open_unconfirmed = openUnconfirmed(readFileSync(wsFile(root, SKELETON), 'utf8'), deckText)
  return { checked, absent, open_unconfirmed, footnotes: footnotes.length, footnotes_absent, assets_absent, figures_dropped, figure_led_empty, ...(none ? { problem: none } : {}),
    ok: !!checked && !absent.length && !footnotes_absent.length && !assets_absent.length && !figures_dropped.length && !figure_led_empty.length }
}

// ── the round's record folder: snapshot/rounds/round-NN/ ──
// What a person reads to see what a round did and why: the skeleton of that round, the feedback and its
// scores (revision mode: previous vs this version), pattern two-version scores, `compare`, the user-proxy
// (noah) verdict written apart, the user's overrides, and report.md where every edit carries its reason.
const PH = '(작성)'
const REPORT_HEAD = n => ['# round ' + n + ' report', '',
  '고친 곳마다 출처(feedback 우선순위 | panel | noah), 근거 파일, 이유를 쓴다. 비어 있으면 round-check가 문제로 센다.', '',
  '## 고친 것', '', '| 쪽 | 칸 | 이전 → 이후 | 출처 | 근거 파일 | 이유 |', '|---|---|---|---|---|---|', '',
  '## 쓰지 않은 지적', '', '| 지적 | 출처 | 쓰지 않은 이유 |', '|---|---|---|', '',
  '## 기본값으로 정한 것', '', `${PH} 없으면 "없음"`, '',
  '## 사용자가 정할 구조', '', `${PH} 쪽 수, 블록, 순서, 본문/부록. 없으면 "없음"`, '',
  '## 검증', '',
  '- 렌더 화면 (고친 쪽):', '- pptx 문구 = skeleton (verify-build):', '- 자산 파일:', '- 각주 쌍:', '- 문장 일치 (claims):', '',
  '## 열린 질문', '', `${PH} docs/확인할-것.md에 날짜와 쪽을 붙여 적은 것. 없으면 "없음"`, ''].join('\n')
const NOAH_HEAD = n => ['# noah 판정 · round ' + n, '',
  '사용자 대리 판정. 패널과 따로, 매 라운드 쓴다. noah가 없으면 이유를 적는다.', '',
  '판정: ', '근거 (noah가 말한 기준, 인용): ', '다음 라운드에 넘길 것: ', ''].join('\n')
const OVERRIDES_HEAD = ['# override', '', '사용자가 지적이나 기본값을 뒤집은 것.', '', '| 지적 또는 기본값 | 사용자 결정 | 날짜 |', '|---|---|---|', ''].join('\n')
const roundDirOf = (root, n) => join(root, ROUNDS_DIR, `round-${String(n).padStart(2, '0')}`)

function writeRoundDir(root, n) {
  const dir = roundDirOf(root, n)
  assertInside(root, dir)
  mkdirSync(dir, { recursive: true })
  const made = []
  const make = (name, body, from) => {
    const p = join(dir, name)
    if (existsSync(p)) return
    if (from && existsSync(from)) copyFileSync(from, p)
    else writeFileSync(p, body)
    made.push(name)
  }
  const skel = wsFile(root, SKELETON)
  if (existsSync(skel)) make(basename(skel), '', skel)
  const fb = join(root, ROUNDS_DIR, `feedback-${n}.md`)
  make('feedback.md', ['# feedback · round ' + n, '', `이전 판과 이번 판을 견준다 (revision 모드). ${PH}`, ''].join('\n'), fb)
  for (const f of ['feedback-before.json', 'feedback-after.json', 'pattern-a.json', 'pattern-b.json', 'compare.json']) make(f, '{}\n')
  make('noah.md', NOAH_HEAD(n))
  make('overrides.md', OVERRIDES_HEAD)
  make('report.md', REPORT_HEAD(n))
  return { dir: relative(root, dir).split(sep).join('/'), made }
}

// The round folder read back: files still templates, and the report's edits without a reason.
export function roundCheck(root, n) {
  if (!isInt(n)) throw new Error('--round N must be a positive integer')
  const dir = roundDirOf(root, n)
  assertInside(root, dir)
  if (!existsSync(dir)) throw new Error(`${relative(root, dir)} does not exist: \`round\` writes it`)
  const read = f => { try { return readFileSync(join(dir, f), 'utf8') } catch { return null } }
  const unfilled = []
  const problems = []
  for (const f of ['feedback-before.json', 'feedback-after.json', 'pattern-a.json', 'pattern-b.json', 'compare.json']) {
    try { if (!Object.keys(JSON.parse(read(f) ?? '{}')).length) unfilled.push(f) } catch { problems.push(`${f}: not JSON`) }
  }
  if ((read('feedback.md') ?? '').includes(PH)) unfilled.push('feedback.md')
  const noah = read('noah.md')
  if (noah === null) problems.push('noah.md is missing: the user-proxy verdict is written every round')
  else if (!/^판정:[ \t]*\S/m.test(noah)) problems.push('noah.md has no 판정')
  const report = read('report.md')
  if (report === null) problems.push('report.md is missing')
  else {
    const sections = new Map()
    let cur = null
    for (const l of report.split('\n')) {
      const h = l.match(/^##\s+(.+?)\s*$/)
      if (h) { cur = h[1]; sections.set(cur, []) } else if (cur) sections.get(cur).push(l)
    }
    const rows = lines => {
      const t = lines.filter(l => /^\s*\|/.test(l) && !/^\s*\|[\s:|-]+\|\s*$/.test(l)).map(l => l.split('|').slice(1, -1).map(c => c.trim()))
      return { head: t[0] ?? [], body: t.slice(1) }
    }
    const need = (title, cols) => {
      const sec = sections.get(title)
      if (!sec) { problems.push(`report.md has no \`## ${title}\` section`); return }
      const { head, body } = rows(sec)
      body.forEach((r, i) => {
        for (const c of cols) {
          const k = head.findIndex(h => h.includes(c))
          if (k < 0) problems.push(`report.md ${title}: no "${c}" column`)
          else if (!r[k] || r[k].includes(PH)) problems.push(`report.md ${title} row ${i + 1} (${r[0] || '?'}): "${c}" is empty`)
        }
      })
    }
    need('고친 것', ['출처', '근거', '이유'])
    need('쓰지 않은 지적', ['출처', '쓰지 않은 이유'])
    for (const t of ['기본값으로 정한 것', '사용자가 정할 구조', '열린 질문']) {
      const sec = sections.get(t)
      if (!sec) problems.push(`report.md has no \`## ${t}\` section`)
      else if (!sec.some(l => l.trim() && !l.includes(PH))) problems.push(`report.md ${t}: empty (write 없음 when there is nothing)`)
    }
    for (const l of sections.get('검증') ?? []) {
      const m = l.match(/^-\s+(.+?):\s*(.*)$/)
      if (m && !m[2].trim()) problems.push(`report.md 검증: "${m[1]}" has no result`)
    }
    if (!sections.has('검증')) problems.push('report.md has no `## 검증` section')
  }
  return { round: n, dir: relative(root, dir).split(sep).join('/'), unfilled, problems, ok: problems.length === 0 }
}

// ── stable: the frozen baseline ──
// skeleton + deck source + resume sources + style/ frozen together under stable/<date>-skeleton-v<ver>/,
// read-only, one row in stable/README.md. Rounds compare against it; it is never edited.
export function freezeStable(root, { note = '', date } = {}) {
  const skelPath = wsFile(root, SKELETON)
  const skel = readFileSync(skelPath, 'utf8')
  const m = skel.match(VERSION)
  if (!m) throw new Error(`${basename(skelPath)} has no \`version: vX.Y.Z\` line`)
  const ver = `v${m[1]}.${m[2]}.${m[3]}`
  const day = date || new Date().toISOString().slice(0, 10)
  const base = join(root, 'stable')
  const dir = join(base, `${day}-skeleton-${ver}`)
  assertInside(root, dir)
  if (existsSync(dir)) throw new Error(`${relative(root, dir)} exists: a stable baseline is never overwritten`)
  mkdirSync(dir, { recursive: true })
  const kept = []
  for (const f of [skelPath, wsFile(root, DECK), wsFile(root, 'resume-skeleton.md'), wsFile(root, RESUME_DECK)]) {
    if (!existsSync(f)) continue
    copyFileSync(f, join(dir, basename(f)))
    kept.push(basename(f))
  }
  const styleDir = at(root, 'style')
  if (existsSync(styleDir)) { cpSync(styleDir, join(dir, 'style'), { recursive: true }); kept.push('style/') }
  const newest = k => {
    try {
      const v = readdirSync(join(root, 'snapshot', k)).map(n => n.match(/-(v\d+\.\d+\.\d+)$/)?.[1]).filter(Boolean)
        .sort((a, b) => { const x = a.slice(1).split('.').map(Number); const y = b.slice(1).split('.').map(Number); return y[0] - x[0] || y[1] - x[1] || y[2] - x[2] })
      return v[0] ?? '-'
    } catch { return '-' }
  }
  const row = `| ${day} | skeleton ${ver} · deck ${newest('deck')} · resume ${newest('resume')} | ${note.replace(/\|/g, '/') || '-'} |`
  const readme = join(base, 'README.md')
  assertInside(root, readme)
  const body = existsSync(readme) ? readFileSync(readme, 'utf8')
    : '# 기준본 (stable)\n\n고정한 판. 고치지 않는다. 라운드는 이 판과 견준다.\n\n| 날짜 | 버전 | 메모 |\n|---|---|---|\n'
  writeFileSync(readme, `${body.replace(/\n*$/, '\n')}${row}\n`)
  // frozen: files read-only (a later write fails instead of editing a baseline)
  const lock = p => { for (const e of readdirSync(p, { withFileTypes: true })) { const q = join(p, e.name); if (e.isDirectory()) lock(q); else chmodSync(q, 0o444) } }
  lock(dir)
  return { stable: relative(root, dir).split(sep).join('/'), skeleton: ver, kept, readme: relative(root, readme).split(sep).join('/') }
}

// ── questions: docs/확인할-것.md ──
// One line per question: `- [ ] 날짜 · N쪽 · 질문`; answered: `- [x] … · 질문 → 답: …` (the user writes the answer).
const Q_LINE = /^- \[( |x|X)\] (\d{4}-\d{2}-\d{2}) · ([^·]+?) · (.+?)(?: → 답: (.+))?\s*$/
export function readQuestions(root) {
  let text = ''
  try { text = readFileSync(at(root, 'docs', '확인할-것.md'), 'utf8') } catch { return { open: [], answered: [], error: 'no docs/확인할-것.md: run scaffold' } }
  const open = []; const answered = []
  for (const l of text.split('\n')) {
    const m = l.match(Q_LINE)
    if (!m) continue
    const q = { date: m[2], page: m[3].trim(), text: m[4].trim() }
    if (m[1] !== ' ' && m[5]) answered.push({ ...q, answer: m[5].trim() })
    else open.push(q)
  }
  return { open, answered }
}
export function addQuestion(root, { text, page, date }) {
  if (typeof text !== 'string' || !text.trim() || text.includes('\n')) throw new Error('--text <question> is required (one line)')
  const day = date || new Date().toISOString().slice(0, 10)
  const where = page === undefined || page === true ? '-' : /쪽$/.test(String(page)) ? String(page) : `${page}쪽`
  const p = at(root, 'docs', '확인할-것.md')
  assertInside(root, p)
  mkdirSync(dirname(p), { recursive: true })
  const body = existsSync(p) ? readFileSync(p, 'utf8') : QUESTIONS_HEAD
  const q = text.trim().replace(/ · /g, ' / ')
  const dup = readQuestions(root).open.some(o => o.page === where && o.text === q)
  if (dup) return { added: false, duplicate: true, page: where, text: q }
  writeFileSync(p, `${body.replace(/\n*$/, '\n')}- [ ] ${day} · ${where} · ${q}\n`)
  return { added: true, date: day, page: where, text: q }
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const cmd = args._[0]
  const root = realpathSync(process.cwd())
  const file = args.file ? join(root, args.file) : wsFile(root, SKELETON)
  let out
  if (cmd === 'layout') {
    out = layout(root)
  } else if (cmd === 'sync') {
    out = sync(root, { write: args.write === true })
  } else if (cmd === 'verify-build') {
    out = verifyBuild(root)
  } else if (cmd === 'snapshot' && args.stable === true) {
    out = freezeStable(root, { note: typeof args.note === 'string' ? args.note : '', date: args.date })
  } else if (cmd === 'round-check') {
    out = roundCheck(root, Number(args.round))
  } else if (cmd === 'questions') {
    if (args.add) out = addQuestion(root, { text: args.text, page: args.page, date: args.date })
    else if (args.read) out = readQuestions(root)
    else throw new Error('usage: questions --add --text <question> [--page N] [--date D] | questions --read')
  } else if (cmd === 'snapshot') {
    out = snapshot(root, { kind: args.kind, level: args.level, note: args.note, by: args.by, date: args.date })
  } else if (cmd === 'renumber') {
    const r = renumber(readFileSync(file, 'utf8'), parseMap(args.map))
    // written only when the result verifies (or with --force); a broken result leaves the file as it was
    const v = verify(r.text)
    const write = !args['dry-run'] && (!v.problems.length || args.force === true)
    if (write) writeFileSync(file, r.text)
    out = { file, changes: r.changes, warnings: r.warnings, written: write, ...v }
    // renumber reads one file; the deck's own page numbers are fixed by hand and said so
    const deck = wsFile(root, DECK)
    if (!/\.mdx$/.test(file) && existsSync(deck)) {
      out.by_hand = [`${basename(deck)}: slide order, \`<!-- N. … -->\` comments and page cells (toc, appendix toc) are not renumbered`]
    }
  } else if (cmd === 'verify') {
    out = verify(readFileSync(file, 'utf8'))
  } else if (cmd === 'compare') {
    if (typeof args.before !== 'string' || typeof args.after !== 'string') throw new Error('--before and --after are required')
    const load = p => JSON.parse(readFileSync(join(root, p), 'utf8'))
    const both = typeof args['claims-before'] === 'string' && typeof args['claims-after'] === 'string'
    out = compare(load(args.before), load(args.after), both ? load(args['claims-before']) : undefined, both ? load(args['claims-after']) : undefined)
  } else if (cmd === 'claims') {
    const text = readFileSync(file, 'utf8')
    const readSvg = p => { try { return readFileSync(resolve(dirname(file), p), 'utf8') } catch { return null } }
    const pages = /^##\s+@s\d+/m.test(text) ? deckPages(text, readSvg) :/(resume\.md|resume-deck\.mdx)$/.test(file) ? resumePages(text) : text
    let skel = ''
    try { skel = readFileSync(wsFile(root, SKELETON), 'utf8') } catch { /* no skeleton yet */ }
    out = claims(pages, readMaterial(root), settled(root), selection(root), confirmedFacts(root), frameSlots(skel))
    if (/^##\s+@s\d+/m.test(text)) out.open_unconfirmed = openUnconfirmed(skel, text)
    const note = settledNote(root)
    if (note) out.settled_note = note
  } else if (cmd === 'settle') {
    if (typeof args.findings !== 'string') throw new Error('--findings <file> is required: a JSON array of {id, text}')
    const path = resolve(root, args.findings)
    const rel = relative(resolve(root), path)
    if (isAbsolute(args.findings) || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) || !insideRoot(root, path)) {
      throw new Error(`--findings ${args.findings} must be a path inside the workspace root ${root}`)
    }
    let findings
    try { findings = JSON.parse(readFileSync(path, 'utf8')) } catch (e) { throw new Error(`--findings ${args.findings} cannot be read as JSON: ${e.message}`) }
    if (!Array.isArray(findings)) throw new Error(`--findings ${args.findings} must be a JSON array of {id, text}`)
    findings.forEach((f, i) => {
      if (!f || typeof f !== 'object' || Array.isArray(f) || typeof f.id !== 'string' || typeof f.text !== 'string') {
        throw new Error(`findings[${i}] must be an object with string id and string text`)
      }
    })
    out = settle(findings, settled(root))
    const note = settledNote(root)
    if (note) out.settled_note = note
  } else if (cmd === 'intake') {
    if (typeof args.feedback !== 'string') throw new Error('--feedback <file> is required: the feedback output this round produced')
    const path = resolve(root, args.feedback)
    const rel = relative(resolve(root), path)
    if (isAbsolute(args.feedback) || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) || !insideRoot(root, path)) {
      throw new Error(`--feedback ${args.feedback} must be a path inside the workspace root ${root}`)
    }
    out = intake(readFileSync(path, 'utf8'))
    if (args.round !== undefined) {
      const n = Number(args.round)
      if (!isInt(n)) throw new Error('--round must be a positive integer')
      const target = join(root, ROUNDS_DIR, `findings-${n}.json`)
      assertInside(root, target)
      mkdirSync(join(root, ROUNDS_DIR), { recursive: true })
      writeFileSync(target, `${JSON.stringify(out.findings, null, 2)}\n`)
      out.written = relative(root, target).split(sep).join('/')
    }
  } else if (cmd === 'step') {
    if (args.input !== '-') throw new Error('--input - is required: one step entry as JSON on stdin')
    let input
    try { input = JSON.parse(readFileSync(0, 'utf8')) } catch (e) { throw new Error(`step input cannot be read as JSON: ${e.message}`) }
    out = step(root, input)
  } else if (cmd === 'chapter-review' || cmd === 'whole-review') {
    if (typeof args.findings !== 'string') throw new Error('--findings <file> is required: the reviewer\'s output for this chapter (finding IDs, or 없음; an empty file is refused)')
    const path = resolve(root, args.findings)
    const rel = relative(resolve(root), path)
    if (isAbsolute(args.findings) || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) || !insideRoot(root, path)) {
      throw new Error(`--findings ${args.findings} must be a path inside the workspace root ${root}`)
    }
    let text
    try { text = readFileSync(path, 'utf8') } catch (e) { throw new Error(`--findings ${args.findings} cannot be read: ${e.message}`) }
    if (cmd === 'whole-review') out = wholeReview(root, { round: Number(args.round), target: args.target, mode: args.mode, findings: text })
    else out = chapterReview(root, { round: Number(args.round), chapter: Number(args.chapter), pages: args.pages, mode: args.mode, findings: text, reopen: args.reopen === true, answers: typeof args.answers === 'string' ? args.answers.split(',').map(s => s.trim()).filter(Boolean) : [] })
  } else if (cmd === 'round' && args.read === true) {
    out = readRounds(root)
  } else if (cmd === 'round') {
    if (typeof args.input !== 'string') throw new Error('--input <file | -> is required: the round input JSON (path inside the workspace, or - for stdin)')
    let text
    let skip = []
    if (args.input === '-') text = readFileSync(0, 'utf8')
    else {
      const path = resolve(root, args.input)
      const rel = relative(resolve(root), path)
      if (isAbsolute(args.input) || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) || !insideRoot(root, path)) {
        throw new Error(`--input ${args.input} must be a path inside the workspace root ${root}`)
      }
      try { text = readFileSync(path, 'utf8') } catch (e) { throw new Error(`--input ${args.input} cannot be read: ${e.message}`) }
      skip = [rel.split(sep).join('/')]
    }
    let input
    try { input = JSON.parse(text) } catch (e) { throw new Error(`--input ${args.input} cannot be read as JSON: ${e.message}`) }
    out = round(root, input, { skip })
  } else if (cmd === 'roles') {
    out = roles(root)
  } else if (cmd === 'scaffold') {
    out = scaffold(root)
  } else if (cmd === 'selection') {
    out = selection(root) || { error: 'no sources/선정.md: run scaffold' }
  } else if (cmd === 'keep-render') {
    out = keepRender(root, args.version)
  } else {
    throw new Error('usage: manage.mjs layout | scaffold | selection | roles | sync [--write] | verify-build | snapshot [--stable] | renumber | verify | compare | round-check --round N | questions --add|--read | claims | settle --findings <file> | intake --feedback <file> [--round N] | step --input - | chapter-review --round N --chapter K [--pages A-B] [--reopen --answers ID[,ID]] --mode subagent|single-context --findings <file> | whole-review --round N --target skeleton|deck --mode subagent|single-context --findings <file> | round --input <file | -> | round --read | keep-render')
  }
  process.stdout.write(`${JSON.stringify(out)}\n`)
}

const invokedDirectly = () => {
  try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]) } catch { return false }
}
if (invokedDirectly()) {
  try { main() } catch (e) { process.stdout.write(`${JSON.stringify({ error: e.message })}\n`); process.exit(1) }
}
