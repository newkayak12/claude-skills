import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { DEMO_NOW, DEMO_SCENARIOS, bandLines, cells, demoRows, innerWidth, paneHead, plain, renderDemo, summaryLines } from './harness-draw'
import { register } from './mod'
import { openingOrder, parseRow } from './status'

const CONFIG = '.claude/harness-gate.json'
const DECISION = '.claude/.harness-last-decision.json'
const NOW = 1_000_000_000
const cfg = JSON.stringify({ patterns: ['^a/', '^b/', '^c/'], window_hours: 3 })
const deny = (ts: number) => JSON.stringify({ ts, tool: 'Write', target: 'a/x.md', decision: 'deny', reason: 'gated' })

type Files = Record<string, string | Error>

// Every surface a pane, band or toast draws on (mod.md rule 8).
type Surface = 'terminal' | 'desktop' | 'mobile' | 'vscode'
const SURFACES = ['terminal', 'desktop', 'mobile', 'vscode'] as const satisfies readonly Surface[]

// the engine resolves a relative path against the working directory
// (the longest matching key wins: the project's .claude/hooks/x and the plugin's hooks/x both end in hooks/x)
const key = (files: Files, path: string) =>
  Object.keys(files).filter(k => path.endsWith(`/${k}`)).sort((a, b) => b.length - a.length)[0]

// The engine beneath: surfaces, fs.exists/read over a file map, status, command.register, $.state, ui.open.
// dirs: a directory path suffix to its entries ([name, kind, mtimeMs]); top: git's top-level for the
// cwd (none: not a repo, so the cwd is the one tree)
type Dirs = Record<string, [string, 'dir' | 'file', number?][]>
// `fallback-check --list --json`, as the test sets it: what it prints, its exit code, or that it throws (a timeout)
type Listing = { stdout: string; exitCode: number; throws: boolean; calls: string[][] }
function world(on: On, surfaces: readonly Surface[], files: Files, dirs: Dirs = {}, top?: string) {
  const listing: Listing = { stdout: '[]', exitCode: 0, throws: false, calls: [] }
  const seen = { statuses: [] as (string | undefined)[], commands: [] as string[], opened: [] as string[], openArgs: [] as any[], closed: [] as string[], panes: [] as { id: string }[], reads: 0, toasts: [] as string[], toastMs: [] as (number | undefined)[], argv: [] as string[][], listed: [] as string[], outcomes: [] as any[], failSet: false, listing, shows: new Map<string, { stdout: string; exitCode: number }>(), showCalls: [] as string[][], store: new Map<string, unknown>(), commandArgs: [] as any[] }
  const store = seen.store
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/proj' }) as never)
  on('process.run', (_$, e) => {
    // `fallback-check --show <dir> --json` of a finished run, by its slug (the last path segment)
    if (e.argv.includes('--show')) {
      seen.showCalls.push(e.argv)
      const out = seen.shows.get(e.argv[e.argv.indexOf('--show') + 1]!.split('/').pop()!) ?? { stdout: '', exitCode: 1 }
      return { value: { ...out, stderr: '' } } as never
    }
    if (e.argv.includes('--list')) {
      listing.calls.push(e.argv)
      if (listing.throws) throw new Error('timed out')
      return { value: { exitCode: listing.exitCode, stdout: listing.stdout, stderr: '' } } as never
    }
    seen.argv.push(e.argv)
    return { value: top !== undefined && e.argv.includes('--show-toplevel')
      ? { exitCode: 0, stdout: `${top}\n`, stderr: '' }
      : { exitCode: 128, stdout: '', stderr: 'not a repo' } } as never
  })
  on('fs.list', (_$, e) => {
    seen.listed.push(e.path)
    const k = Object.keys(dirs).find(d => e.path.endsWith(`/${d}`))
    if (k === undefined) throw new Error('ENOENT')
    return { value: dirs[k].map(([name, kind, mtimeMs]) => ({ name, kind, size: 0, mtimeMs: mtimeMs ?? NOW, isLink: false })) } as never
  })
  on('session.surfaces', () => ({ value: surfaces }))
  on('command.register', (_$, e) => {
    seen.commands.push(e.name)
    seen.commandArgs.push(e)
    return { value: { command: e.name } }
  })
  on('fs.exists', (_$, e) => ({ value: key(files, e.path) !== undefined }) as never)
  on('fs.read', (_$, e) => {
    seen.reads += 1
    const f = files[key(files, e.path) ?? '']
    if (f instanceof Error) throw f
    return { value: f } as never
  })
  on('ui.toast', (_$, e) => {
    seen.toasts.push(e.text)
    seen.toastMs.push(e.timeoutMs)
    return { value: undefined } as never
  })
  on('ui.status', (_$, e) => {
    seen.statuses.push(e.text)
    return { value: undefined }
  })
  on('state.get', (_$, e) => ({ value: { value: store.get(e.key), version: 0 } }) as never)
  on('state.set', (_$, e) => {
    if (e.plugin === 'harness' && e.key === 'outcome') {
      if (seen.failSet) throw new Error('state is down')
      seen.outcomes.push(e.value)
    }
    store.set(e.key, e.value)
    return { value: { isSet: true, version: 1 } } as never
  })
  // the prompt area beneath the band
  on('ui.render', { component: 'AbovePrompt' }, ($$, e) => {
    const { Text } = $$.ui.resolve(e)
    return Text({ children: 'prompt' } as never) as never
  })
  on('ui.open', (_$, e) => {
    seen.opened.push(e.id)
    seen.openArgs.push(e)
    seen.panes.push({ id: e.id })
    return { value: { isPlaced: true } } as never
  })
  on('ui.panes', () => ({ value: seen.panes }) as never)
  on('ui.close', (_$, e) => {
    seen.closed.push(e.id)
    seen.panes = seen.panes.filter(p => p.id !== e.id)
    return { value: undefined } as never
  })
  return seen
}

// one row as `fallback-check --list --json` prints it
const iso = (agoMs: number) => new Date(NOW - agoMs).toISOString()
const nowJson = (o: object = {}) => ({
  stage: 'implement', doing: 'Subgoal s2 is being built', round: null, last_step: 'ran the tests', next: 'its gate judges s2', waiting: null,
  cost_usd: null, at: iso(12_000), since: iso(6 * 60_000), ...o,
})
const rowJson = (slug: string, o: object = {}) => ({
  slug, dir: `/proj/.harness-run/${slug}`, stage: 'implement', round: null, waiting: null, stalled: false, now: null, started_at: null,
  max_critique_rounds: 3, severity: { blocker: 0, major: 0, minor: 0, nit: 0 }, rounds: [], passed: 0, failed: 0, total: 0, ...o,
})
const acting = (slug: string, o: object = {}) => rowJson(slug, { now: nowJson(), ...o })
const youWait = { who: 'you', what: 'approve the goal spec' }
const waiting = (slug: string) => rowJson(slug, { stage: 'setgoal', waiting: youWait, now: nowJson({ stage: 'setgoal', doing: 'SetGoal waits for approval', waiting: youWait }) })
const list = (rows: object[]) => JSON.stringify(rows)

const start = ($: Engine, surface: Surface = 'terminal') => $.session.start({ cwd: '/proj', surface, isInteractive: true })
const lastStatus = (seen: { statuses: (string | undefined)[] }) => seen.statuses[seen.statuses.length - 1]

test('surfaces []: no timer, no status, /harness-status not registered', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const seen = world(on, [], { [CONFIG]: cfg })
  seen.listing.stdout = list([acting('a')])
  await start($)
  await clock.advance(20000)
  expect(seen.reads).toBe(0)
  expect(seen.statuses).toEqual([])
  expect(seen.commands).toEqual([])
  // no list read, no spinner frame, no band
  expect(seen.listing.calls).toEqual([])
  expect(seen.store.get('tick')).toBeUndefined()
  expect(seen.store.get('rows')).toBeUndefined()
})

test('no config: status is undefined', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], {})
  await start($)
  expect(seen.statuses).toEqual([undefined])
  expect(seen.commands).toEqual(['harness-status'])
})

// graph files under .harness-run/broker/runs: the status line never reads them
const graphFiles: Files = {
  'g1.json': JSON.stringify({ nodes: [{ stage: 'plan', state: 'done' }, { stage: 'implement', state: 'running' }, { stage: 'report', state: 'pending' }] }),
}
const graphDirs: Dirs = { '.harness-run': [['broker', 'dir']], '.harness-run/broker/runs': [['g1.json', 'file']] }
const atStage = (stage: string, n: number) => Array.from({ length: n }, (_, i) => rowJson(`${stage}-${i}`, { stage }))

test('status line: the node rows per stage, a stalled row counted under its stage, the list asked for this worktree', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], {})
  seen.listing.stdout = list([...atStage('plan', 6), ...atStage('implement', 10), rowJson('stuck', { stage: 'implement', stalled: true })])
  await start($)
  expect(lastStatus(seen)).toBe('Plan(6) / Implement(11)')
  expect(seen.listing.calls[0]).toContain('--cwd')
  expect(seen.listing.calls[0]![seen.listing.calls[0]!.indexOf('--cwd') + 1]).toBe('/proj')
})

test('status line: a row at the report stage counts under Report', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], {})
  seen.listing.stdout = list([rowJson('c', { stage: 'report' }), rowJson('d', { stage: 'gate' })])
  await start($)
  expect(lastStatus(seen)).toBe('Gate(1) / Report(1)')
})

test('status line: graph files alone are no status; nothing open is no status', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], { ...graphFiles }, graphDirs)
  await start($)
  expect(lastStatus(seen)).toBeUndefined()
  expect(seen.listed.some(p => p.includes('broker'))).toBe(false)
})

test('status line: a failed list (non-zero exit or a throw) leaves no status and the pane on its last good rows', async ($, on) => {
  const seen = await seeded($, on, {}, { rows: [doing('a', 'doing A')] })
  expect(lastStatus(seen)).toBe('Implement(1)')
  await cmd($)
  const ui = await pane($, 'terminal', 194)
  seen.listing.exitCode = 2
  await seen.clock.advance(5000)
  expect(lastStatus(seen)).toBeUndefined()
  await ui.redraw()
  expect(await textOf(ui)).toContain('doing A')
  seen.listing.exitCode = 0
  await seen.clock.advance(5000)
  expect(lastStatus(seen)).toBe('Implement(1)')
  seen.listing.throws = true
  await seen.clock.advance(5000)
  expect(lastStatus(seen)).toBeUndefined()
  await ui.redraw()
  expect(await textOf(ui)).toContain('doing A')
})

test('status line in the demo: the live rows are still counted while the pane draws the demo', async ($, on) => {
  const seen = await seeded($, on, {}, { rows: [doing('a', 'doing A')] })
  await demoCmd($, 'demo parallel')
  await seen.clock.advance(5000)
  expect(lastStatus(seen)).toBe('Implement(1)')
  expect(await textOf(await pane($, 'terminal', 194))).not.toContain('doing A')
})

test('a gate decision no longer reaches the status line', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], { [CONFIG]: cfg, [DECISION]: deny(NOW - 60_000) })
  await start($)
  expect(seen.statuses).toEqual([undefined])
})

test('polls every 5 s and picks up a new run', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], { [CONFIG]: cfg })
  await start($)
  expect(lastStatus(seen)).toBe(undefined)
  seen.listing.stdout = list(atStage('plan', 1))
  await clock.advance(5000)
  expect(lastStatus(seen)).toBe('Plan(1)')
})

