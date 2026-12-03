import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

const NOW = 10 * 3_600_000
const PANE = 'brainstorming-status'

const L = (persona: string, kind: string, to = '', text = '', round = 1) => JSON.stringify({ ts: 't', round, persona, to, kind, text })
const LIVE = [
  L('SRE', 'persona', 'sonnet', 'on-call', 0),
  L('PO', 'persona', 'sonnet', 'ship', 0),
  L('Claude', 'merge', 'O1', 'Single queue'),
  L('Claude', 'merge', 'O2', 'Split queues'),
  L('SRE', 'attack', 'O2', 'doubles on-call', 2),
  L('PO', 'rebut', 'O2', 'shared runbook', 2),
]
const ENDED = [...LIVE, L('Claude', 'cut', 'O1', 'over budget', 4), L('Claude', 'result', '', 'O2 wins, SRE vs PO on on-call', 4)]

type File = { name: string; mtimeMs: number; body: string }
type Surface = 'terminal' | 'desktop' | 'mobile' | 'vscode'
// Every surface a pane, band or toast draws on (mod.md rule 8).
const SURFACES = ['terminal', 'desktop', 'mobile', 'vscode'] as const satisfies readonly Surface[]

const SHARED = new Set(['Box', 'Text', 'Button', 'Link', 'Code', 'Markdown'])
// Fails if a drawn tree holds a node type the four surfaces do not all carry.
const onlyShared = (tree: any) => {
  const types = new Set<string>()
  const walk = (n: any): void => {
    if (Array.isArray(n)) return n.forEach(walk)
    if (n === null || typeof n !== 'object') return
    if (n.type === 'engine') return
    if (typeof n.type === 'string') types.add(n.type)
    walk(n.children)
  }
  walk(tree)
  expect([...types].filter(t => !SHARED.has(t))).toEqual([])
}

function world(on: On, files: File[], opts: { surfaces?: readonly Surface[]; language?: string } = {}) {
  const store = new Map<string, unknown>()
  const seen = { opened: [] as any[], closed: [] as string[], commands: [] as string[], toasts: [] as string[], lists: 0, files, panes: new Set<string>() }
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('ui.toast', (_$, e) => {
    seen.toasts.push(e.text)
    return { value: undefined } as never
  })
  on('session.surfaces', () => ({ value: opts.surfaces ?? ['terminal'] }))
  on('command.register', (_$, e) => {
    seen.commands.push(e.name)
    return { value: { command: e.name } }
  })
  on('settings.read', () => ({ value: opts.language === undefined ? {} : { language: opts.language } }) as never)
  on('fs.list', () => {
    seen.lists += 1
    return { value: seen.files.map(f => ({ name: f.name, kind: 'file', size: f.body.length, mtimeMs: f.mtimeMs, isLink: false })) } as never
  })
  on('fs.read', (_$, e) => {
    const f = seen.files.find(one => String(e.path).endsWith(`/${one.name}`))
    if (f === undefined) throw new Error('ENOENT')
    return { value: f.body } as never
  })
  on('state.get', (_$, e) => ({ value: { value: store.get(e.key), version: 0 } }) as never)
  on('state.set', (_$, e) => {
    store.set(e.key, e.value)
    return { value: { isSet: true, version: 1 } } as never
  })
  on('ui.open', (_$, e) => {
    seen.opened.push(e)
    seen.panes.add(e.id)
    return { value: { isPlaced: true } } as never
  })
  on('ui.close', (_$, e) => {
    seen.closed.push(e.id)
    seen.panes.delete(e.id)
    return { value: undefined } as never
  })
  on('ui.focus', { plugin: '*' } as never, () => ({ value: {} }) as never)
  on('ui.render', (_$, e) => (e.component === 'AbovePrompt' ? { type: 'Text', children: ['engine band'] } : undefined) as never)
  on('ui.panes', () =>({ value: [...seen.panes].map(id => ({ id, title: 'Brainstorming', isPlaced: true })) }) as never)
  return seen
}

const start = ($: Engine, surface: Surface = 'terminal') => $.session.start({ cwd: '/proj', surface, isInteractive: true })
const run = ($: Engine) => $.command.run({ command: PANE, args: '', origin: { kind: 'user' }, presentation: { isFullscreen: false, columns: 80 } } as never)
const pane = ($: Engine, surface: Surface = 'terminal') =>
  $.ui.mount({ plugin: 'think', surface, component: 'Pane', requestId: PANE, props: { title: 'Brainstorming', isFocused: true, bodyColumns: 80, placement: 'dock' } } as never)
