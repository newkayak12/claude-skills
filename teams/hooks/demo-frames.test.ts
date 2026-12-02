import { expect, test } from 'claude-code/testing'

import { cells, frame } from './demo-frames.ts'
import { DEFAULT_COLOR, rasterCells } from './teams-chart'

const cell = (ch: string, fg = DEFAULT_COLOR, bg = DEFAULT_COLOR) => ({ ch, fg, bg })
const strip = (l: string) => l.replace(/\x1b\[[0-9;]*m/g, '')
const body = (lines: string[]) => lines.slice(1, -1).map(l => strip(l).slice(2, -2))

test('demo-frames: a Raster renders exactly `columns` cells per row for `rows` rows', () => {
  const r = rasterCells([[cell('a'), cell('b'), cell('c')], [cell('x'), cell('y'), cell('z')]])
  const out = body(frame({ type: 'Raster', props: { key: 'k', ...r } }, 't', 30))
  expect(out.map(l => l.trimEnd())).toEqual(['abc', 'xyz'])
  const one = body(frame({ type: 'Raster', props: { key: 'k', columns: 3, rows: 1, cells: rasterCells([[cell('▁'), cell('▂'), cell('▃')]]).cells } }, 't', 30))
  expect(one[0]!.trimEnd()).toBe('▁▂▃')
  expect(cells(one[0]!.trimEnd())).toBe(3)
})

test('demo-frames: ANSI mode of a coloured cell emits truecolor, a default cell the default', () => {
  const r = rasterCells([[cell('a', 0xff8800, 0x102030), cell('b')]])
  const [, line] = frame({ type: 'Raster', props: { key: 'k', ...r } }, 't', 30, { ansi: true })
  expect(line).toContain('38;2;255;136;0')
  expect(line).toContain('48;2;16;32;48')
  expect(line).toContain('39;49')
  const plain = frame({ type: 'Raster', props: { key: 'k', ...r } }, 't', 30)
  expect(plain[1]).not.toContain('\x1b')
})

test('demo-frames: a Raster wider than the box is clipped without an ellipsis', () => {
  const r = rasterCells([[cell('a'), cell('b'), cell('c'), cell('d'), cell('e'), cell('f')]])
  const out = frame({ type: 'Raster', props: { key: 'k', ...r } }, 't', 8)
  expect(body(out)[0]).toBe('abcd')
  expect(out.join('')).not.toContain('…')
})

test('demo-frames: an Svg is one dim line `[svg] alt`, cut with an ellipsis at the width', () => {
  const alt = 'Cost by Phase across the whole run, with a very long description that cannot fit'
  const out = frame({ type: 'Svg', props: { source: '<svg/>', alt } }, 't', 40)
  expect(out).toHaveLength(3)
  const line = body(out)[0]!.trimEnd()
  expect(line.startsWith('[svg] Cost')).toBe(true)
  expect(line.endsWith('…')).toBe(true)
  expect(cells(line)).toBeLessThanOrEqual(36)
  expect(frame({ type: 'Svg', props: { alt: 'x' } }, 't', 40, { ansi: true })[1]).toContain('\x1b[2m')
})

test('demo-frames: an Image prints its alt', () => {
  expect(body(frame({ type: 'Image', props: { alt: 'a chart' } }, 't', 30))[0]!.trimEnd()).toBe('a chart')
})