for (const [name, text] of [
  ['not JSON', '{"ts": 1, "tool"'],
  ['partial (no decision field)', JSON.stringify({ ts: NOW, tool: 'Write', target: 'a/x.md' })],
] as const) {
  test(`a decision file that is ${name} is no decision`, async ($, on) => {
    mock.clock(on, { now: NOW })
    world(on, ['terminal'], { [CONFIG]: cfg, [DECISION]: text })
    await start($)
    const ui = await pane($, 'terminal')
    expect(await ui.find({ type: 'Text', text: 'No gated call decided yet.' })).toBeDefined()
  })
}

for (const surface of SURFACES) {
  test(`${surface}: toast: first poll and old denies are silent; a newer deny toasts once`, async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const files: Files = { [CONFIG]: cfg, [DECISION]: deny(NOW - 1000) }
    const seen = world(on, [surface], files)
    await start($, surface)
    await clock.advance(5000)
    expect(seen.toasts).toEqual([])
    files[DECISION] = deny(NOW + 1000)
    await clock.advance(5000)
    expect(seen.toasts).toEqual(["⛔ goal gate blocked Write: a/x.md — finish the harness run, don't script around it"])
    await clock.advance(5000)
    expect(seen.toasts.length).toBe(1)
  })
}

test('toast: with teams installed too, one toast names the conflict and the route', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const files: Files = { [CONFIG]: cfg, '.claude/teams-dispatch.json': '{}', [DECISION]: deny(NOW - 1000) }
  const seen = world(on, ['terminal'], files)
  await start($)
  await clock.advance(5000)
  files[DECISION] = deny(NOW + 1000)
  await clock.advance(5000)
  expect(seen.toasts).toHaveLength(1)
  expect(seen.toasts[0]).toContain('harness and teams gates')
  expect(seen.toasts[0]).toContain('teams:orchestrate')
})

const GATE = '.claude/hooks/goal-gate.mjs'
const STALE_TOAST = '⚠ project goal gate is out of date — run harness:update'

test('stale gate: the project copy differs from the plugin\'s, one toast at session start', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], { [CONFIG]: cfg, [GATE]: 'old', 'hooks/goal-gate.mjs': 'new' })
  await start($)
  await clock.advance(20000)
  expect(seen.toasts).toEqual([STALE_TOAST])
})

test('stale gate: identical or absent project copy gives no toast', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const same = world(on, ['terminal'], { [CONFIG]: cfg, [GATE]: 'same', 'hooks/goal-gate.mjs': 'same' })
  await start($)
  await clock.advance(20000)
  expect(same.toasts).toEqual([])
})

test('stale gate: no project copy gives no toast', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], { [CONFIG]: cfg, 'hooks/goal-gate.mjs': 'new' })
  await start($)
  await clock.advance(20000)
  expect(seen.toasts).toEqual([])
})

test('read error: no throw, the gate state stays', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const files: Files = { [CONFIG]: cfg, [DECISION]: deny(NOW) }
  world(on, ['terminal'], files)
  await start($)
  files[CONFIG] = new Error('EACCES')
  await clock.advance(5000)
  files[CONFIG] = '{not json'
  await clock.advance(5000)
  const ui = await pane($, 'terminal')
  expect(await ui.find({ type: 'Text', text: 'Last decision: deny (Write a/x.md, 0 min ago)' })).toBeDefined()
})

const pane = ($: Engine, surface: Surface, bodyColumns = 80) =>
  $.ui.mount({ plugin: 'harness', surface, component: 'Pane', requestId: 'harness-status', props: { title: 'Harness', isFocused: false, bodyColumns, placement: 'dock' } } as never)

for (const surface of SURFACES) {
  test(`${surface}: pane with no config says so`, async ($, on) => {
    mock.clock(on, { now: NOW })
    world(on, [surface], {})
    await start($)
    const ui = await pane($, surface)
    expect(await ui.find({ type: 'Text', text: 'No gate configured: .claude/harness-gate.json is not in this project.' })).toBeDefined()
  })

  test(`${surface}: pane armed with no decision lists patterns, window and the engage text`, async ($, on) => {
    mock.clock(on, { now: NOW })
    world(on, [surface], { [CONFIG]: cfg })
    await start($)
    const ui = await pane($, surface)
    expect(await ui.find({ type: 'Text', text: 'Gated patterns (3):' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '3 h' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'No gated call decided yet.' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'A mention in text does not engage it.' })).toBeDefined()
  })

  test(`${surface}: pane with a recent deny shows tool, target, reason, age`, async ($, on) => {
    mock.clock(on, { now: NOW })
    world(on, [surface], { [CONFIG]: cfg, [DECISION]: deny(NOW - 120_000) })
    await start($)
    const ui = await pane($, surface)
    expect(await ui.find({ type: 'Text', text: 'Last decision: deny (Write a/x.md, 2 min ago)' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Reason: gated' })).toBeDefined()
  })
}

const cmd = ($: Engine) => $.command.run({ command: 'harness-status', args: '', origin: { kind: 'user' }, presentation: { isFullscreen: false, columns: 80 } } as never)

test('/harness-status answers and opens the pane; session start alone opens nothing', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], { [CONFIG]: cfg })
  await start($)
  expect(seen.opened).toEqual([])
  const r = await cmd($)
  expect(seen.opened).toEqual(['harness-status'])
  expect(JSON.stringify(r)).toContain('pane opened')
})

// close: Esc (closeOnEscape on the open), q (the dismiss button), the command again
test('close 1/3: the pane is opened to close on Escape', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], { [CONFIG]: cfg })
  await start($)
  await cmd($)
  expect(seen.openArgs[0]).toMatchObject({ id: 'harness-status', focus: true, closeOnEscape: true })
})

test('footer Input: terminal, desktop and vscode have one; mobile has none and keeps its Buttons', async ($, on) => {
  mock.clock(on, { now: NOW })
  world(on, [...SURFACES], { [CONFIG]: cfg })
  await start($)
  for (const surface of SURFACES) {
    const ui = await pane($, surface)
    expect([surface, (await ui.find({ type: 'Input' })) !== undefined]).toEqual([surface, surface !== 'mobile'])
    expect([surface, (await ui.find({ key: 'close' })) !== undefined]).toEqual([surface, true])
  }
})

test('close 2/3: the q button dismisses the pane', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], { [CONFIG]: cfg })
  await start($)
  const ui = await pane($, 'terminal')
  expect((await ui.find({ key: 'close' }))?.props).toMatchObject({ role: 'dismiss', hotkey: 'q' })
  await ui.press({ key: 'close' })
  expect(seen.closed).toEqual(['harness-status'])
})

// the footer row: the Box holding the close Button; its Text, Button labels and Input placeholder in render order
const footerOf = async (ui: Ui): Promise<{ parts: { kind: string; text: string; dim: boolean; wrap?: string }[]; joined: string; box: Node }> => {
  let box: Node | null = null
  const walk = (n: unknown) => {
    if (box !== null || typeof n === 'string' || n === null || typeof n !== 'object') return
    const node = n as Node
    const kids = (node.children ?? []) as Node[]
    if (kids.some(k => k.type === 'Button' && (k.props as { hotkey?: string })?.hotkey === 'q')) box = node
    else kids.forEach(walk)
  }
  walk(await ui.drawn())
  const parts: { kind: string; text: string; dim: boolean; wrap?: string }[] = []
  const leaves = (n: unknown) => {
    if (typeof n === 'string' || n === null || typeof n !== 'object') return
    const node = n as Node
    const p = (node.props ?? {}) as { label?: string; placeholder?: string; dimColor?: boolean; wrap?: string }
    if (node.type === 'Text') parts.push({ kind: 'Text', text: flat(node), dim: p.dimColor === true, wrap: p.wrap })
    else if (node.type === 'Button') parts.push({ kind: 'Button', text: p.label ?? '', dim: false })
    else if (node.type === 'Input') parts.push({ kind: 'Input', text: p.placeholder ?? '', dim: false })
    else ((node.children ?? []) as unknown[]).forEach(leaves)
  }
  leaves(box)
  return { parts, joined: parts.map(x => x.text).join(' '), box: box! }
}
const inputBoxOf = (footer: Node): Node =>
  ((footer.children ?? []) as Node[]).find(k => typeof k === 'object' && k !== null && ((k.children ?? []) as Node[]).some(c => c?.type === 'Input'))!
const wordsOf =(s: string) => s.split(/[\s·,]+/).filter(w => /^[\p{L}-]{2,}$|^\/harness-status$/u.test(w))

async function footerPinned($: Engine, on: On, language: string, rows: object[]) {
  await seeded($, on, demoRun(), { language, rows })
  const f = await footerOf(await pane($, 'terminal', 194))
  expect(f.box.props).not.toHaveProperty('flexDirection')
  for (const t of ['[ ]', '1-4', 'Esc', 'q']) expect(f.joined.split(t).length - 1).toBe(1)
  expect(wordsOf(f.joined).filter((w, i, a) => a.indexOf(w) !== i)).toEqual([])
  for (const p of f.parts.filter(x => x.kind === 'Text')) {
    expect(p.dim).toBe(true)
    expect(p.wrap).toBe('truncate-end') // cut with …, never wrapped to a second row
  }
  // drawn width: lead + [ q ] + tail with their gaps fit the 110-column pane's inner width (46), single run
  const tx = f.parts.filter(x => x.kind === 'Text').map(x => x.text)
  const cells = (s: string) => [...s].reduce((a, c) => a + (/[ᄀ-ᅟ⺀-꓏가-힣＀-｠]/.test(c) ? 2 : 1), 0)
  expect(cells(tx[0]) + 1 + 5 + 1 + cells(tx[1])).toBeLessThanOrEqual(46)
  expect(f.joined).not.toContain('/harness-status')
  // the host Input draws '⏎ submit' beside the keys: its wrapping Box is one row high so the hint is clipped, never a 2nd/3rd row
  expect(inputBoxOf(f.box).props).toMatchObject({ height: 1, overflow: 'hidden' })
  expect(f.parts.find(x => x.kind === 'Input')?.text).toBe('')
  expect(f.joined).not.toMatch(/\[ ?close|close \[q\]|닫기 \[q\]|q close(?!s)|q 닫기/)
  const btns = f.parts.filter(x => x.kind === 'Button').map(x => x.text)
  expect(btns).toEqual(rows.length > 1 ? ['q', ...(language === 'English' ? ['prev', 'next'] : ['이전', '다음'])] : ['q'])
  return f.joined
}
test('footer en, single run: each key once, no word twice, footer Text dim, one row', async ($, on) => {
  expect(await footerPinned($, on, 'English', [csv()])).toBe('[ ] run · 1-4 tab · Esc or q closes ')
})
test('footer ko, single run: each key once, no word twice, footer Text dim, one row', async ($, on) => {
  expect(await footerPinned($, on, 'Korean', [csv()])).toBe('[ ] 실행 · 1-4 탭 · Esc 또는 q 로 닫기 ')
})
test('footer en, several runs: prev and next join the row, keys still once', async ($, on) => {
  await footerPinned($, on, 'English', [acting('demo'), acting('other')])
})
test('footer ko, several runs: prev and next join the row, keys still once', async ($, on) => {
  await footerPinned($, on, 'Korean', [acting('demo'), acting('other')])
})

for (const language of ['English', 'Korean']) {
  for (const many of [false, true]) {
    test(`footer ${language} at the 110-column pane (inner width 46), ${many ? 'several runs' : 'one run'}: prev and next left out, the Input hint cannot add a row`, async ($, on) => {
      await seeded($, on, demoRun(), { language, rows: many ? [acting('demo'), acting('other')] : [csv()] })
      const f = await footerOf(await pane($, 'terminal', 50))
      expect(f.parts.filter(x => x.kind === 'Button').map(x => x.text)).toEqual(['q'])
      expect(inputBoxOf(f.box).props).toMatchObject({ height: 1, overflow: 'hidden' })
      expect(f.joined).not.toContain('/harness-status')
    })
  }
  test(`footer ${language} at the old 48 width, several runs: prev and next left out`, async ($, on) => {
    await seeded($, on, demoRun(), { language, rows: [acting('demo'), acting('other')] })
    const f = await footerOf(await pane($, 'terminal', 48))
    expect(f.parts.filter(x => x.kind === 'Button').map(x => x.text)).toEqual(['q'])
    expect(f.joined).not.toContain('/harness-status')
  })
}

test('close 3/3: the command again closes an open pane, a third time opens it', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], { [CONFIG]: cfg })
  await start($)
  await cmd($)
  const r = JSON.stringify(await cmd($))
  expect(seen.closed).toEqual(['harness-status'])
  expect(r).toContain('pane closed')
  await cmd($)
  expect(seen.opened).toEqual(['harness-status', 'harness-status'])
})