const band = ($: Engine, surface: Surface = 'terminal') =>
  $.ui.mount({ plugin: 'think', surface, component: 'AbovePrompt', props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 80, scroll: { offset: 0, bodyRows: 10, contentRows: 0 }, view: {} } } as never)
const sized = ($: Engine, surface: Surface, bodyColumns: number, bodyRows?: number) =>
  $.ui.mount({ plugin: 'think', surface, component: 'Pane', requestId: PANE, props: { title: 'Brainstorming', isFocused: true, bodyColumns, placement: 'dock', ...(bodyRows === undefined ? {} : { scroll: { offset: 0, bodyRows } }) } } as never)
const bandAt = ($: Engine, surface: Surface, bodyColumns: number) =>
  $.ui.mount({ plugin: 'think', surface, component: 'AbovePrompt', props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns, scroll: { offset: 0, bodyRows: 10, contentRows: 0 }, view: {} } } as never)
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
const bannedOf = (tree: any) => all(tree, n => ['Image', 'Client', 'Select'].includes(n.type))
const cardsOf = (tree: any) => all(tree, n => n !== tree && n.type === 'Box' && n.props?.borderStyle === 'round')
const shown = async (ui: { drawn: () => Promise<unknown> }) => JSON.stringify(await ui.drawn())

async function seeded($: Engine, on: On, lines: string[], mtimeMs = NOW + 1000, opts: { language?: string; surface?: Surface } = {}) {
  const clock = mock.clock(on, { now: NOW })
  const surface = opts.surface ?? 'terminal'
  const seen = world(on, [{ name: 'queue-design.jsonl', mtimeMs, body: lines.join('\n') }], { language: opts.language, surfaces: [surface] })
  await start($, surface)
  return { seen, clock }
}

test('headless (no surface): no command, no folder read, nothing opens, nothing toasts', async ($, on) => {
  mock.clock(on, { now: NOW })
  const seen = world(on, [{ name: 'queue-design.jsonl', mtimeMs: NOW + 1000, body: ENDED.join('\n') }], { surfaces: [] })
  await start($)
  expect(seen.commands).toEqual([])
  expect(seen.lists).toBe(0)
  expect(seen.opened).toEqual([])
  expect(seen.toasts).toEqual([])
})

