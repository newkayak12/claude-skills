import { test, expect } from 'claude-code/testing'
import { handoffJournal } from './recap.ts'

const FULL = `1. Goal: ship the band
2. Direction:
1. run tests
2. push
3. In progress: editing recap.ts:40
4. Decisions:
- shipped parser in 4608837a
- use atoms, not module vars
- year 2026 settled
5. Open:
- flaky test
6. Corrections:
- never use sed
7. Facts:
- 1012 tests pass`

test('full recap: marks, order, goal', () => {
  const j = handoffJournal(FULL)
  expect(j.goal).toBe('ship the band')
  expect(j.more).toBe(0)
  expect(j.lines).toEqual([
    { mark: '!', text: 'never use sed' },
    { mark: '•', text: 'run tests' },
    { mark: '•', text: 'push' },
    { mark: '•', text: 'editing recap.ts:40' },
    { mark: '•', text: 'flaky test' },
    { mark: '×', text: 'shipped parser in 4608837a' },
    { mark: '–', text: 'use atoms, not module vars' },
    { mark: '–', text: 'year 2026 settled' },
    { mark: '–', text: '1012 tests pass' },
  ])
})

test('heading forms parse the same', () => {
  const j = handoffJournal('## Direction\n- a\n**Decisions:**\n- shipped abc1234\n**Open**:\n- b')
  expect(j.lines).toEqual([
    { mark: '•', text: 'a' },
    { mark: '•', text: 'b' },
    { mark: '×', text: 'shipped abc1234' },
  ])
  expect(handoffJournal('Goal: the goal').goal).toBe('the goal')
})

test('commit detection', () => {
  const m = (t: string) => handoffJournal(`Decisions:\n- ${t}`).lines[0]!.mark
  expect(m('done in abc1234')).toBe('×')
  expect(m('committed the parser')).toBe('×')
  expect(m('commit 46088374')).toBe('×')
  expect(m('year 2026')).toBe('–')
  expect(m('do not commit plans')).toBe('–')
  expect(m('1234567 items')).toBe('–')
})

test('numbered steps under Direction are items', () => {
  const j = handoffJournal('2. Direction:\n1. run tests\n2. open the file')
  expect(j.lines.map(l => l.text)).toEqual(['run tests', 'open the file'])
})

test('none is dropped, cut tail ignored, preamble ignored', () => {
  const j = handoffJournal('intro line\nCorrections:\n- none\nOpen:\n- x\n…(cut)')
  expect(j.lines).toEqual([{ mark: '•', text: 'x' }])
})

test('20 items cap to 8 lines + more 12; exactly 9 all shown', () => {
  const many = (n: number) => `Open:\n${Array.from({ length: n }, (_, i) => `- i${i}`).join('\n')}`
  const a = handoffJournal(many(20))
  expect(a.lines.length).toBe(8)
  expect(a.more).toBe(12)
  const b = handoffJournal(many(9))
  expect(b.lines.length).toBe(9)
  expect(b.more).toBe(0)
})

test('300-char item is cut to 100 ending in …', () => {
  const t = handoffJournal(`Open:\n- ${'x'.repeat(300)}`).lines[0]!.text
  expect(t.length).toBe(100)
  expect(t.endsWith('…')).toBe(true)
})

test('Korean headings map to the same sections', () => {
  const j = handoffJournal(
    '1. 목표: 밴드 추가\n2. 다음 단계:\n1. 테스트 실행\n3. 진행 중: recap.ts:40 수정\n4. 결정 사항:\n- 파서 반영 4608837a\n- 원자 사용\n5. 미해결:\n- 불안정 테스트\n6. 교정 사항:\n- sed 금지\n7. 사실:\n- 1012 통과',
  )
  expect(j.goal).toBe('밴드 추가')
  expect(j.lines).toEqual([
    { mark: '!', text: 'sed 금지' },
    { mark: '•', text: '테스트 실행' },
    { mark: '•', text: 'recap.ts:40 수정' },
    { mark: '•', text: '불안정 테스트' },
    { mark: '×', text: '파서 반영 4608837a' },
    { mark: '–', text: '원자 사용' },
    { mark: '–', text: '1012 통과' },
  ])
})

test('no sections', () => {
  expect(handoffJournal('just some prose\nmore')).toEqual({ goal: '', lines: [], more: 0 })
})