// card 55: the pane's autoFocus Input takes a typed slash command; held until Enter, then mapped by status.ts paneSlash
test('typed /harness-status closes: /harness-status typed into the pane holds the keys, and its submit closes the pane', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], { [CONFIG]: cfg })
  await start($)
  const ui = await pane($, 'terminal')
  await ui.input({ key: 'keys', text: '/harness-status', kind: 'change' })
  expect(seen.closed).toEqual([]) // the q, [ and digits inside slash text press nothing
  await ui.input({ key: 'keys', text: '/harness-status', kind: 'submit' })
  expect(seen.closed).toEqual(['harness-status'])
})

test('a /name args typed into the pane runs that command, not awaited; text with no slash submits nothing', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], { [CONFIG]: cfg })
  const ran: unknown[] = []
  on('command.run', { command: 'help' }, (_$, e) => { ran.push(e.args); return { text: 'ok' } as never })
  await start($)
  const ui = await pane($, 'terminal')
  await ui.input({ key: 'keys', text: '/help q 2', kind: 'change' })
  await ui.input({ key: 'keys', text: '/help q 2', kind: 'submit' })
  await ui.input({ key: 'keys', text: 'x', kind: 'submit' })
  expect(ran).toEqual(['q 2'])
  expect(seen.closed).toEqual([])
})

test('the old command name is gone', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], { [CONFIG]: cfg })
  await start($)
  expect(seen.commands).not.toContain('harness-gate')
})

// ---- run view: Flow / Detail tabs and the band ----
const RUN = '.harness-run/demo'
const specJson = JSON.stringify({ goal: 'Build demo', subgoals: [{ id: 'S1', title: 'first' }, { id: 'S2', title: 'second' }, { id: 'S3', title: 'third' }] })
const manifestJson = JSON.stringify({ request: 'Build demo\nmore lines', subgoals: [{ id: 'S1', order: 1 }, { id: 'S2', order: 2 }, { id: 'S3', order: 3 }] })
// S1 passed, S2 implemented and tested (not gated yet), S3 untouched
const demoRun = (over: Files = {}): Files => ({
  [`${RUN}/manifest.json`]: manifestJson,
  [`${RUN}/01-plan.md`]: '# plan',
  [`${RUN}/02-goal-spec.json`]: specJson,
  [`${RUN}/02-critique.json`]: JSON.stringify({ sound: true, problems: [] }),
  [`${RUN}/subgoals/S1/impl-1.md`]: 'x',
  [`${RUN}/subgoals/S1/result.json`]: JSON.stringify({ id: 'S1', passed: true, attempts: 1 }),
  [`${RUN}/subgoals/S2/impl-1.md`]: 'x',
  [`${RUN}/subgoals/S2/test-1.json`]: JSON.stringify({ verified: true }),
  ...over,
})

// the directory table of `world` from the file map; `ages` is how long ago a file changed (ms)
function dirsOf(files: Files, ages: Record<string, number> = {}): Dirs {
  const dirs: Dirs = {}
  for (const k of Object.keys(files)) {
    if (!k.startsWith('.harness-run/')) continue
    const parts = k.split('/')
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/')
      const name = parts[i]!
      const entries = (dirs[dir] ??= [])
      if (entries.some(e => e[0] === name)) continue
      entries.push([name, i < parts.length - 1 ? 'dir' : 'file', i < parts.length - 1 ? 0 : NOW - (ages[k] ?? 60_000)])
    }
  }
  return dirs
}

type Ui = Awaited<ReturnType<typeof pane>>
const shown = async (ui: Ui) => JSON.stringify(await ui.drawn())
// the four tabs (hotkeys 1-4); the close button (q) and the run keys (the card's [ and ] are p and n) are tested apart
const buttons = async (ui: Ui) => (await ui.findAll({ type: 'Button' })).map(b => b.props as { label: string; hotkey?: string }).filter(b => /^[1-4]$/.test(b.hotkey ?? ''))

// The test's drawing, read as a person reads it: a `Text` whose children are `Text` segments is one line.
type Node = { type?: string; props?: Record<string, unknown>; children?: unknown[] }
const flat = (n: unknown): string => (typeof n === 'string' ? n : (((n as Node).children ?? []) as unknown[]).map(flat).join(''))
const linesOf = (tree: unknown): string[] => {
  const out: string[] = []
  const walk = (n: unknown) => {
    if (typeof n === 'string' || n === null || typeof n !== 'object') return
    const node = n as Node
    if (node.type === 'Text') out.push(flat(node))
    else (node.children ?? []).forEach(walk)
  }
  walk(tree)
  return out
}
const textOf = async (ui: Ui) => linesOf(await ui.drawn()).join('\n')

// rows: what `fallback-check --list --json` prints; the default is one open run, `demo`, whose files are `files`
async function seeded($: Engine, on: On, files: Files, opts: { language?: string; surfaces?: readonly Surface[]; rows?: object[] } = {}) {
  const clock = mock.clock(on, { now: NOW })
  const seen = Object.assign(world(on, opts.surfaces ?? ['terminal'], files, dirsOf(files)), { clock })
  seen.listing.stdout = list(opts.rows ?? [acting('demo', { passed: 1, total: 3 })])
  on('settings.read', () => ({ value: opts.language === undefined ? {} : { language: opts.language } }) as never)
  await start($)
  return seen
}

const csvRounds = [{
  round: 1, file: '02-critique.r1.json', sound: false,
  problems: [
    { severity: 'major', text: '"export button" has no check that a file downloads' },
    { severity: 'major', text: 'the large-report subgoal edits the auth middleware' },
    { severity: 'nit', text: 'subgoal titles mix verbs and nouns' },
    { severity: 'major', text: 'no subgoal covers an empty report' },
    { severity: 'major', text: 'the goal spec names no column order' },
  ],
}]
const csv = (o: object = {}) => rowJson('demo', {
  stage: 'setgoal', round: 2, started_at: iso(72 * 60_000), total: 3, rounds: csvRounds, severity: { blocker: 0, major: 4, minor: 0, nit: 1 },
  now: nowJson({
    stage: 'setgoal', round: 2, cost_usd: 3.4, doing: 'SetGoal is rewriting the spec after critique round 1 rejected it',
    last_step: 'edited the goal spec — split "export button" into two subgoals', next: 'critique round 2 judges the new spec',
  }),
  ...o,
})

for (const surface of SURFACES) {
  test(`${surface}: Now tab: tabs 1-4, Now with doing, round n of max and time in stage, last step with age, You, the rail with its loop`, async ($, on) => {
    await seeded($, on, demoRun(), { surfaces: [surface], rows: [csv()] })
    const ui = await pane($, surface, 194)
    expect(await buttons(ui)).toMatchObject([
      { label: '● Now', hotkey: '1' },
      { label: 'Flow', hotkey: '2' },
      { label: 'Findings', hotkey: '3' },
      { label: 'Gate rules', hotkey: '4' },
    ])
    const text = await textOf(ui)
    expect(text).toContain('SetGoal is rewriting the spec after critique round 1 rejected it')
    expect(text).toContain('round 2 of 3 · 6m in this stage')
    expect(text).toContain('last step: edited the goal spec — split "export button" into two subgoals')
    expect(text).toContain('12s ago')
    expect(text).toContain('nothing needed · next: critique round 2 judges the new spec')
    expect(text).toContain('✔ Plan ━━ ✔ SetGoal ━━ ✘ Critique ━━ ● SetGoal again ┄┄ ○ Critique ┄┄ ○ Subgoals 0/3 ┄┄ ○ Goal gate ┄┄ ○ Report')
    expect(text).toContain('running · 1h 12m · $3.40')
    // the latest round, by severity
    expect(text).toContain('Critique round 1 · rejected · 4 major, 1 nit')
    expect(text).toMatch(/major\s+"export button" has no check/)
  })
}

test('You line: waiting.what with ⚑ when the run waits on you', async ($, on) => {
  await seeded($, on, {}, { rows: [waiting('demo')] })
  const text = await textOf(await pane($, 'terminal', 194))
  expect(text).toContain('⚑ You   approve the goal spec')
  expect(text).not.toContain('nothing needed')
  expect(text).toContain('waiting on you')
  expect(text).toContain('◌ Now')
})

test('Now line: a spinner glyph while the run acts, ◌ when it does not', async ($, on) => {
  await seeded($, on, {}, { rows: [acting('demo')] })
  expect(await textOf(await pane($, 'terminal', 194))).toMatch(/[✎⌕▸] Now   Subgoal s2 is being built/)
})

test('Findings tab: the node rollup over every round', async ($, on) => {
  await seeded($, on, {}, { rows: [csv()] })
  const ui = await pane($, 'terminal', 194)
  await ui.press({ key: 'findings' })
  await ui.redraw() // the stubbed $.state does not notify readers
  const text = await textOf(ui)
  expect(text).toContain('All rounds · 4 major, 1 nit')
  expect(text).toContain('Critique round 1 · rejected · 4 major, 1 nit')
  expect((await buttons(ui))[2]).toMatchObject({ label: '● Findings' })
})

const twoRounds = () => csv({
  stage: 'setgoal', round: 2, severity: { blocker: 1, major: 4, minor: 2, nit: 1 },
  rounds: [...csvRounds, { round: 2, file: '02-critique.json', sound: false, problems: [
    { severity: 'minor', text: 'subgoal s3 has no owner' },
    { severity: 'blocker', text: 'the column order is not in the goal spec' },
    { severity: 'minor', text: 'AC-4 names no command' },
  ] }],
})

test('two rounds: Now shows round 2 with a +n line; Findings lists both rounds under the rollup', async ($, on) => {
  await seeded($, on, {}, { rows: [twoRounds()] })
  const ui = await pane($, 'terminal', 194)
  const now = await textOf(ui)
  expect(now).toContain('Critique round 2 · rejected · 1 blocker, 2 minor')
  expect(now).toMatch(/blocker\s+the column order is not in the goal spec/)
  expect(now).toMatch(/\+1: 1 minor · Findings \(3\)/)
  await ui.press({ key: 'findings' })
  await ui.redraw()
  const all = await textOf(ui)
  expect(all).toContain('All rounds · 1 blocker, 4 major, 2 minor, 1 nit')
  expect(all).toContain('Critique round 1 · rejected · 4 major, 1 nit')
  expect(all).toContain('Critique round 2 · rejected · 1 blocker, 2 minor')
  expect(all.indexOf('round 1 ·')).toBeLessThan(all.indexOf('round 2 ·'))
})