// mod.md rule 8: every pane and band draws on terminal, desktop, mobile and vscode, with only the shared elements.
for (const surface of SURFACES) {
  const at = { surface }

  test(`${surface}: the command opens the pane with focus and Esc-to-close`, async ($, on) => {
    const { seen } = await seeded($, on, LIVE, NOW + 1000, at)
    expect(seen.commands).toEqual([PANE])
    expect(JSON.stringify(await run($))).toContain('pane opened')
    expect(seen.opened[0]).toMatchObject({ id: PANE, focus: true, closeOnEscape: true })
  })

  test(`${surface}: the command again closes it`, async ($, on) => {
    const { seen } = await seeded($, on, LIVE, NOW + 1000, at)
    await run($)
    expect(JSON.stringify(await run($))).toContain('pane closed')
    expect(seen.closed).toEqual([PANE])
  })

  test(`${surface}: q closes it`, async ($, on) => {
    const { seen } = await seeded($, on, LIVE, NOW + 1000, at)
    await run($)
    const ui = await pane($, surface)
    // the dismiss Button now sits in the one dim footer row (as graph does), not the title row; key, hotkey and press are unchanged
    expect((await ui.find({ key: 'close' }))?.props).toMatchObject({ hotkey: 'q' })
    await ui.press({ key: 'close' })
    expect(seen.closed).toEqual([PANE])
  })

  test(`${surface}: Options draws the chart this surface carries, Timeline and Result draw none`, async ($, on) => {
    await seeded($, on, ENDED, NOW + 1000, at)
    const ui = await sized($, surface, 110, 40)
    let tree = await ui.drawn()
    expect(richOf(tree, 'Svg')).toEqual([])
    expect(richOf(tree, 'Raster')).toEqual([])
    expect(cardsOf(tree).length).toBe(1)
    expect(bannedOf(tree)).toEqual([])
    await ui.press({ key: 'options' })
    await ui.redraw()
    tree = await ui.drawn()
    expect(bannedOf(tree)).toEqual([])
    expect(cardsOf(tree)).toEqual([])
    if (surface === 'terminal') {
      expect(richOf(tree, 'Raster').length).toBe(1)
      expect(richOf(tree, 'Svg')).toEqual([])
    } else {
      const svgs = richOf(tree, 'Svg')
      expect(svgs.length).toBe(1)
      expect(String(svgs[0]!.props.source).startsWith('<svg')).toBe(true)
      expect(String(svgs[0]!.props.alt).length).toBeGreaterThan(0)
      expect(String(svgs[0]!.props.alt)).not.toContain('\n')
      expect(richOf(tree, 'Raster')).toEqual([])
    }
    await ui.press({ key: 'result' })
    await ui.redraw()
    tree = await ui.drawn()
    expect(richOf(tree, 'Svg')).toEqual([])
    expect(richOf(tree, 'Raster')).toEqual([])
  })

  test(`${surface}: a host whose Svg and Raster are plain Boxes draws neither and still draws the option lines`, async ($, on) => {
    let drawnStand = 0
    on('ui.resolve', { component: 'Pane' }, async (_$$, e, next) => {
      const t: any = await next(e)
      const stand = (p: any) => {
        if (p?.key !== 'probe') drawnStand++
        return t.Box({ key: p?.key })
      }
      return { ...t, Svg: stand, Raster: stand } as never
    })
    await seeded($, on, ENDED, NOW + 1000, at)
    const ui = await sized($, surface, 110, 40)
    await ui.press({ key: 'options' })
    await ui.redraw()
    const tree = await ui.drawn()
    expect(drawnStand).toBe(0)
    expect(richOf(tree, 'Svg')).toEqual([])
    expect(richOf(tree, 'Raster')).toEqual([])
    const text = JSON.stringify(tree)
    expect(text).toContain('Split queues')
    expect(text).toContain('Single queue')
  })

  test(`${surface}: band and card are one truncate-end row at 190 and 110 columns, from shared elements`, async ($, on) => {
    await seeded($, on, LIVE, NOW + 1000, at)
    for (const cols of [190, 110]) {
      const tree = await (await bandAt($, surface, cols)).drawn()
      expect(all(tree, n => n.type === 'Text' && n.props?.wrap === 'truncate-end').length).toBe(1)
      onlyShared(tree)
    }
  })

  test(`${surface}: the end card is one truncate-end row at 190 and 110 columns, from shared elements`, async ($, on) => {
    await seeded($, on, ENDED, NOW + 1000, at)
    for (const cols of [190, 110]) {
      const ui = await bandAt($, surface, cols)
      const tree = await ui.drawn()
      expect(all(tree, n => n.type === 'Text' && n.props?.wrap === 'truncate-end').length).toBe(1)
      onlyShared(tree)
      expect((await ui.find({ key: 'result' }))?.props.label).toBe('Open')
      expect((await ui.find({ key: 'dismiss' }))?.props.label).toBe('Dismiss')
    }
  })

  test(`${surface}: Timeline shows lines and who is speaking; a persona chip filters`, async ($, on) => {
    await seeded($, on, LIVE, NOW + 1000, at)
    const ui = await pane($, surface)
    let text = await shown(ui)
    expect(text).toContain('speaking: PO') // the header names who speaks (was 'Speaking now: PO')
    expect(text).toContain('doubles on-call')
    expect(text).toContain('shared runbook')
    await ui.press({ key: 'who:SRE' })
    await ui.redraw()
    text = await shown(ui)
    expect(text).toContain('doubles on-call')
    expect(text).not.toContain('shared runbook')
  })

  test(`${surface}: Tab onto a persona chip filters by it`, async ($, on) => {
    await seeded($, on, LIVE, NOW + 1000, at)
    const ui = await pane($, surface)
    await $.ui.focus({ component: 'Pane', requestId: PANE, plugin: 'think', element: 'who:PO', origin: { kind: 'person' } } as never)
    await ui.redraw()
    const text = await shown(ui)
    expect(text).toContain('shared runbook')
    expect(text).not.toContain('doubles on-call')
  })

  test(`${surface}: ↓ scrolls the timeline window`, async ($, on) => {
    const many = [...LIVE, ...Array.from({ length: 20 }, (_, i) => L('SRE', 'attack', 'O1', `point ${i}`, 2))]
    await seeded($, on, many, NOW + 1000, at)
    const ui = await pane($, surface)
    let text = await shown(ui)
    expect(text).toContain('Single queue')
    await $.ui.scroll({ component: 'Pane', requestId: PANE, offset: 5, by: 5 } as never)
    await ui.redraw()
    text = await shown(ui)
    expect(text).not.toContain('Single queue')
    expect(text).toContain('6-17/26')
  })

  test(`${surface}: Options shows for/against per option; Result shows the result`, async ($, on) => {
    await seeded($, on, ENDED, NOW + 1000, at)
    const ui = await pane($, surface)
    await ui.press({ key: 'options' })
    await ui.redraw()
    let text = await shown(ui)
    expect(text).toContain('Split queues') // id and title are aligned columns of their own now (was 'O2 Split queues')
    expect(text).toContain('O2')
    expect(text).toContain('+1 / −1')
    expect(text).toContain('cut: over budget')
    await ui.press({ key: 'result' })
    await ui.redraw()
    text = await shown(ui)
    expect(text).toContain('O2 wins, SRE vs PO on on-call')
  })

  test(`${surface}: band while live, in Korean, draws only shared elements`, async ($, on) => {
    await seeded($, on, LIVE, NOW + 1000, { language: 'Korean', surface })
    const ui = await band($, surface)
    const text = await shown(ui)
    // the band is styled segments now: brand, bar and speaker are separate spans (was one string '브레인스토밍 · 2/3 · 발언 중: PO')
    expect(text).toContain('브레인스토밍')
    expect(text).toContain('2/3')
    expect(text).toContain('발언 중: PO')
    onlyShared(await ui.drawn())
  })

  test(`${surface}: end card after a debate finishes; Dismiss hides it`, async ($, on) => {
    await seeded($, on, ENDED, NOW + 1000, at)
    const ui = await band($, surface)
    expect(await shown(ui)).toContain('Brainstorming · debate ended')
    onlyShared(await ui.drawn())
    await ui.press({ key: 'dismiss' })
    await ui.redraw()
    expect(await shown(ui)).not.toContain('debate ended')
  })

  test(`${surface}: no band for a debate that ended before this session`, async ($, on) => {
    await seeded($, on, ENDED, NOW - 1000, at)
    expect(await shown(await band($, surface))).not.toContain('Brainstorming')
  })
}

// the terminal's Raster: two separate conditions, rows and width, each at its edge
const rasterAt = async ($: Engine, on: On, cols: number, rows?: number) => {
  await seeded($, on, ENDED, NOW + 1000, { surface: 'terminal' })
  const ui = await sized($, 'terminal', cols, rows)
  await ui.press({ key: 'options' })
  await ui.redraw()
  return richOf(await ui.drawn(), 'Raster')
}
test('Raster rows: a 40-row terminal pane draws a Raster', async ($, on) => {
  expect((await rasterAt($, on, 110, 40)).length).toBe(1)
})
test('Raster rows: 12 body rows draw no Raster and keep the option lines', async ($, on) => {
  await seeded($, on, ENDED, NOW + 1000, { surface: 'terminal' })
  const ui = await sized($, 'terminal', 110, 12)
  await ui.press({ key: 'options' })
  await ui.redraw()
  const tree = await ui.drawn()
  expect(richOf(tree, 'Raster')).toEqual([])
  expect(JSON.stringify(tree)).toContain('Split queues')
})
test('Raster width: 40 cells inside the box draws a Raster', async ($, on) => {
  const r = await rasterAt($, on, 48, 40)
  expect(r.length).toBe(1)
  expect(Number(r[0]!.props.columns)).toBe(40)
})
test('Raster width: 39 cells inside the box draws none', async ($, on) => {
  expect(await rasterAt($, on, 47, 40)).toEqual([])
})
test('Timeline draws exactly one round card', async ($, on) => {
  await seeded($, on, LIVE, NOW + 1000)
  expect(cardsOf(await (await sized($, 'terminal', 110, 40)).drawn()).length).toBe(1)
})