test('narrow pane: the tab row stays one row of Buttons with the short labels, nothing wraps past the width', async ($, on) => {
  await seeded($, on, demoRun(), { rows: [csv()] })
  const ui = await pane($, 'terminal', 44)
  expect((await buttons(ui)).map(b => b.label)).toEqual(['● Now', 'Flow', 'Findings', 'Rules'])
  expect(await shown(ui)).toContain('{"type":"Box","props":{"flexShrink":0},"children":[{"type":"Box","props":{"columnGap":3}')
  // every line the drawing makes is cut to the inside of the frame (44 less border and padding)
  for (const l of linesOf(await ui.drawn())) expect([l, Array.from(l).length <= 40]).toEqual([l, true])
})

test('Flow tab: a line per subgoal from the run files, and the 1/3 bar', async ($, on) => {
  await seeded($, on, demoRun(), { rows: [acting('demo', { total: 3, passed: 1 })] })
  const ui = await pane($, 'terminal')
  await ui.press({ key: 'flow' })
  await ui.redraw()
  const text = await shown(ui)
  for (const mark of ['"✔"', '"●"', '"○"', ' S1 first', ' S2 second', ' S3 third']) expect(text).toContain(mark)
  expect(text.indexOf(' S1 first')).toBeLessThan(text.indexOf(' S2 second'))
  expect(text.indexOf(' S2 second')).toBeLessThan(text.indexOf(' S3 third'))
  expect(await ui.find({ type: 'Text', text: /1\/3/ })).toBeDefined()
})

test('Flow tab: the run the pane shows decides whose files it reads', async ($, on) => {
  const other = '.harness-run/other'
  const files = demoRun({ [`${other}/manifest.json`]: manifestJson, [`${other}/01-plan.md`]: '# plan', [`${other}/02-goal-spec.json`]: JSON.stringify({ subgoals: [{ id: 'X1', title: 'only here' }] }) })
  await seeded($, on, files, { rows: [acting('demo'), acting('other')] })
  const ui = await pane($, 'terminal')
  await ui.press({ key: 'next' })
  await ui.press({ key: 'flow' })
  await ui.redraw()
  const text = await shown(ui)
  expect(text).toContain('only here')
  expect(text).not.toContain(' S1 first')
})

test('goal gate result shows the percentage bar', async ($, on) => {
  await seeded($, on, demoRun({ [`${RUN}/04-goal-gate.json`]: JSON.stringify({ match_pct: 92, pass: true }) }))
  const ui = await pane($, 'terminal')
  await ui.press({ key: 'flow' })
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: /92%/ })).toBeDefined()
})

// S2 rejected twice by its gate, passed on the third try; S1 passed first time
const retriedRun = (over: Files = {}) => demoRun({
  [`${RUN}/subgoals/S2/gate-1.json`]: JSON.stringify({ pass: false, reason: 'tests red', gaps: ['no case for empty input'] }),
  [`${RUN}/subgoals/S2/gate-2.json`]: JSON.stringify({ pass: false, reason: 'still red' }),
  [`${RUN}/subgoals/S2/gate-3.json`]: JSON.stringify({ pass: true, reason: 'ok' }),
  [`${RUN}/subgoals/S2/result.json`]: JSON.stringify({ id: 'S2', passed: true, attempts: 3 }),
  ...over,
})

// the Flow tab (2) or the Gate rules tab (4) of the pane, drawn
const tabbed = async ($: Engine, tab: 'flow' | 'rules') => {
  const ui = await pane($, 'terminal')
  await ui.press({ key: tab })
  await ui.redraw()
  return ui
}

// what the node says about the failed stages of `demo` (the pane reads reasons from the row, not the run files)
const nodeFail = (key: string, reason: string, o: object = {}) => ({ key: `demo|${key}`, at: NOW, what: 'x', reason, next_step: 'retry 1/3', severity: 'info', ...o })
const retriedFailures = [nodeFail('gate|S2|1', 'tests red; no case for empty input'), nodeFail('gate|S2|2', 'still red')]

test('Flow: a rejected gate attempt shows its reason and the retry nested under it', async ($, on) => {
  await seeded($, on, retriedRun(), { rows: [acting('demo', { failures: retriedFailures })] })
  const text = await shown(await tabbed($, 'flow'))
  const at = (s: string) => text.indexOf(s)
  expect(at(' attempt 1')).toBeLessThan(at('↳ tests red; no case for empty input'))
  expect(at('↳ tests red; no case for empty input')).toBeLessThan(at(' attempt 2'))
  expect(at(' attempt 2')).toBeLessThan(at('↳ still red'))
  expect(at('↳ still red')).toBeLessThan(at(' attempt 3'))
  expect(text).not.toContain('↳ ok')
})

test('Flow: a rejected critique keeps the reason the node gave', async ($, on) => {
  await seeded($, on, demoRun({
    [`${RUN}/02-critique.json`]: JSON.stringify({ sound: false, problems: ['AC-2 has no check', 'S3 too big'], blocking: ['no test plan'] }),
  }), { rows: [acting('demo', { failures: [nodeFail('critique|1', 'older round'), nodeFail('critique|2', 'no test plan; AC-2 has no check; S3 too big')] })] })
  const text = await shown(await tabbed($, 'flow'))
  expect(text).toContain('↳ no test plan; AC-2 has no check; S3 too big')
  expect(text).toContain('"✘"')
})

test('Flow: a failing goal gate shows the reason the node gave', async ($, on) => {
  await seeded($, on, retriedRun({ [`${RUN}/04-goal-gate.json`]: JSON.stringify({ match_pct: 70, pass: false }) }), { rows: [acting('demo', { failures: [nodeFail('goal|1', 'AC-2 not met')] })] })
  expect(await shown(await tabbed($, 'flow'))).toContain('↳ AC-2 not met')
})

test('Flow: with no failure from the node a rejected file shows no reason', async ($, on) => {
  await seeded($, on, retriedRun({ [`${RUN}/04-goal-gate.json`]: JSON.stringify({ match_pct: 70, pass: false, reason: 'read from the file' }) }))
  const text = await shown(await tabbed($, 'flow'))
  expect(text).not.toContain('read from the file')
  expect(text).not.toContain('tests red')
})

test('Gate rules: per subgoal the result and every gate verdict; the gate rules folded under it', async ($, on) => {
  await seeded($, on, retriedRun({ [CONFIG]: cfg }), { rows: [acting('demo', { failures: retriedFailures })] })
  const ui = await tabbed($, 'rules') // the stubbed $.state does not notify readers: tabbed redraws
  const text = await shown(ui)
  for (const word of ['passed · 3 tries', 'gate 1: rejected — tests red; no case for empty input', 'gate 2: rejected — still red', 'gate 3: passed', 'Gate rules']) {
    expect(text).toContain(word)
  }
  expect(text).not.toContain('To do')
  expect(await ui.find({ type: 'Text', text: 'Gated patterns (3): ^a/, ^b/, ^c/' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Engagement window: 3 h' })).toBeDefined()
})

test('Gate rules: a failed subgoal with a stalled retry says so', async ($, on) => {
  await seeded($, on, demoRun({
    [`${RUN}/subgoals/S2/gate-1.json`]: JSON.stringify({ pass: false, reason: 'tests red' }),
    [`${RUN}/subgoals/S2/result.json`]: JSON.stringify({ id: 'S2', passed: false, attempts: 1, stalled: true }),
  }), { rows: [acting('demo', { failures: [nodeFail('gate|S2|1', 'tests red')] })] })
  const text = await shown(await tabbed($, 'rules'))
  for (const word of ['failed · 1 tries', 'stalled: the retry changed nothing', 'gate 1: rejected — tests red']) expect(text).toContain(word)
})

test('no open run: the Gate rules tab by default, the no-run sentence on Flow', async ($, on) => {
  await seeded($, on, { [CONFIG]: cfg }, { rows: [] })
  const ui = await pane($, 'terminal')
  expect(await ui.find({ type: 'Text', text: 'Gated patterns (3): ^a/, ^b/, ^c/' })).toBeDefined()
  await ui.press({ key: 'flow' })
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: 'No harness run in this folder.' })).toBeDefined()
})

test("graph's broker dir is not a harness run", async ($, on) => {
  await seeded($, on, { '.harness-run/broker/runs/x.json': '{}', [CONFIG]: cfg }, { rows: [] })
  const ui = await pane($, 'terminal')
  await ui.press({ key: 'flow' })
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: 'No harness run in this folder.' })).toBeDefined()
})

test('a stalled run says stalled, a run that waits on you says so; the node decides which runs are open', async ($, on) => {
  await seeded($, on, {}, { rows: [rowJson('old', { stalled: true, now: nowJson() }), acting('b')] })
  expect(await textOf(await pane($, 'terminal', 194))).toContain('stalled')
})

test('korean: the tabs, the close key and the Flow and Gate rules text come from the ko table', async ($, on) => {
  await seeded($, on, demoRun({ [CONFIG]: cfg }), { language: 'Korean' })
  const ui = await pane($, 'terminal', 194)
  expect((await buttons(ui)).map(b => b.label)).toEqual(['● 지금', '흐름', '발견', '게이트 규칙'])
  expect(await shown(ui)).toContain('Esc 또는')
  expect(await shown(ui)).not.toContain('closes')
  await ui.press({ key: 'flow' })
  await ui.redraw()
  const flow = await shown(ui)
  for (const word of ['계획', '비평', '게이트']) expect(flow).toContain(word)
  await ui.press({ key: 'rules' })
  await ui.redraw()
  const rules = await shown(ui)
  for (const word of ['아직 판정 전', '게이트 규칙']) expect(rules).toContain(word)
  for (const word of ['not judged', 'Gate rules', 'passed']) expect(rules).not.toContain(word)
})

test('/harness-status opens the pane on Now when a run is open, on the gate rules when none is', async ($, on) => {
  const seen = await seeded($, on, demoRun({ [CONFIG]: cfg }))
  await cmd($)
  expect(seen.opened).toEqual(['harness-status'])
  const ui = await pane($, 'terminal')
  expect(await buttons(ui)).toMatchObject([{ label: '● Now' }, { label: 'Flow' }, { label: 'Findings' }, { label: 'Gate rules' }])
  seen.listing.stdout = list([])
  await seen.clock.advance(5000)
  await ui.press({ key: 'rules' })
  await cmd($) // closes
  await cmd($) // opens again: no run, so the gate rules
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: 'Gated patterns (3): ^a/, ^b/, ^c/' })).toBeDefined()
})

test('an invalid gate config says it could not be read, not that it is missing; the reply is just the opened text', async ($, on) => {
  const seen = await seeded($, on, { [CONFIG]: '{not json' }, { rows: [] })
  const ui = await pane($, 'terminal')
  expect(await ui.find({ type: 'Text', text: 'Gate config .claude/harness-gate.json could not be read (invalid JSON).' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /is not in this project/ })).toBeUndefined()
  const r = await cmd($)
  expect(JSON.stringify(r)).toContain('"pane opened"')
  expect(JSON.stringify(r)).not.toContain('harness-status:')
})

const band = ($: Engine, on: On, hasSurvey = false, bodyColumns = 190, surface: Surface = 'terminal') => {
  return $.ui.mount({ plugin: 'harness', surface, component: 'AbovePrompt', props: { hasSurvey, bodyColumns } } as never)
}

test('band: hidden with no open runs', async ($, on) => {
  mock.clock(on, { now: NOW })
  world(on, ['terminal'], {})
  await start($)
  const ui = await band($, on)
  expect(await ui.find({ type: 'Text', text: 'harness' })).toBeUndefined()
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
})

test('band: hidden while a survey shows', async ($, on) => {
  await seeded($, on, {}, { rows: [acting('a')] })
  const ui = await band($, on, true)
  expect(await ui.find({ type: 'Text', text: 'harness' })).toBeUndefined()
})

for (const surface of SURFACES) {
test(`${surface}: band: three rows (doing and ⚑ / rail with the ▰▱ subgoals bar n/m / cost and the latest finding), +N for the other runs`, async ($, on) => {
  await seeded($, on, {}, { rows: [csv(), acting('other')], surfaces: [surface] })
  const rows = linesOf(await (await band($, on, false, 190, surface)).drawn()).slice(0, 3)
  expect(rows).toHaveLength(3)
  expect(rows[0]).toMatch(/^[✎⌕▸] harness demo · SetGoal is rewriting the spec after critique round 1 rejected it · round 2 of 3 +\+1 run$/)
  expect(rows[0]).not.toMatch(/\b6m\b/)
  expect(rows[0]!.trimEnd().endsWith('+1 run')).toBe(true)
  expect(rows[1]).toContain('✔ Plan ━━ ✔ SetGoal ━━ ✘ Critique ━━ ● SetGoal again')
  expect(rows[1]).toContain('▱▱▱ 0/3')
  expect(rows[2]).toContain('$3.40')
  expect(rows[2]).toContain('top finding: "export button" has no check')
})
}

test('band: a run that waits on you leads with ⚑, and cost reads — when now.json carries none', async ($, on) => {
  await seeded($, on, {}, { rows: [acting('a'), waiting('w')] })
  const rows = linesOf(await (await band($, on)).drawn()).slice(0, 3)
  expect(rows[0]).toMatch(/^⚑ harness w · .*asks you: approve the goal spec/)
  expect(rows[2]!.trimStart().startsWith('—')).toBe(true)
})

test('band: with graph runs under .harness-run/broker/runs there is no graph row', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], { ...graphFiles }, graphDirs)
  seen.listing.stdout = list([acting('a')])
  await start($)
  const text = linesOf(await (await band($, on)).drawn())
  expect(lastStatus(seen)).toBe('Implement(1)') // the node's rows only, graph files are not counted
  expect(text.slice(0, 3)).toHaveLength(3)
  expect(text.some(l => /graph/i.test(l))).toBe(false)
})

test('band at 110: low-priority segments drop first; the run name and ⚑ only truncate with …', async ($, on) => {
  const long = 'a-very-long-run-name-that-would-not-fit-with-its-doing-sentence'
  const ask = { who: 'you', what: 'approve the goal spec before critique round two starts and the large report subgoal begins building' }
  await seeded($, on, {}, { rows: [rowJson(long, { waiting: ask, stage: 'setgoal', now: nowJson({ waiting: ask, round: 2 }) }), acting('b')] })
  const rows = linesOf(await (await band($, on, false, 110)).drawn()).slice(0, 3)
  for (const l of rows) expect([l, Array.from(l).length <= 110]).toEqual([l, true])
  expect(rows[0]).toContain('⚑')
  expect(rows[0]).toContain('a-very-long-run-name')
  expect(rows[0]).not.toContain('round 2')
  expect(rows[0]).toContain('…')
  expect(rows[0]).toContain('+1')
})

// the band's open Button (card 56): one Button on row 1, pressed it opens the pane the way the command does
for (const [language, label, reserve] of [['English', 'open', 9], ['한국어', '열기', 9]] as const) {
  test(`band button (${language}): one "${label}" Button; a press opens harness-status with focus on the command's tab`, async ($, on) => {
    const seen = await seeded($, on, {}, { language, rows: [csv()] })
    const ui = await band($, on)
    const buttons = await ui.findAll({ type: 'Button' })
    expect(buttons.map(b => (b.props as { label: string }).label)).toEqual([label])
    expect(seen.opened).toEqual([])
    await ui.press({ key: 'open' })
    expect(seen.opened).toEqual(['harness-status'])
    expect(seen.openArgs[0]).toMatchObject({ id: 'harness-status', title: 'Harness', focus: true, closeOnEscape: true })
    // the same tab the command opens: a run is open, so Now
    expect(seen.store.get('paneTab')).toBe('now')
    expect(reserve).toBe(cells(label) + 5)
  })
}

test('band button: pressed with the pane already open it opens no second pane', async ($, on) => {
  const seen = await seeded($, on, {}, { rows: [csv()] })
  const ui = await band($, on)
  await ui.press({ key: 'open' })
  await ui.press({ key: 'open' })
  expect(seen.opened).toEqual(['harness-status'])
  expect(seen.panes).toHaveLength(1)
  await cmd($) // the command now closes it, as before
  expect(seen.closed).toEqual(['harness-status'])
})

for (const width of [110, 190]) {
  for (const [language, label] of [['English', 'open'], ['한국어', '열기']] as const) {
    test(`band button at ${width} (${language}): every row, row 1 with the drawn button, fits by display cells and the band is still three rows`, async ($, on) => {
      const ask = { who: 'you', what: 'approve the goal spec before critique round two starts and the large report subgoal begins building' }
      await seeded($, on, {}, { language, rows: [rowJson('a-very-long-run-name-that-would-not-fit-with-its-doing-sentence', { waiting: ask, stage: 'setgoal', now: nowJson({ waiting: ask, round: 2 }) }), acting('b')] })
      const ui = await band($, on, false, width)
      const rows = linesOf(await ui.drawn())
      expect(rows.slice(0, 3)).toHaveLength(3)
      // drawn() holds the text, not the Button: add the 1-column margin and `[ label ]` (label cells + 4), in cells (CJK = 2)
      expect(cells(rows[0]!) + cells(label) + 5).toBeLessThanOrEqual(width)
      expect((await ui.findAll({ type: 'Button' })).map(x => (x.props as { label: string }).label)).toEqual([label])
      expect(rows[0]).toMatch(/\+1( runs?)?$/) // the fixed segment (compact at 110) is not the one cut
      for (const l of rows.slice(1, 3)) expect(cells(l)).toBeLessThanOrEqual(width)
    })
  }
}

// ---- the run list: read through node, kept when a read fails ----
const doing = (slug: string, text: string, o: object = {}) => acting(slug, { now: nowJson({ doing: text }), ...o })

test('the list is read by node through $.plugin.root, for this folder; an answer shows the run, a failure swallowed', async ($, on) => {
  const seen = await seeded($, on, {}, { rows: [acting('a')] })
  const argv = seen.listing.calls[0]!
  expect(argv[0]).toBe('node')
  expect(argv[1]!.endsWith('/engine/fallback-check.mjs')).toBe(true)
  expect(argv.slice(2)).toEqual(['--list', '--json', '--cwd', '/proj'])
})

test('the last good list stays when --list --json exits non-zero, times out, or prints something that is not a list', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], {})
  seen.listing.stdout = list([doing('a', 'doing A')])
  await start($)
  const ui = await pane($, 'terminal', 194)
  const shownNow = async () => {
    await ui.redraw()
    return (await textOf(ui)).includes('doing A')
  }
  expect(await shownNow()).toBe(true)
  for (const bad of [{ exitCode: 1, stdout: list([]) }, { exitCode: 0, stdout: 'not json' }, { exitCode: 0, stdout: '' }, { exitCode: 0, stdout: '{"slug":"a"}' }]) {
    seen.listing.exitCode = bad.exitCode
    seen.listing.stdout = bad.stdout
    await clock.advance(5000)
    expect(await shownNow()).toBe(true)
  }
  seen.listing.exitCode = 0
  seen.listing.throws = true
  await clock.advance(5000)
  expect(await shownNow()).toBe(true)
  // a real answer, even an empty list, replaces it
  seen.listing.throws = false
  seen.listing.stdout = list([])
  await clock.advance(5000)
  expect(await shownNow()).toBe(false)
})

test('a first load that fails gives an empty list: no band, no throw', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], {})
  seen.listing.throws = true
  await start($)
  expect(linesOf(await (await band($, on)).drawn()).some(l => l.includes('harness'))).toBe(false)
})

// ---- [ and ]: the run the pane shows ----
const header = async (ui: Ui) => (await textOf(ui)).split('\n')[0]!

// A Button hotkey is one digit or lowercase letter (the engine refuses [ and ]), so the pane's autoFocus Input takes the
// literal keys: the pane never needs a click first. The header names [ ] because they work.
const typeKey = async (ui: Ui, text: string) => {
  await ui.input({ key: 'keys', text, kind: 'change' })
  await ui.redraw()
}
test('[ and ] switch between two open runs as key presses: run 2 of 2 after ], run 1 of 2 after [, the other run named in the tab row', async ($, on) => {
  const seen = await seeded($, on, {}, { rows: [doing('a', 'doing A', { stage: 'implement', passed: 1, total: 3 }), doing('b', 'doing B', { stage: 'critique' })] })
  const ui = await pane($, 'terminal', 194)
  expect(await header(ui)).toContain('run 1 of 2 ◀ [ ] ▶')
  // the key catcher is the pane's focus start (no click first) and no Client region is needed
  expect((await ui.find({ key: 'keys' }))?.props).toMatchObject({ autoFocus: true, value: '' })
  expect(await ui.find({ type: 'Client' })).toBeUndefined()
  // no Button claims a key the engine refuses, and none claims one the header does not name
  for (const b of await ui.findAll({ type: 'Button' })) expect(/^[0-9a-z]$/.test((b.props as { hotkey?: string }).hotkey ?? '0')).toBe(true)
  expect((await ui.find({ key: 'prev' }))?.props).not.toHaveProperty('hotkey')
  let text = await textOf(ui)
  expect(text).toContain('doing A')
  expect(text).toContain('other run: b · Critique')
  await typeKey(ui, ']')
  text = await textOf(ui)
  expect(await header(ui)).toContain('run 2 of 2')
  expect(text).toContain('doing B')
  expect(text).toContain('other run: a · Implement 1/3')
  expect(seen.store.get('selected')).toBe('b')
  await typeKey(ui, '[')
  expect(await header(ui)).toContain('run 1 of 2')
  expect(seen.store.get('selected')).toBe('a')
  // the field keeps what was typed until the pane is drawn again: the last character is the key
  await typeKey(ui, '[]')
  expect(await header(ui)).toContain('run 2 of 2')
  // any other key changes nothing
  await typeKey(ui, 'x')
  expect(await header(ui)).toContain('run 2 of 2')
  // the pointer: prev / next Buttons
  await ui.press({ key: 'prev' })
  await ui.redraw()
  expect(await header(ui)).toContain('run 1 of 2')
  await ui.press({ key: 'next' })
  await ui.redraw()
  expect(await header(ui)).toContain('run 2 of 2')
  // the ends: ] on the last and [ on the first change nothing, by key or Button
  await typeKey(ui, ']')
  expect(await header(ui)).toContain('run 2 of 2')
  expect(seen.store.get('selected')).toBe('b')
  await ui.press({ key: 'next' })
  await ui.redraw()
  expect(await header(ui)).toContain('run 2 of 2')
  await typeKey(ui, '[')
  await typeKey(ui, '[')
  expect(await header(ui)).toContain('run 1 of 2')
  expect(seen.store.get('selected')).toBe('a')
  await ui.press({ key: 'prev' })
  await ui.redraw()
  expect(await header(ui)).toContain('run 1 of 2')
  expect(seen.store.get('selected')).toBe('a')
})

// With the Input holding the focus ring it takes every printable key, so it carries the pane's other keys too.
test('the key catcher also takes 1-4 (tabs) and q (close), the keys its focus would otherwise swallow', async ($, on) => {
  const seen = await seeded($, on, {}, { rows: [doing('a', 'doing A'), doing('b', 'doing B')] })
  const ui = await pane($, 'terminal', 194)
  await typeKey(ui, '3')
  expect(seen.store.get('paneTab')).toBe('findings')
  await typeKey(ui, '1')
  expect(seen.store.get('paneTab')).toBe('now')
  await typeKey(ui, 'q')
  expect(seen.closed).toEqual(['harness-status'])
})

test('[ and ] walk one frozen order and stop at the ends: ] gives 2/3, 3/3, 3/3, 3/3 and [ the reverse to 1/3', async ($, on) => {
  const rej = (slug: string, text: string) => doing(slug, text, { rounds: [{ round: 1, sound: false, file: 'x', problems: [{ severity: 'major', text: 'no check' }] }] })
  const seen = world(on, ['terminal'], {})
  seen.listing.stdout = list([doing('tidy', 'doing tidy'), rej('csv', 'doing csv'), waiting('fix')])
  mock.clock(on, { now: NOW })
  await start($)
  await cmd($)
  const ui = await pane($, 'terminal', 194)
  const at = async () => (await header(ui)).match(/run \d of \d/)![0]
  // opening order: fix (waits), csv (unseen reject), tidy; opening reads 1 of 3
  expect(await at()).toBe('run 1 of 3')
  expect(seen.store.get('selected')).toBe('fix')
  const seq: string[] = []
  const slugs: unknown[] = []
  for (let i = 0; i < 4; i++) {
    await typeKey(ui, ']')
    seq.push(await at())
    slugs.push(seen.store.get('selected'))
  }
  expect(seq).toEqual(['run 2 of 3', 'run 3 of 3', 'run 3 of 3', 'run 3 of 3'])
  expect(slugs).toEqual(['csv', 'tidy', 'tidy', 'tidy'])
  // csv was looked at on the way: the order stayed, and [ is its exact reverse
  expect(seen.store.get('looked')).toMatchObject({ csv: 1 })
  const back: unknown[] = []
  for (let i = 0; i < 4; i++) {
    await typeKey(ui, '[')
    back.push(seen.store.get('selected'))
  }
  expect(back).toEqual(['csv', 'fix', 'fix', 'fix'])
})

test('the run with an unseen reject that opens first reads run 1 of 2, and stays first after ] and [', async ($, on) => {
  const rejected = doing('r', 'doing R', { rounds: [{ round: 1, sound: false, file: 'x', problems: [{ severity: 'major', text: 'no check' }] }] })
  const seen = await seeded($, on, {}, { rows: [doing('a', 'doing A'), rejected] })
  await cmd($)
  const ui = await pane($, 'terminal', 194)
  expect(await header(ui)).toContain('run 1 of 2')
  expect(seen.store.get('selected')).toBe('r')
  expect(seen.store.get('looked')).toEqual({ r: 1 })
  await typeKey(ui, ']')
  expect(await header(ui)).toContain('run 2 of 2')
  expect(seen.store.get('selected')).toBe('a')
  await typeKey(ui, '[')
  expect(await header(ui)).toContain('run 1 of 2')
  expect(seen.store.get('selected')).toBe('r')
})

test('a run that opens while the pane is open re-orders the list and the selection stays on its slug', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], {})
  seen.listing.stdout = list([doing('a', 'doing A'), doing('b', 'doing B')])
  await start($)
  await cmd($)
  const ui = await pane($, 'terminal', 194)
  await typeKey(ui, ']')
  expect(seen.store.get('selected')).toBe('b')
  seen.listing.stdout = list([doing('c', 'doing C'), doing('a', 'doing A'), doing('b', 'doing B')])
  await clock.advance(5000)
  await ui.redraw()
  expect(seen.store.get('selected')).toBe('b')
  expect(await textOf(ui)).toContain('doing B')
  expect(await header(ui)).toContain('run 3 of 3')
})

test('with one run [ and ] change nothing', async ($, on) => {
  const seen = await seeded($, on, {}, { rows: [doing('a', 'doing A')] })
  const ui = await pane($, 'terminal', 194)
  expect(await ui.find({ key: 'next' })).toBeUndefined()
  expect(await header(ui)).not.toContain('◀')
  expect(await header(ui)).toContain('run 1 of 1')
  expect(await textOf(ui)).not.toContain('other run')
  expect(seen.store.get('selected')).toBeUndefined()
})

test('the selection is kept by slug across refresh and reopen, and falls back to opening order when that run closes', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], {})
  seen.listing.stdout = list([doing('a', 'doing A'), doing('b', 'doing B')])
  await start($)
  await cmd($)
  const ui = await pane($, 'terminal', 194)
  await ui.press({ key: 'next' })
  // the order changes under it; the run shown does not
  seen.listing.stdout = list([doing('b', 'doing B'), doing('a', 'doing A'), doing('c', 'doing C')])
  await clock.advance(5000)
  await ui.redraw()
  expect(await textOf(ui)).toContain('doing B')
  // closed and opened again: still b
  await cmd($)
  await cmd($)
  await ui.redraw()
  expect(await textOf(ui)).toContain('doing B')
  expect(await header(ui)).toContain('run 1 of 3')
  // b is finished: the list no longer holds it, and opening order decides
  seen.listing.stdout = list([doing('a', 'doing A'), doing('c', 'doing C')])
  await clock.advance(5000)
  await ui.redraw()
  const text = await textOf(ui)
  expect(text).toContain('doing A')
  expect(text).not.toContain('doing B')
})

test('opening order: the run waiting on you, else one with a reject since you last looked, else the most recently changed', async ($, on) => {
  const rejected = doing('r', 'doing R', { rounds: [{ round: 1, sound: false, file: 'x', problems: [{ severity: 'major', text: 'no check' }] }] })
  await seeded($, on, {}, { rows: [doing('a', 'doing A'), rejected, waiting('w')] })
  expect(await textOf(await pane($, 'terminal', 194))).toContain('SetGoal waits for approval')
})

test('opening order without one waiting: the reject comes first, and marking it seen does not move the pane off it', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], {})
  const rejected = doing('r', 'doing R', { rounds: [{ round: 1, sound: false, file: 'x', problems: [{ severity: 'major', text: 'no check' }] }] })
  seen.listing.stdout = list([doing('a', 'doing A'), rejected])
  await start($)
  await cmd($) // opens on r and marks its reject as seen
  const ui = await pane($, 'terminal', 194)
  expect(await textOf(ui)).toContain('doing R')
  await clock.advance(5000)
  await ui.redraw()
  expect(await textOf(ui)).toContain('doing R')
  expect(seen.store.get('selected')).toBe('r')
  expect(seen.store.get('looked')).toEqual({ r: 1 })
})

test('opening order without a reject: the most recently changed run (the first of the list)', async ($, on) => {
  const seen = await seeded($, on, {}, { rows: [doing('newest', 'doing newest'), doing('older', 'doing older')] })
  await cmd($)
  expect(await textOf(await pane($, 'terminal', 194))).toContain('doing newest')
  expect(seen.store.get('selected')).toBe('newest')
})

// ---- the spinner: a faster interval, only while a shown run acts ----
const frames = (seen: { store: Map<string, unknown> }) => Number(seen.store.get('tick') ?? 0)

test('spinner: while a run acts and the band shows it, a frame every 800 ms (faster than the 5 s tick)', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], {})
  seen.listing.stdout = list([acting('a')])
  await start($)
  await clock.advance(1700)
  expect(frames(seen)).toBe(2)
  await clock.advance(3300)
  expect(frames(seen)).toBeGreaterThanOrEqual(6)
})

for (const [name, row] of [
  ['idle (no now.json)', rowJson('a')],
  ['waiting on you', waiting('a')],
  ['waiting on a vendor', rowJson('a', { waiting: { who: 'vendor', what: 'the model' }, now: nowJson({ waiting: { who: 'vendor', what: 'the model' } }) })],
  ['stalled', acting('a', { stalled: true })],
] as const) {
  test(`spinner: static when the run is ${name}`, async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    const seen = world(on, ['terminal'], {})
    seen.listing.stdout = list([row])
    await start($)
    await clock.advance(12_000)
    expect(frames(seen)).toBe(0)
  })
}

test('spinner: ends when the run starts waiting, and when no run is open', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], {})
  seen.listing.stdout = list([acting('a')])
  await start($)
  await clock.advance(5000)
  expect(frames(seen)).toBeGreaterThan(0)
  seen.listing.stdout = list([waiting('a')])
  await clock.advance(5000) // the refresh sees it; the interval is cancelled by the next frame at the latest
  const at = frames(seen)
  await clock.advance(10_000)
  expect(frames(seen)).toBe(at)
  seen.listing.stdout = list([acting('a')])
  await clock.advance(5000) // the refresh that sees it starts the interval at the end of this step
  await clock.advance(2000)
  expect(frames(seen)).toBeGreaterThan(at)
  const again = frames(seen)
  seen.listing.stdout = list([])
  await clock.advance(5000)
  const none = frames(seen)
  await clock.advance(10_000)
  expect(frames(seen)).toBe(none)
  expect(none).toBeGreaterThanOrEqual(again)
})

// ---- the demo: fixtures, no live run ----
const demoCmd = ($: Engine, args: string) => $.command.run({ command: 'harness-status', args, origin: { kind: 'user' }, presentation: { isFullscreen: false, columns: 80 } } as never)

test('the command registers a demo argument hint', async ($, on) => {
  const seen = await seeded($, on, {}, { rows: [] })
  expect(seen.commandArgs[0].argumentHint).toContain('demo')
})

for (const scenario of DEMO_SCENARIOS) {
  test(`demo ${scenario}: the pane and the band draw the fixture, not the live rows`, async ($, on) => {
    const seen = await seeded($, on, {}, { rows: [] })
    const r = await demoCmd($, `demo ${scenario}`)
    expect(JSON.stringify(r)).toContain(`demo: ${scenario}`)
    expect(JSON.stringify(r)).not.toContain('\\n')
    expect(seen.opened).toEqual(['harness-status'])
    const ordered = openingOrder(demoRows(scenario), {})
    // the pane's header and Now line are the fixture's
    const text = await textOf(await pane($, 'terminal', 194))
    expect(text).toContain(ordered[0]!.slug)
    // the band's rows are what the pure function draws for the fixture at this width
    const want = bandLines(ordered, { width: 190, nowMs: DEMO_NOW, tick: 0, reserve: 9 }).map(plain)
    expect(linesOf(await (await band($, on)).drawn()).slice(0, 3)).toEqual(want)
    expect(lastStatus(seen)).toBeUndefined() // no live rows open: the demo rows are not counted
  })
}

test('demo with no name steps through minimal, full, parallel, narrow; off leaves it and reads the live runs again', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const seen = world(on, ['terminal'], {})
  seen.listing.stdout = list([doing('live', 'doing live')])
  await start($)
  const calls = seen.listing.calls.length
  const names: string[] = []
  for (let i = 0; i < 5; i++) names.push(JSON.stringify(await demoCmd($, 'demo')).match(/demo: (\w+)/)![1]!)
  expect(names).toEqual(['minimal', 'full', 'parallel', 'narrow', 'minimal'])
  await clock.advance(5000)
  expect(seen.listing.calls.length).toBeGreaterThan(calls) // the list is read for the status line, which counts live rows
  expect(lastStatus(seen)).toBe('Implement(1)')
  const ui = await pane($, 'terminal', 194)
  expect(await textOf(ui)).not.toContain('doing live') // while the pane draws the demo
  expect(seen.closed).toEqual([]) // demo does not toggle the pane
  expect(JSON.stringify(await demoCmd($, 'demo off'))).toContain('demo off')
  await ui.redraw()
  expect(await textOf(ui)).toContain('doing live')
})

test('the demo text at 190 and 110 columns is what renderDemo returns, line by line within the width', () => {
  for (const s of DEMO_SCENARIOS) {
    for (const w of [190, 110]) {
      for (const l of renderDemo(s, w).split('\n')) expect([s, w, Array.from(l).length <= w]).toEqual([s, w, true])
    }
  }
})

// ---- no surface, no guard without its catch ----
test('no tool.call guard is registered here; the count of guards equals the count of their catch (0 = 0)', () => {
  const seen: string[] = []
  register(((event: string) => {
    seen.push(event)
  }) as never, undefined as never)
  expect(seen.filter(e => e === 'tool.call')).toHaveLength(0)
  expect(seen).toContain('session.start')
})

test('with no surface no band, pane, toast, timer or spinner starts, and the command is not there', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const seen = world(on, [], {})
  seen.listing.stdout = list([acting('a')])
  await start($)
  await clock.advance(30_000)
  expect(seen.listing.calls).toEqual([])
  expect(seen.toasts).toEqual([])
  expect(seen.opened).toEqual([])
  expect(frames(seen)).toBe(0)
  expect(seen.commands).toEqual([])
})

// gate deny push: PushNotification's result is { message, pushSent?, localSent?, disabledReason? }
const pushWorld = (on: On, files: Files, push: (e: any) => unknown) => {
  const pushes = [] as any[]
  const w = world(on, ['terminal'], files)
  on('tool.call', (_$, e: any) => {
    pushes.push(e)
    return push(e) as never
  })
  return { pushes, toasts: w.toasts, w }
}
const sent = () => ({ result: { message: 'm', pushSent: true, localSent: true }, text: '' })
const LINE = "⛔ goal gate blocked Write: a/x.md — finish the harness run, don't script around it"

test('a deny newer than the session start is pushed once', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const files: Files = { [CONFIG]: cfg }
  const seen = pushWorld(on, files, sent)
  await start($)
  files[DECISION] = deny(NOW + 1000)
  await clock.advance(5000)
  await clock.advance(5000)
  expect(seen.pushes.map(p => [p.tool, p.message, p.status])).toEqual([['PushNotification', LINE, 'proactive']])
  expect(seen.toasts).toEqual([])
})

test('a deny from before the session start is not pushed', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const seen = pushWorld(on, { [CONFIG]: cfg, [DECISION]: deny(NOW - 60_000) }, sent)
  await start($)
  await clock.advance(5000)
  expect(seen.pushes).toEqual([])
  expect(seen.toasts).toEqual([])
})

test('the same path within 10 minutes is not pushed again; after 10 it is', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const files: Files = { [CONFIG]: cfg }
  const seen = pushWorld(on, files, sent)
  await start($)
  files[DECISION] = deny(NOW + 1000)
  await clock.advance(5000)
  files[DECISION] = deny(NOW + 60_000)
  await clock.advance(60_000)
  expect(seen.pushes.length).toBe(1)
  await clock.advance(11 * 60_000)
  files[DECISION] = deny(NOW + 11 * 60_000 + 65_000)
  await clock.advance(5000)
  expect(seen.pushes.length).toBe(2)
})

test('not sent (user at the terminal): the same line is a toast', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const files: Files = { [CONFIG]: cfg }
  const seen = pushWorld(on, files, () => ({ result: { message: 'm', pushSent: false, localSent: false, disabledReason: 'user_present' }, text: '' }))
  await start($)
  files[DECISION] = deny(NOW + 1000)
  await clock.advance(5000)
  expect(seen.toasts).toEqual([LINE])
})

test('push throws: toast, no crash, the tick keeps running', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const files: Files = { [CONFIG]: cfg }
  const seen = pushWorld(on, files, () => {
    throw new Error('no tool')
  })
  await start($)
  files[DECISION] = deny(NOW + 1000)
  await clock.advance(5000)
  expect(seen.toasts).toEqual([LINE])
  await clock.advance(5000)
  expect(seen.w.statuses.length).toBeGreaterThan(1)
})

// Failure events: `fallback-check` gives each open row `failures` ({key, at, what, reason, next_step, severity}) and a
// finished run (not in --list) answers `--show <dir>`. The mod renders them: a toast each, a push for needs you and gave up.
const NEW = NOW + 1000
const fail = (key: string, o: object = {}) => ({ key, at: NEW, what: 'QualityGate s1', reason: 'tests red', next_step: 'retry 1/3', severity: 'info', ...o })
const GAVE_UP = { what: 'subgoal s1', reason: 'tests red', next_step: 'gave up', severity: 'gave up' }
const NEEDS_YOU = { what: 'setgoal', reason: 'approve the goal spec', next_step: 'needs you', severity: 'needs you' }
const runWorld = (on: On, push: (e: any) => unknown = sent, dirs: Dirs = {}) => {
  const pushes = [] as any[]
  const w = world(on, ['terminal'], {}, dirs)
  on('tool.call', (_$, e: any) => {
    pushes.push(e)
    return push(e) as never
  })
  return { pushes, toasts: w.toasts, toastMs: w.toastMs, statuses: w.statuses, outcomes: w.outcomes, w }
}
// the open run `r` as --list prints it, with these failures
const listFailures = (seen: { w: { listing: { stdout: string } } }, ...fs: object[]) => {
  seen.w.listing.stdout = list([rowJson('r', { failures: fs })])
}
const msgs = (s: { pushes: any[] }) => s.pushes.map(p => p.message)
const labels = (s: { outcomes: any[] }) => s.outcomes.map(o => o.outcome)

test('info failure: a ↻ toast with the default timeout, no push, no outcome', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = runWorld(on)
  listFailures(seen, fail('r|gate|s1|1'))
  await start($)
  expect(seen.toasts).toEqual(['↻ r QualityGate s1 failed: tests red → retry 1/3'])
  expect(seen.toastMs).toEqual([undefined])
  expect(seen.pushes).toEqual([])
  expect(seen.outcomes).toEqual([])
})

test('critique failure: the toast names the node\'s retry, retry 1/3 at cap 3 and retry 1/2 without a cap', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = runWorld(on)
  seen.w.listing.stdout = list([
    rowJson('r3', { failures: [fail('r3|critique|1', { what: 'Critique', reason: 'spec rejected', next_step: 'retry 1/3' })] }),
    rowJson('r2', { max_critique_rounds: 2, failures: [fail('r2|critique|1', { what: 'Critique', reason: 'spec rejected', next_step: 'retry 1/2' })] }),
  ])
  await start($)
  expect(seen.toasts).toEqual(['↻ r3 Critique failed: spec rejected → retry 1/3', '↻ r2 Critique failed: spec rejected → retry 1/2'])
})

test('needs you: a ⚠ toast for 10 s and the same line pushed', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = runWorld(on)
  listFailures(seen, fail('r|needs-you|setgoal|t', NEEDS_YOU))
  await start($)
  const line = '⚠ r setgoal failed: approve the goal spec → needs you'
  expect(seen.toasts).toEqual([line])
  expect(seen.toastMs).toEqual([10_000])
  expect(msgs(seen)).toEqual([line])
  expect(seen.outcomes).toEqual([])
})

test('gave up: a ✗ toast for 10 s, a push, and the run outcome fail', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = runWorld(on)
  listFailures(seen, fail('r|result|s1', GAVE_UP))
  await start($)
  const line = '✗ r subgoal s1 failed: tests red → gave up'
  expect(seen.toasts).toEqual([line])
  expect(seen.toastMs).toEqual([10_000])
  expect(msgs(seen)).toEqual([line])
  expect(labels(seen)).toEqual(['fail'])
  expect(Object.keys(seen.outcomes[0]).sort()).toEqual(['at', 'outcome', 'system'])
  expect(seen.outcomes[0].system).toBe('harness')
})

test('no next step: the toast leaves the arrow out', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = runWorld(on)
  listFailures(seen, fail('r|result|s1', { ...GAVE_UP, next_step: null }))
  await start($)
  expect(seen.toasts).toEqual(['✗ r subgoal s1 failed: tests red'])
})

test('the push text is cut at 200 characters', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = runWorld(on)
  listFailures(seen, fail('r|result|s1', { ...GAVE_UP, what: `subgoal ${'s'.repeat(250)}` }))
  await start($)
  expect(msgs(seen)[0]).toHaveLength(200)
  expect(seen.toasts[0]!.length).toBeGreaterThan(200)
})

test('a failure from before the session started is not shown', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = runWorld(on)
  listFailures(seen, fail('r|result|s1', { ...GAVE_UP, at: NOW }), fail('r|gate|s1|1', { at: NOW - 60_000 }))
  await start($)
  expect(seen.toasts).toEqual([])
  expect(seen.pushes).toEqual([])
  expect(seen.outcomes).toEqual([])
})

test('a failure is shown once by its key; a new key is shown next tick', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const seen = runWorld(on)
  listFailures(seen, fail('r|gate|s1|1'))
  await start($)
  await clock.advance(5000)
  listFailures(seen, fail('r|gate|s1|1'), fail('r|gate|s1|2', { next_step: 'retry 2/3' }))
  await clock.advance(5000)
  expect(seen.toasts).toEqual(['↻ r QualityGate s1 failed: tests red → retry 1/3', '↻ r QualityGate s1 failed: tests red → retry 2/3'])
})

test('a goal gate that was a retry and then gave up (same key) is shown again as gave up', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const seen = runWorld(on)
  listFailures(seen, fail('r|goal|1', { what: 'goal gate', next_step: 'retry 1/3' }))
  await start($)
  listFailures(seen, fail('r|goal|1', { what: 'goal gate', next_step: 'gave up', severity: 'gave up' }))
  await clock.advance(5000)
  expect(seen.toasts).toEqual(['↻ r goal gate failed: tests red → retry 1/3', '✗ r goal gate failed: tests red → gave up'])
  expect(msgs(seen)).toEqual(['✗ r goal gate failed: tests red → gave up'])
  expect(labels(seen)).toEqual(['reject'])
})

test('a push not sent still leaves one toast; a push that throws leaves one toast and the tick keeps running', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  let n = 0
  const seen = runWorld(on, () => {
    if (n++ === 0) return { result: { message: 'm', pushSent: false, localSent: false, disabledReason: 'user_present' }, text: '' }
    throw new Error('no tool')
  })
  listFailures(seen, fail('r|result|s1', GAVE_UP))
  await start($)
  expect(seen.toasts).toHaveLength(1)
  listFailures(seen, fail('r|result|s1', GAVE_UP), fail('r|result|s2', { ...GAVE_UP, what: 'subgoal s2' }))
  await clock.advance(5000)
  expect(seen.toasts.slice(1)).toEqual(['✗ r subgoal s2 failed: tests red → gave up'])
  await clock.advance(5000)
  expect(seen.statuses.length).toBeGreaterThan(2)
})

test('two failed subgoals publish the fail outcome once', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = runWorld(on)
  listFailures(seen, fail('r|result|s1', GAVE_UP), fail('r|result|s2', { ...GAVE_UP, what: 'subgoal s2' }))
  await start($)
  expect(msgs(seen)).toHaveLength(2)
  expect(labels(seen)).toEqual(['fail'])
})

test('a failing state write never breaks the push', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = runWorld(on)
  seen.w.failSet = true
  listFailures(seen, fail('r|result|s1', GAVE_UP))
  await start($)
  expect(msgs(seen)).toEqual(['✗ r subgoal s1 failed: tests red → gave up'])
  expect(seen.outcomes).toEqual([])
})

// a finished run is not in --list; its report is newer than the session, and --show says whether it failed
const finishedDirs = (at = NEW): Dirs => ({ '.harness-run': [['r', 'dir']], '.harness-run/r': [['manifest.json', 'file', NOW - 5000], ['05-report.md', 'file', at]] })
const showFailures = (seen: { w: { shows: Map<string, { stdout: string; exitCode: number }> } }, ...fs: object[]) =>
  seen.w.shows.set('r', { stdout: JSON.stringify(rowJson('r', { failures: fs })), exitCode: 0 })

test('a report with no gave-up failure is complete: one toast, no push, outcome pass', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const seen = runWorld(on, sent, finishedDirs())
  showFailures(seen, fail('r|gate|s1|1'))
  await start($)
  await clock.advance(5000)
  expect(seen.toasts).toEqual(['↻ r QualityGate s1 failed: tests red → retry 1/3', 'harness r: complete — Report (1/1)'])
  expect(seen.pushes).toEqual([])
  expect(labels(seen)).toEqual(['pass'])
  expect(seen.w.showCalls).toHaveLength(1)
  expect(seen.w.showCalls[0]).toContain('/proj/.harness-run/r')
})

test('a goal gate that failed after the report gave up: push, outcome reject, never complete', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = runWorld(on, sent, finishedDirs())
  showFailures(seen, fail('r|goal|1', { what: 'goal gate', reason: 'AC-2 not met', next_step: 'gave up', severity: 'gave up' }))
  await start($)
  expect(seen.toasts).toEqual(['✗ r goal gate failed: AC-2 not met → gave up'])
  expect(msgs(seen)).toEqual(['✗ r goal gate failed: AC-2 not met → gave up'])
  expect(labels(seen)).toEqual(['reject'])
})

test('--show is asked once per finished run; a failed --show is asked again next tick', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const seen = runWorld(on, sent, finishedDirs())
  await start($)
  expect(seen.toasts).toEqual([])
  showFailures(seen)
  await clock.advance(5000)
  await clock.advance(5000)
  expect(seen.toasts).toEqual(['harness r: complete — Report (1/1)'])
  expect(seen.w.showCalls).toHaveLength(2)
})

test('a run finished before the session started is not asked about; neither is a graph run', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const dirs = finishedDirs(NOW - 60_000)
  dirs['.harness-run'] = [['r', 'dir'], ['broker', 'dir']]
  dirs['.harness-run/broker/runs'] = [['g2.json', 'file', NEW]]
  const seen = runWorld(on, sent, dirs)
  showFailures(seen)
  await start($)
  await clock.advance(5000)
  expect(seen.w.showCalls).toEqual([])
  expect(seen.toasts).toEqual([])
  expect(seen.outcomes).toEqual([])
})

test('a critique at its cap is an info toast as the node words it: continuing', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = runWorld(on)
  listFailures(seen, fail('r|critique|3', { what: 'Critique', reason: 'the node said so', next_step: 'continuing' }))
  await start($)
  expect(seen.toasts).toEqual(['↻ r Critique failed: the node said so → continuing'])
  expect(seen.pushes).toEqual([])
})

// ---- harness mod UI (s3): round card, probed chart, boxed sections ----
{
  type N = { type: string; props: Record<string, any>; children: any[] }
  const all = (tree: any, pick: (n: N) => boolean): N[] => {
    const out: N[] = []
    const walk = (n: any) => {
      if (n === null || typeof n !== 'object') return
      if (pick(n)) out.push(n)
      for (const c of n.children ?? []) walk(c)
    }
    walk(tree)
    return out
  }
  const richOf = (tree: any, type: 'Svg' | 'Raster') => all(tree, n => n.type === type)
  const BANNED = ['Image', 'Client', 'Select']
  const cardsOf = (tree: any) => all(tree, n => n !== tree && n.type === 'Box' && n.props?.borderStyle === 'round')
  const boxesOf = (tree: any) => all(tree, n => n.type === 'Box' && n.props?.borderStyle === 'single' && n.props?.borderDimColor === true)
  const sized = ($: Engine, surface: Surface, bodyColumns: number, bodyRows?: number) =>
    $.ui.mount({ plugin: 'harness', surface, component: 'Pane', requestId: 'harness-status', props: { title: 'Harness', isFocused: false, bodyColumns, placement: 'dock', ...(bodyRows === undefined ? {} : { scroll: { offset: 0, bodyRows } }) } } as never)
  const ruleFiles = () => demoRun({ [CONFIG]: cfg })
  const raster = async ($: Engine, on: On, cols: number, rows?: number) => {
    await seeded($, on, demoRun(), { rows: [csv()] })
    return richOf((await (await sized($, 'terminal', cols, rows)).drawn()) as any, 'Raster')
  }
  // the threshold of the pane's rule: the head and the card of this run, plus 15 rows
  const threshold = () => {
    const row = parseRow(JSON.stringify(csv())) as never
    const ctx = { width: innerWidth(110), nowMs: NOW, tick: 0, pos: { k: 1, n: 1 }, other: null, tab: 'now' as const }
    return paneHead(row, ctx).length + summaryLines(row, { width: innerWidth(110) - 4, nowMs: NOW }).length + 15
  }

  for (const surface of SURFACES) {
    test(`${surface}: UI: every tab mounts with no Select, Client or Image`, async ($, on) => {
      await seeded($, on, ruleFiles(), { surfaces: [surface], rows: [csv()] })
      const ui = await sized($, surface, 110, 40)
      for (const tab of [undefined, 'findings', 'flow', 'rules'] as const) {
        if (tab !== undefined) {
          await ui.press({ key: tab })
          await ui.redraw()
        }
        expect(all(await ui.drawn(), n => BANNED.includes(n.type))).toEqual([])
      }
    })

    test(`${surface}: UI: Now draws one round card tinted by the run tone and the chart the surface carries`, async ($, on) => {
      await seeded($, on, demoRun(), { surfaces: [surface], rows: [csv()] })
      const tree = (await (await sized($, surface, 110, 40)).drawn()) as any
      const cards = cardsOf(tree)
      expect(cards.length).toBe(1)
      expect(cards[0]!.props.borderColor).toBe('error') // a rejected latest round
      if (surface === 'terminal') {
        expect(richOf(tree, 'Raster').length).toBe(1)
        expect(richOf(tree, 'Svg')).toEqual([])
      } else {
        const svgs = richOf(tree, 'Svg')
        expect(svgs.length).toBe(1)
        expect(String(svgs[0]!.props.source).startsWith('<svg')).toBe(true)
        const alt = String(svgs[0]!.props.alt)
        expect(alt.length).toBeGreaterThan(0)
        expect(alt).not.toContain('\n')
        expect(richOf(tree, 'Raster')).toEqual([])
      }
    })

    test(`${surface}: UI: a run that waits on you tints the card and the band warning, and both draw`, async ($, on) => {
      await seeded($, on, demoRun(), { surfaces: [surface], rows: [{ ...waiting('demo'), total: 3, passed: 1 }] })
      const tree = (await (await sized($, surface, 110, 40)).drawn()) as any
      expect(cardsOf(tree).length).toBe(1)
      expect(cardsOf(tree)[0]!.props.borderColor).toBe('warning')
      const bandUi = await band($, on, false, 110, surface)
      const rows = linesOf(await bandUi.drawn()).slice(0, 3)
      expect(rows).toHaveLength(3)
      expect(rows[1]).toMatch(/▰▱▱ 1\/3/)
      const tinted = all(await bandUi.drawn(), n => n.type === 'Text' && n.props?.color === 'warning' && flat(n) === '▰')
      expect(tinted.length).toBeGreaterThan(0)
    })

    test(`${surface}: UI: Findings, Flow and Gate rules sit in one dim single box and draw no Svg or Raster`, async ($, on) => {
      await seeded($, on, ruleFiles(), { surfaces: [surface], rows: [csv()] })
      const ui = await sized($, surface, 110, 40)
      for (const tab of ['findings', 'flow', 'rules'] as const) {
        await ui.press({ key: tab })
        await ui.redraw()
        const tree = (await ui.drawn()) as any
        expect([tab, boxesOf(tree).length]).toEqual([tab, 1])
        expect(richOf(tree, 'Svg')).toEqual([])
        expect(richOf(tree, 'Raster')).toEqual([])
        expect(cardsOf(tree)).toEqual([])
      }
    })

    test(`${surface}: UI: a host whose Svg and Raster are plain Boxes still draws the card, never calling them but to probe`, async ($, on) => {
      let hits = 0
      let drawnStand = 0
      on('ui.resolve', { component: 'Pane' }, async (_$$, e, next) => {
        hits++
        const t: any = await next(e)
        const stand = (p: any) => {
          if (p?.key !== 'probe') drawnStand++
          return t.Box({ key: p?.key })
        }
        return { ...t, Svg: stand, Raster: stand } as never
      })
      await seeded($, on, demoRun(), { surfaces: [surface], rows: [csv()] })
      const tree = (await (await sized($, surface, 110, 40)).drawn()) as any
      expect(hits).toBeGreaterThan(0)
      expect(drawnStand).toBe(0)
      expect(richOf(tree, 'Svg')).toEqual([])
      expect(richOf(tree, 'Raster')).toEqual([])
      expect(cardsOf(tree).length).toBe(1)
    })

    test(`${surface}: UI: the band stays three rows with its one open button at 190 and 110`, async ($, on) => {
      await seeded($, on, {}, { surfaces: [surface], rows: [csv()] })
      for (const cols of [190, 110]) {
        const ui = await band($, on, false, cols, surface)
        expect(linesOf(await ui.drawn()).slice(0, 3)).toHaveLength(3)
        expect(await ui.findAll({ type: 'Button' })).toHaveLength(1)
        expect((await ui.find({ key: 'open' }))?.props.label).toBe('open')
      }
    })
  }

  test('UI: raster at threshold (bodyRows = T) is drawn', async ($, on) => {
    expect((await raster($, on, 110, threshold())).length).toBe(1)
  })

  test('UI: no raster one row under threshold (bodyRows = T - 1), the card stays', async ($, on) => {
    await seeded($, on, demoRun(), { rows: [csv()] })
    const tree = (await (await sized($, 'terminal', 110, threshold() - 1)).drawn()) as any
    expect(richOf(tree, 'Raster')).toEqual([])
    expect(cardsOf(tree).length).toBe(1)
  })

  test('UI: a short terminal pane (12 rows) draws no Raster and keeps the card', async ($, on) => {
    await seeded($, on, demoRun(), { rows: [csv()] })
    const tree = (await (await sized($, 'terminal', 110, 12)).drawn()) as any
    expect(richOf(tree, 'Raster')).toEqual([])
    expect(cardsOf(tree).length).toBe(1)
  })

  test('UI: a 44-column terminal pane (40 rows) draws no Raster and keeps the card', async ($, on) => {
    await seeded($, on, demoRun(), { rows: [csv()] })
    const tree = (await (await sized($, 'terminal', 44, 40)).drawn()) as any
    expect(richOf(tree, 'Raster')).toEqual([])
    expect(cardsOf(tree).length).toBe(1)
  })

  test('UI: no bodyRows given draws the Raster', async ($, on) => {
    expect((await raster($, on, 110)).length).toBe(1)
  })

  for (const cols of [110, 190]) {
    test(`UI: the Raster is as wide as the card content at ${cols}`, async ($, on) => {
      expect(Number((await raster($, on, cols, 40))[0]!.props.columns)).toBe(cols - 4 - 4)
    })
  }

  test('UI: demo full draws the card and the chart with no run files', async ($, on) => {
    await seeded($, on, {}, { rows: [] })
    await demoCmd($, 'demo full')
    const tree = (await (await sized($, 'terminal', 110, 40)).drawn()) as any
    expect(cardsOf(tree).length).toBe(1)
    expect(richOf(tree, 'Raster').length).toBe(1)
  })
}

