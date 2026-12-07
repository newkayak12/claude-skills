import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, cpSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { chapterReview, wholeReview, reviewFindings, svgLines, bannedFigs, heldFigs, frameSlots, addQuestion, readQuestions, roundCheck, freezeStable, enginePathWarnings, safeArea, bump, claims, compare, confirmedFacts, deckPages, figs, headings, intake, resumePages, keepRender, layout, parseMap, readMaterial, readRounds, renumber, round, nfcNames, scaffold, selection, settle, settled, settledNote, snapshot, step, sync, slotsOf, openUnconfirmed, verify, verifyBuild } from './manage.mjs'
import { deflateRawSync } from 'node:zlib'

const SKEL = `# 가상 포트폴리오
version: v4.0.0

## 1 표지
## 2 핵심 역량
근거: 3쪽, 4·5쪽
## 3 검색 개편 — 왜
3~4쪽에서 이어진다.
## 4 검색 개편 — 결과
## 5 배치 알림

| 번호 | 대상 | 쪽 |
|---|---|---|
| 1 | 결과 표 | 4 |
| 2 | 알림 그림 | 5 |
`

test('bump levels', () => {
  assert.deepEqual(bump([4, 0, 0], 'major'), [5, 0, 0])
  assert.deepEqual(bump([4, 1, 2], 'minor'), [4, 2, 0])
  assert.deepEqual(bump([4, 1, 2], 'patch'), [4, 1, 3])
  assert.throws(() => bump([1, 0, 0], 'huge'))
})

test('parseMap refuses duplicates', () => {
  assert.throws(() => parseMap('3:4,3:5'))
  assert.throws(() => parseMap('3:4,5:4'))
  assert.equal(parseMap('3:4,4:3').get(4), 3)
})

test('swap renumbers headings, refs and the 쪽 column once and moves the pages (double-replace regression)', () => {
  const r = renumber(SKEL, parseMap('3:4,4:3'))
  assert.match(r.text, /## 3 검색 개편 — 결과\n## 4 검색 개편 — 왜\n3~4쪽에서 이어진다\.\n## 5 배치 알림/)
  assert.match(r.text, /근거: 4쪽, 3·5쪽/)
  assert.deepEqual(r.warnings, [])
  assert.match(r.text, /\| 1 \| 결과 표 \| 3 \|/)
  assert.match(r.text, /\| 2 \| 알림 그림 \| 5 \|/)
  assert.deepEqual(verify(r.text).problems, [])
  // the same swap again returns the original: nothing was replaced twice in one pass
  assert.equal(renumber(r.text, parseMap('3:4,4:3')).text, SKEL)
})

test('a range keeps its span when its pages only swap inside it, and warns when it breaks', () => {
  assert.equal(renumber('## 4 a\n## 5 b\n## 6 c\n4~6쪽 요약.', parseMap('4:5,5:4')).text.split('\n').pop(), '4~6쪽 요약.')
  const r = renumber('## 1 a\n1~2쪽\n## 2 b\n## 3 c\n## 4 d', parseMap('2:4,4:2'))
  assert.equal(r.text, '## 1 a\n1~2쪽\n## 2 d\n## 3 c\n## 4 b')
  assert.deepEqual(r.warnings, ['range 1~2쪽 is no longer contiguous: 1·4쪽'])
})

test('version change lines and non-page sections stay where they are', () => {
  const text = 'version: v2.0.0\nv2.0.0 변경(2026-01-02, 본인 결정): 두 장 교환 (4↔5쪽)\n\n## 4 결과\n이유는 5쪽.\n## 5 왜\n\n## 맞춰야 할 것\n| 번호 | 쪽 |\n|---|---|\n| 1 | 4 |\n'
  const r = renumber(text, parseMap('4:5,5:4'))
  assert.equal(r.text, 'version: v2.0.0\nv2.0.0 변경(2026-01-02, 본인 결정): 두 장 교환 (4↔5쪽)\n\n## 4 왜\n## 5 결과\n이유는 4쪽.\n\n## 맞춰야 할 것\n| 번호 | 쪽 |\n|---|---|\n| 1 | 5 |\n')
})

test('verify flags order and dangling references', () => {
  assert.deepEqual(verify(SKEL).problems, [])
  assert.ok(verify('## 2 a\n## 1 b').problems.includes('heading 1 after 2'))
  assert.ok(verify(SKEL.replace('3쪽, ', '9쪽, ')).problems.includes('9쪽 points at no heading'))
})

test('claims on a deck reads its SVG figures: a figure number the cited item lacks is not_in_material', () => {
  const root = claimsWorkspace()
  const deckText = '---\ntemplate: t.pptx\n---\n\n## @s3 1쪽 · 글감: retro--검색-지연\ntext1: 응답 시간 820ms → 210ms\npic1: f.svg | fit\n'
  const svg = '<svg><text x="1">조회 <tspan>820ms</tspan></text><text>재시도 7회</text></svg>'
  assert.deepEqual(svgLines(svg), ['조회 820ms', '재시도 7회'])
  const r = claims(deckPages(deckText, p => (p === 'f.svg' ? svg : null)), readMaterial(root))
  assert.deepEqual(r.problems.map(p => p.kind), ['not_in_material'])
  assert.match(r.problems[0].text, /^7회/)
  assert.deepEqual(claims(deckPages(deckText), readMaterial(root)).problems, [], 'without a reader, figures are skipped as before')
})

test('sync with no deck source: a dry run says so, --write starts it from the catalog and fills it', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-sync-'))
  writeFileSync(join(root, 'portfolio-skeleton.md'), 'version: v1.0.0\n\n## 1쪽 · 표지 @s1\ntext1: 이름\n\n## 2쪽 · 검색 @s3\n글감: retro--검색-지연\ntext2: 820ms → 210ms\n')
  assert.equal(sync(root).deck_missing, true)
  assert.throws(() => sync(root, { write: true }), /deck\.catalog\.md/)
  writeFileSync(join(root, 'deck.catalog.md'), '# Deck catalog\n\n```\n---\ntemplate: template/t.pptx\ntemplate_hash: abc123\n---\n```\n')
  sync(root, { write: true })
  const deck = readFileSync(join(root, 'portfolio-deck.mdx'), 'utf8')
  assert.match(deck, /^---\ntemplate: template\/t\.pptx\ntemplate_hash: abc123\noutput: build\/deck\.pptx\n---/)
  assert.match(deck, /## @s3 2쪽 · 검색 · 글감: retro--검색-지연\ntext2: 820ms → 210ms/)
  const again = sync(root)
  assert.deepEqual([again.missing.length, again.different.length, again.slide_missing.length], [0, 0, 0])
  // the catalog names a bare template.pptx that lives under template/: the deck gets the real path
  unlinkSync(join(root, 'portfolio-deck.mdx'))
  mkdirSync(join(root, 'template'))
  writeFileSync(join(root, 'template', 'template.pptx'), '')
  writeFileSync(join(root, 'deck.catalog.md'), '# Deck catalog\n\n```\n---\ntemplate: template.pptx\n---\n```\n')
  sync(root, { write: true })
  assert.match(readFileSync(join(root, 'portfolio-deck.mdx'), 'utf8'), /^---\ntemplate: template\/template\.pptx\n/)
})

test('snapshot with a bad --level writes nothing, so the corrected call still works', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-'))
  writeFileSync(join(root, 'portfolio-skeleton.md'), SKEL)
  assert.throws(() => snapshot(root, { kind: 'skeleton', note: 'x' }), /level must be/)
  assert.equal(existsSync(join(root, 'snapshot/skeleton/skeleton-v4.0.0')), false)
  assert.equal(snapshot(root, { kind: 'skeleton', level: 'patch', note: 'x' }).to, 'v4.0.1')
})

test('snapshot copies the current skeleton, bumps and logs once', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-'))
  writeFileSync(join(root, 'portfolio-skeleton.md'), SKEL)
  const r = snapshot(root, { kind: 'skeleton', level: 'minor', note: '검색 블록 두 장 순서 교환', date: '2026-01-02' })
  assert.equal(r.from, 'v4.0.0')
  assert.equal(r.to, 'v4.1.0')
  assert.equal(readFileSync(join(root, 'snapshot/skeleton/skeleton-v4.0.0/portfolio-skeleton.md'), 'utf8'), SKEL)
  const now = readFileSync(join(root, 'portfolio-skeleton.md'), 'utf8')
  // no --by: the line names no decider (it never claims the user decided)
  assert.match(now, /version: v4\.1\.0\nv4\.1\.0 변경\(2026-01-02\): 검색 블록 두 장 순서 교환\n\n## 1 표지/)
  assert.match(readFileSync(join(root, 'snapshot/README.md'), 'utf8'), /\| v4\.0\.0 \| 2026-01-02 \| 5 \| → v4\.1\.0: 검색 블록/)
  // the next snapshot is of v4.1.0; the same version cannot be taken twice
  writeFileSync(join(root, 'portfolio-skeleton.md'), SKEL)
  assert.throws(() => snapshot(root, { kind: 'skeleton', level: 'patch', note: 'x' }), /already taken/)
})

test('the first deck snapshot is deck-v1.0.0 and leaves skeleton alone', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-'))
  writeFileSync(join(root, 'portfolio-skeleton.md'), SKEL)
  writeFileSync(join(root, 'portfolio-deck.mdx'), '---\noutput: build/deck.pptx\n---\n')
  const r = snapshot(root, { kind: 'deck', level: 'patch', note: 'x' })
  assert.equal(r.to, 'v1.0.0')
  assert.ok(existsSync(join(root, 'snapshot/deck/deck-v1.0.0/portfolio-deck.mdx')))
  assert.equal(readFileSync(join(root, 'portfolio-skeleton.md'), 'utf8'), SKEL)
})

// The shape of a real workspace (fictional content): `## N쪽 ·` headings, a `## 구성` section before
// the pages, `# 블록 (N~M쪽)` chapters, quoted history lines, a page count in the head.
const REAL = `# 가상 포트폴리오 · 6장
version: v2.0.0
> v1.2.0(2026-01-01, 본인 지시): 3쪽 재작성, 5쪽 추가

## 구성 — 왜 이렇게 바뀌었나
블록 순서: 도입(1쪽) → 검색(2~3쪽) → 알림(4~5쪽).

# 도입 (1쪽)
## 1쪽 · 표지

# 검색 개편 (2~3쪽)
## 2쪽 · \`@s2\` · 문제
## 3쪽 · \`@s3\` · 해결 — 근거 2쪽

# 알림 배치 (4~5쪽)
## 4쪽 · \`@s4\` · 문제
## 5쪽 · \`@s5\` · 결과

# 부록 (6쪽)
## 6쪽 · 첨부

## 맞춰야 할 것
- 3쪽 그림
`

test('a `## N쪽 ·` heading is a page heading', () => {
  const v = verify(REAL)
  assert.deepEqual(v.headings, [1, 2, 3, 4, 5, 6])
  assert.deepEqual(v.problems, [])
})

test('quoted history lines are neither renumbered nor verified', () => {
  const r = renumber(REAL, parseMap('3:2,2:3'))
  assert.match(r.text, /> v1\.2\.0\(2026-01-01, 본인 지시\): 3쪽 재작성, 5쪽 추가/)
  assert.deepEqual(verify('## 1쪽 a\n> v1.0.0(2026-01-01, 본인 지시): 9쪽 삭제').problems, [])
})

test('a section before the pages does not stop the sort: swapping two pages moves them', () => {
  const r = renumber(REAL, parseMap('2:3,3:2'))
  assert.match(r.text, /# 검색 개편 \(2~3쪽\)\n## 2쪽 · `@s3` · 해결 — 근거 3쪽\n## 3쪽 · `@s2` · 문제\n/)
  assert.match(r.text, /^## 구성 — 왜 이렇게 바뀌었나$/m)
  assert.ok(r.text.indexOf('## 구성') < r.text.indexOf('# 도입'))
  assert.deepEqual(verify(r.text).problems, [])
})

test('a block swap moves each `#` block with its pages, its title renumbered (regression: block order swap)', () => {
  const r = renumber(REAL, parseMap('2:4,3:5,4:2,5:3'))
  const order = [...r.text.matchAll(/^# (.+)$/gm)].map(m => m[1])
  assert.deepEqual(order, ['가상 포트폴리오 · 6장', '도입 (1쪽)', '알림 배치 (2~3쪽)', '검색 개편 (4~5쪽)', '부록 (6쪽)'])
  assert.match(r.text, /# 알림 배치 \(2~3쪽\)\n## 2쪽 · `@s4` · 문제\n## 3쪽 · `@s5` · 결과\n\n# 검색 개편/)
  assert.match(r.text, /블록 순서: 도입\(1쪽\) → 검색\(4~5쪽\) → 알림\(2~3쪽\)\./)
  assert.match(r.text, /## 맞춰야 할 것\n- 5쪽 그림\n$/)
  assert.deepEqual(verify(r.text).problems, [])
})

test('layout finds the template where portfolio-deck.mdx says', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-'))
  mkdirSync(join(root, 'template'))
  writeFileSync(join(root, 'template/template.pptx'), '')
  writeFileSync(join(root, 'portfolio-deck.mdx'), '---\ntemplate: template/template.pptx\noutput: build/deck.pptx\n---\n')
  const l = layout(root)
  assert.ok(l.present.includes('template/template.pptx'))
  assert.ok(!l.missing.includes('template.pptx'))
})

test('layout, before the deck source exists, takes the one pptx under template/', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-'))
  mkdirSync(join(root, 'template'))
  writeFileSync(join(root, 'template/회사.pptx'), '')
  const l = layout(root)
  assert.ok(l.present.includes('template/회사.pptx'))
  assert.ok(!l.missing.includes('template.pptx'))
  rmSync(root, { recursive: true, force: true })
})

// A filesystem that normalizes names (APFS, ZFS formD) cannot hold an NFD-only fixture: the NFD tests skip there.
const keepsNfd = (() => {
  const d = mkdtempSync(join(tmpdir(), 'manage-nfdprobe-'))
  try {
    const nfd = '선정'.normalize('NFD'), nfc = '선정'.normalize('NFC')
    writeFileSync(join(d, nfd), '')
    return readdirSync(d)[0] === nfd && !existsSync(join(d, nfc))
  } finally { rmSync(d, { recursive: true, force: true }) }
})()
const NFD_SKIP = { skip: keepsNfd ? false : 'this filesystem normalizes file names, so an NFD-only fixture cannot exist' }

test('layout finds a Korean file name stored decomposed (NFD, as macOS zips write it)', NFD_SKIP, () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-'))
  mkdirSync(join(root, 'docs'))
  writeFileSync(join(root, 'docs', '확정사실.md'.normalize('NFD')), '')
  assert.ok(layout(root).present.includes('docs/확정사실.md'))
})

test('snapshot writes its row into the `## skeleton` table by column name, with the stated page count', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-'))
  writeFileSync(join(root, 'skeleton.md'), REAL)
  mkdirSync(join(root, 'snapshot'))
  const readme = '# 스냅샷\n\n## deck\n| 버전 | 날짜 | 한 줄 |\n|---|---|---|\n| `deck-v1.0.0` | 2026-01-01 | 첫 덱 |\n\n## skeleton\n| 버전 | 날짜 | 장수 | 한 줄 |\n|---|---|---|---|\n| `skeleton-v1.0.0` | 2026-01-01 | 5 | 첫 판 |\n\n## 되돌리는 방법\n복사해서 덮는다.\n'
  writeFileSync(join(root, 'snapshot/README.md'), readme)
  snapshot(root, { kind: 'skeleton', level: 'patch', note: '첨부 제목 추가', date: '2026-01-03' })
  const out = readFileSync(join(root, 'snapshot/README.md'), 'utf8')
  assert.match(out, /\| `skeleton-v1\.0\.0` \| 2026-01-01 \| 5 \| 첫 판 \|\n\| `skeleton-v2\.0\.0` \| 2026-01-03 \| 6 \| → v2\.0\.1: 첨부 제목 추가 \|\n\n## 되돌리는 방법/)
  assert.match(out, /\| `deck-v1\.0\.0` \| 2026-01-01 \| 첫 덱 \|\n\n## skeleton/)
})

test('snapshot follows the workspace: quoted history line, newest-first table', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-'))
  writeFileSync(join(root, 'skeleton.md'), REAL)
  mkdirSync(join(root, 'snapshot'))
  writeFileSync(join(root, 'snapshot/README.md'), '## skeleton\n| 버전 | 날짜 | 장수 | 한 줄 |\n|---|---|---|---|\n| `skeleton-v1.1.0` | 2026-01-02 | 6 | 둘째 |\n| `skeleton-v1.0.0` | 2026-01-01 | 5 | 첫 판 |\n')
  snapshot(root, { kind: 'skeleton', level: 'patch', note: '검증', by: '본인', date: '2026-01-03' })
  assert.match(readFileSync(join(root, 'skeleton.md'), 'utf8'), /^version: v2\.0\.1\n> v2\.0\.1\(2026-01-03, 본인 결정\): 검증\n> v1\.2\.0/m)
  assert.match(readFileSync(join(root, 'snapshot/README.md'), 'utf8'), /\|---\|---\|---\|---\|\n\| `skeleton-v2\.0\.0` \| 2026-01-03 \| 6 \| → v2\.0\.1: 검증 \|\n\| `skeleton-v1\.1\.0`/)
})

test('snapshot needs a version line and a note', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-'))
  mkdirSync(join(root, 'snapshot'))
  writeFileSync(join(root, 'skeleton.md'), '# no version\n')
  assert.throws(() => snapshot(root, { kind: 'skeleton', level: 'patch', note: 'x' }), /version/)
  assert.throws(() => snapshot(root, { kind: 'skeleton', level: 'patch' }), /note/)
})

// fixtures/workspace has the shape of the user's real workspace with fictional content: `## N쪽 ·`
// headings, `#` blocks, an appendix table, quoted history lines, the README's own tables, `template/`,
// a `sources/NN_프로젝트/A1….md` ledger. A mismatch found in a real run is added here first (card 68).
const WORKSPACE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'workspace')
const copies = []
after(() => { for (const d of copies) rmSync(d, { recursive: true, force: true }) })
// The fixture is a skeleton whose chapters are already reviewed: rounds 1-4 each hold one closed chapter record, so step 3
// passes. `bare` removes them: a first draft, no chapter reviewed.
const workspace = () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-ws-')); copies.push(root); cpSync(WORKSPACE, root, { recursive: true })
  mkdirSync(join(root, 'snapshot/rounds'), { recursive: true })
  // every round 1-4 has its one chapter (pages 1-9) reviewed and closed, as step 3's gate needs every page in a closed chapter
  for (let r = 1; r <= 4; r++) {
    chapterReview(root, { round: r, chapter: 1, pages: '1-9', mode: 'subagent', findings: '없음' })
    for (const target of ['skeleton', 'deck']) wholeReview(root, { round: r, target, mode: 'subagent', findings: '없음' })
  }
  return root
}
// the round's whole review of `target`, 없음, unless one is already recorded (step 3 and step 6 need them)
const wholeAll = (root, r, target) => {
  const p = join(root, `snapshot/rounds/whole-${r}.json`)
  if (!existsSync(p) || !JSON.parse(readFileSync(p, 'utf8'))[target]) wholeReview(root, { round: r, target, mode: 'subagent', findings: '없음' })
}
const noRounds = root => !existsSync(join(root, 'snapshot/rounds')) || readdirSync(join(root, 'snapshot/rounds')).every(f => /^(chapters|whole)-\d+\.json$/.test(f))
const bare = () => {
  const root = workspace()
  for (const f of readdirSync(join(root, 'snapshot/rounds'))) if (/^(chapters|whole)-/.test(f)) rmSync(join(root, 'snapshot/rounds', f))
  return root
}

test('real-shape workspace: layout finds every part, verify finds no problem', () => {
  assert.deepEqual(layout(WORKSPACE).missing, [])
  assert.deepEqual(verify(readFileSync(join(WORKSPACE, 'portfolio-skeleton.md'), 'utf8')).problems, [])
})

test('real-shape workspace: a block swap keeps the appendix table, align table and history right', () => {
  const r = renumber(readFileSync(join(WORKSPACE, 'portfolio-skeleton.md'), 'utf8'), parseMap('2:4,3:5,4:2,5:3'))
  assert.deepEqual(r.warnings, [])
  assert.deepEqual(verify(r.text).problems, [])
  assert.match(r.text, /# 알림 배치 \(2~3쪽\)\n## 2쪽 · `@s4` · 문제\n## 3쪽 · `@s5` · 결과 \[v3\.1\.0 안\]\n2~3쪽 요약은 6쪽 회고로\.\n\n# 검색 개편 \(4~5쪽\)/)
  assert.match(r.text, /\| A1 \| 검색 쿼리 세부 \| 7 \| 5쪽 \|\n\| A2 \| 응답 시간 그래프 \| 8 \| 4쪽 \|\n\| A3 \| 알림 흐름도 \| 9 \| 3쪽 \|/)
  assert.match(r.text, /\| 1 \| 결과 표 \| 수치 출처 \| 본인 확인 대기 \| 5 \|/)
  assert.match(r.text, /^> v3\.1\.0\(2026-01-05, 본인 지시\): 5쪽 결과 표 교체, 8쪽 부록 추가$/m)
  assert.match(r.text, /^> v3\.0\.0\(2026-01-02, 본인 결정\): 알림 블록을 검색 뒤로 \(4~5쪽\)$/m)
})

test('real-shape workspace: snapshot follows its history form and newest-first table', () => {
  const root = workspace()
  const r = snapshot(root, { kind: 'skeleton', level: 'patch', note: '부록 제목 정리', date: '2026-01-06' })
  assert.equal(r.to, 'v3.1.1')
  assert.match(readFileSync(join(root, 'portfolio-skeleton.md'), 'utf8'), /^version: v3\.1\.1\n> v3\.1\.1\(2026-01-06\): 부록 제목 정리\n> v3\.1\.0/m)
  assert.match(readFileSync(join(root, 'snapshot/README.md'), 'utf8'), /\|---\|---\|---\|---\|\n\| `skeleton-v3\.1\.0` \| 2026-01-06 \| 9 \| → v3\.1\.1: 부록 제목 정리 \|\n\| `skeleton-v3\.0\.0`/)
})

test('compare names each item that dropped and the verdict (card 70)', () => {
  const before = { 'Technical Depth': 6, 'Impact and Results': 5, 'Portfolio Narrative': 7 }
  const r = compare(before, { 'Technical Depth': 7, 'Impact and Results': 5, 'Portfolio Narrative': 6 })
  assert.equal(r.verdict, 'mixed')
  assert.deepEqual(r.dropped, ['Portfolio Narrative'])
  assert.deepEqual(r.items.find(i => i.item === 'Technical Depth'), { item: 'Technical Depth', before: 6, after: 7, delta: 1 })
  assert.equal(compare(before, { ...before, 'Impact and Results': 6 }).verdict, 'better')
  assert.equal(compare(before, { ...before, 'Impact and Results': 4 }).verdict, 'worse')
  assert.equal(compare(before, before).verdict, 'same')
})

test('compare lists items scored on one side only instead of comparing them', () => {
  const r = compare({ a: 5, b: 6 }, { a: 5, c: 7 })
  assert.deepEqual(r.unmatched, ['b', 'c'])
  assert.equal(r.verdict, 'same')
})

test('real-shape workspace: a deck snapshot counts deck versions, carries assets and a NOTES.md, rows into `## deck`', () => {
  const root = workspace()
  const r = snapshot(root, { kind: 'deck', level: 'minor', note: '렌더 지침 적용', date: '2026-01-07' })
  assert.deepEqual([r.from, r.to, r.skeleton], ['v1.0.0', 'v1.1.0', 'v3.1.0'])
  assert.ok(existsSync(join(root, 'snapshot/deck/deck-v1.1.0/assets/s2.svg')))
  assert.equal(readFileSync(join(root, 'snapshot/deck/deck-v1.1.0/NOTES.md'), 'utf8'), '# deck-v1.1.0\n\n2026-01-07. skeleton v3.1.0 반영. 렌더 지침 적용\n')
  assert.match(readFileSync(join(root, 'snapshot/README.md'), 'utf8'), /\| `deck-v1\.0\.0` \| 2026-01-01 \| 첫 덱 \|\n\| `deck-v1\.1\.0` \| 2026-01-07 \| 렌더 지침 적용 \|\n\n## skeleton/)
  assert.match(readFileSync(join(root, 'portfolio-skeleton.md'), 'utf8'), /^version: v3\.1\.0$/m)
})

test('a `·` pair stays ascending after a swap, and a moved heading with `(n/N)` is listed for a hand fix', () => {
  const r = renumber('## 7 a (1/2)\n## 8 b (2/2)\n7·8쪽', parseMap('7:8,8:7'))
  assert.equal(r.text, '## 7 b (2/2)\n7·8쪽\n## 8 a (1/2)')
  assert.deepEqual(r.warnings, ['7쪽 → 8쪽 heading keeps "(1/2)": check it by hand', '8쪽 → 7쪽 heading keeps "(2/2)": check it by hand'])
})

// card 103: each reproduced against the engine before the fix
test('a `N쪽` in a `쪽` column cell is swapped once (double-replace regression)', () => {
  const r = renumber('## 3 a\n## 4 b\n\n| 번호 | 쪽 |\n|---|---|\n| 1 | 3쪽 |\n| 2 | 4쪽 · 7쪽 |\n', parseMap('3:4,4:3'))
  assert.match(r.text, /\| 1 \| 4쪽 \|\n\| 2 \| 3쪽 · 7쪽 \|/)
})

test('fenced code is neither a heading, a block nor a reference', () => {
  const text = '# Part A\n## 1. Intro\n```bash\n# comment\n## 2 not heading\n3쪽\n```\n## 2. Second'
  const r = renumber(text, parseMap('1:2,2:1'))
  assert.equal(r.text, '# Part A\n## 1. Second\n## 2. Intro\n```bash\n# comment\n## 2 not heading\n3쪽\n```')
  assert.deepEqual(verify(r.text).problems, [])
  assert.deepEqual(headings(text), [1, 2])
})

test('a map whose target is a page left in place is refused', () => {
  assert.throws(() => renumber('## 3 a\n## 4 b', parseMap('3:4')), /page 4 stays/)
  assert.doesNotThrow(() => renumber('## 3 a\n## 5 b', parseMap('3:4')))
})

test('renumber writes the file only when the result verifies (--force writes anyway)', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-write-'))
  const before = '## 1 a\n2쪽에서 이어진다.\n## 2 b\n'
  writeFileSync(join(root, 'skeleton.md'), before)
  const cli = (...a) => JSON.parse(spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'manage.mjs'), ...a], { cwd: root, encoding: 'utf8' }).stdout)
  // a dangling reference makes the result fail verify: the file stays as it was
  writeFileSync(join(root, 'skeleton.md'), '## 1 a\n9쪽 참고.\n## 2 b\n')
  const r = cli('renumber', '--map', '1:2,2:1')
  assert.equal(r.written, false)
  assert.deepEqual(r.problems, ['9쪽 points at no heading'])
  assert.equal(readFileSync(join(root, 'skeleton.md'), 'utf8'), '## 1 a\n9쪽 참고.\n## 2 b\n')
  assert.equal(cli('renumber', '--map', '1:2,2:1', '--force').written, true)
  writeFileSync(join(root, 'skeleton.md'), before)
  assert.equal(cli('renumber', '--map', '1:2,2:1').written, true)
})

// card 54: the eight-step flow's new parts
test('scaffold run before the catalog fills the analysis placeholder once the catalog exists, the rest kept', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-scaf-'))
  scaffold(root)
  const p = join(root, 'template', 'analysis.md')
  writeFileSync(p, readFileSync(p, 'utf8') + '\n- 내가 쓴 규칙\n')
  writeFileSync(join(root, 'deck.catalog.md'), '# c\n\n## Palette\n\n- 남색 10243F\n\n## Type\n\n- Verdana 18pt\n\n## Slides\n')
  const r = scaffold(root)
  const text = readFileSync(p, 'utf8')
  assert.deepEqual(r.filled, ['template/analysis.md'])
  assert.ok(text.includes('남색 10243F') && text.includes('Verdana 18pt') && text.includes('내가 쓴 규칙') && !text.includes('먼저 돌리면'))
  assert.equal(scaffold(root).filled, undefined, 'filled once')
})

test('scaffold creates the selection table, template analysis and render/feedback folders, never overwriting', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-scaffold-'))
  writeFileSync(join(root, 'deck.catalog.md'), '# Catalog\n\n## Voice\n\n- 했다 60%\n\n## Palette\n\n- 10243F\n\n## Type\n\n- 본문 18pt\n\n## @s1 · 표지\n')
  const r = scaffold(root)
  assert.deepEqual(r.created, ['CLAUDE.md', 'sources/선정.md', 'template/analysis.md', 'template/next-render.md', 'snapshot/render', 'feedback',
    'style/문체.md', 'style/표기규칙.md', 'style/레이아웃.md', 'style/이력서-서식.md', 'docs/확인할-것.md'])
  assert.match(readFileSync(join(root, 'CLAUDE.md'), 'utf8'), /manage\.mjs scaffold[\s\S]*portfolio-skeleton\.md[\s\S]*resume-deck\.mdx[\s\S]*template\/next-render\.md/)
  assert.match(readFileSync(join(root, 'template/next-render.md'), 'utf8'), /\| 쪽 \| 칸 \| 증상 \| 확인 \| 적용 \|/)
  const analysis = readFileSync(join(root, 'template/analysis.md'), 'utf8')
  assert.match(analysis, /## Palette\n\n- 10243F\n\n## Type\n\n- 본문 18pt\n\n## Voice\n\n- 했다 60%\n\n## 스타일 규칙/)
  assert.ok(!analysis.includes('@s1'))
  writeFileSync(join(root, 'sources/선정.md'), '내 표')
  assert.deepEqual(scaffold(root).created, [])
  assert.equal(readFileSync(join(root, 'sources/선정.md'), 'utf8'), '내 표')
})

test('files under their old names (NFC or NFD) are read, reported by layout and renamed by scaffold, content kept', NFD_SKIP, () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-legacy-'))
  mkdirSync(join(root, 'template'))
  writeFileSync(join(root, 'README.md'), '# 작업 안내\n')
  writeFileSync(join(root, 'skeleton.md'), SKEL)
  writeFileSync(join(root, 'deck.mdx'), '---\ntemplate: template/t.pptx\n---\n')
  writeFileSync(join(root, 'template', 't.pptx'), '')
  writeFileSync(join(root, 'template', '분석.md'.normalize('NFD')), '# 내 분석\n')
  writeFileSync(join(root, 'template', '다음렌더-지침.md'), '# 내 지침\n')
  writeFileSync(join(root, 'template', 'NOTES.md'), '# 메모\n수정 목록은 `다음렌더-지침.md`에 둔다.\nportfolio-deck.mdx를 고친다.\n')
  const before = layout(root)
  assert.deepEqual(before.legacy, [
    { from: 'skeleton.md', to: 'portfolio-skeleton.md' },
    { from: 'deck.mdx', to: 'portfolio-deck.mdx' },
    { from: 'README.md', to: 'CLAUDE.md' },
    { from: 'template/분석.md', to: 'template/analysis.md' },
    { from: 'template/다음렌더-지침.md', to: 'template/next-render.md' }])
  for (const p of ['CLAUDE.md', 'portfolio-skeleton.md', 'portfolio-deck.mdx', 'template/analysis.md', 'template/next-render.md', 'template/t.pptx']) {
    assert.ok(before.present.includes(p), `${p} present under its old name`)
  }
  assert.ok(existsSync(join(root, 'template', '분석.md'.normalize('NFD'))), 'layout touches nothing')
  // commands read the old name until it is renamed
  assert.equal(snapshot(root, { kind: 'deck', level: 'patch', note: 'x' }).to, 'v1.0.0')
  assert.ok(existsSync(join(root, 'snapshot/deck/deck-v1.0.0/deck.mdx')))
  const r = scaffold(root)
  assert.equal(r.renamed.length, 5)
  assert.deepEqual(r.stale_refs, [{ file: 'template/NOTES.md', old: 'template/다음렌더-지침.md', now: 'template/next-render.md', lines: [2] }],
    'a file still naming a renamed file is reported (not the longer name portfolio-deck.mdx)')
  assert.match(readFileSync(join(root, 'template/NOTES.md'), 'utf8'), /다음렌더-지침\.md/, 'reported, never edited')
  assert.ok(!r.created.includes('CLAUDE.md'), 'the README became CLAUDE.md; no guide is written over it')
  assert.ok(!r.created.some(p => p.startsWith('template/')), 'renamed, not created empty')
  assert.equal(readFileSync(join(root, 'template/analysis.md'), 'utf8'), '# 내 분석\n')
  assert.equal(readFileSync(join(root, 'template/next-render.md'), 'utf8'), '# 내 지침\n')
  assert.equal(readFileSync(join(root, 'portfolio-skeleton.md'), 'utf8'), SKEL)
  const guide = readFileSync(join(root, 'CLAUDE.md'), 'utf8')
  assert.ok(guide.startsWith('# 작업 안내\n\n# 포트폴리오 작업 공간'), 'the README text stays first, the guide appended below it')
  assert.deepEqual(r.appended, ['CLAUDE.md'])
  assert.equal(scaffold(root).appended, undefined, 'appended once')
  assert.equal(readFileSync(join(root, 'CLAUDE.md'), 'utf8'), guide)
  assert.ok(!existsSync(join(root, 'skeleton.md')) && !existsSync(join(root, 'deck.mdx')) && !existsSync(join(root, 'README.md')))
  assert.deepEqual(readdirSync(join(root, 'template')).sort(), ['NOTES.md', 'analysis.md', 'next-render.md', 't.pptx'])
  assert.equal(layout(root).legacy, undefined)
  // both names present: the English one wins and the old one is left for the user to look at
  writeFileSync(join(root, 'template', '분석.md'), 'old')
  assert.equal(scaffold(root).renamed, undefined)
  assert.equal(readFileSync(join(root, 'template/analysis.md'), 'utf8'), '# 내 분석\n')
})

test('selection reads the table; claims refuses an excluded item and lists only chosen ones the other way', () => {
  const root = claimsWorkspace()
  writeFileSync(join(root, 'sources/선정.md'), '# 선정\n\n| 글감 | 쓰임 | 쪽 | 이유 | 대표 |\n|---|---|---|---|---|\n| retro--검색-지연 | 본문 | 2~3 | 강한 신호 | 응답 시간 |\n| retro--알림-배치 | 제외 | | 다른 일 | |\n| retro--미사용 | 보류 | | | |\n')
  const sel = selection(root)
  assert.deepEqual(sel.rows.map(r => r.use), ['본문', '제외', '보류'])
  assert.deepEqual(sel.problems, ['retro--미사용: 쓰임 "보류" is not 본문 | 부록 | 제외'])
  const r = claims(CLAIMS_SKEL, readMaterial(root), [], sel)
  assert.ok(r.problems.some(p => p.kind === 'excluded' && p.page === 4 && p.text === 'retro--알림-배치'))
  assert.deepEqual(r.uncited_items, [])
  assert.deepEqual(r.unselected, [])
  assert.equal(selection(mkdtempSync(join(tmpdir(), 'manage-nosel-'))), null)
})

test('selection: a 본문 or 부록 row is a grade-A lead item; B and C items are not rows', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-grade-'))
  mkdirSync(join(root, 'sources'))
  writeFileSync(join(root, 'sources/선정.md'), '| 글감 | 쓰임 | 쪽 | 이유 | 대표 |\n|---|---|---|---|---|\n| 01_이관/A1 | 본문 | 5 | x | y |\n| 01_이관/B3 | 본문 | 6 | x | y |\n| 01_이관/C2 | 부록 | 20 | x | y |\n| 01_이관/B4 | 제외 | | x | |\n')
  assert.deepEqual(selection(root).problems.map(p => p.split(':')[0]), ['01_이관/B3', '01_이관/C2'])
  assert.match(selection(root).problems[0], /a 본문 row must be a grade-A lead item — this is a B item/)
})

test('selection: a project whose 본문 items state no measured result is flagged (plans, cautions and held figures do not count)', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-measured-'))
  mkdirSync(join(root, 'sources', '01_이관'), { recursive: true })
  mkdirSync(join(root, 'sources', '02_출고'), { recursive: true })
  writeFileSync(join(root, 'sources/01_이관/A1_전환.md'), '# 전환\n## 사실\n- 응답이 0.7초에서 0.3초로 줄었다\n')
  writeFileSync(join(root, 'sources/02_출고/A1_재고.md'), '# 재고\n## 사실\n- 상태변경 89건(전체의 60%)\n## 주의\n- 효과는 미측정, 2.7초는 쓰지 않는다\n### 최초안\n- 목표 응답 1초\n')
  const table = rows => '| 글감 | 쓰임 | 쪽 | 이유 | 대표 |\n|---|---|---|---|---|\n' + rows.join('\n') + '\n'
  writeFileSync(join(root, 'sources/선정.md'), table(['| 01_이관/A1 | 본문 | 5 | x | y |', '| 02_출고/A1 | 본문 | 9 | x | y |']))
  assert.deepEqual(selection(root).problems.map(p => p.split(':')[0]), ['02_출고/A1'])
  writeFileSync(join(root, 'sources/선정.md'), table(['| 01_이관/A1 | 본문 | 5 | 안 씀: 0.7초, 0.3초 | y |']))
  assert.deepEqual(selection(root).problems.map(p => p.split(':')[0]), ['01_이관/A1'], 'held figures do not count')
})

test('selection: a bare arrow conclusion or a lock setting is not a measured result', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-arrow-'))
  mkdirSync(join(root, 'sources', '02_출고'), { recursive: true })
  writeFileSync(join(root, 'sources/02_출고/A1_재집계.md'), '# 재집계\n## 사실\n- 커버리지는 14/149, 약 9% → 실제는 Jira의 약 10배\n## 보강\n- 구현 리뷰: 분산락 최대 5초 대기, 3초 유지\n')
  writeFileSync(join(root, 'sources/선정.md'), '| 글감 | 쓰임 | 쪽 | 이유 | 대표 |\n|---|---|---|---|---|\n| 02_출고/A1 | 본문 | 9 | x | y |\n')
  assert.deepEqual(selection(root).problems.map(p => p.split(':')[0]), ['02_출고/A1'])
  writeFileSync(join(root, 'sources/02_출고/A1_재집계.md'), '# 재집계\n## 사실\n- p95가 21.5초 → 1.7초\n')
  assert.deepEqual(selection(root).problems, [])
})

test('selection: a figure only 확정사실 holds (not banned there) is listed as fact_only', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-factonly-'))
  mkdirSync(join(root, 'sources', '01_이관'), { recursive: true })
  mkdirSync(join(root, 'docs'))
  writeFileSync(join(root, 'sources/01_이관/A4_대조.md'), '# 대조\n## 사실\n- 스테이지 대조 9건 모두 일치\n')
  writeFileSync(join(root, 'docs/확정사실.md'), '- 2026-11-11: 운영 대조 수치(98.1%)는 각주에 쓴다\n- 스테이지 대조 9건\n')
  writeFileSync(join(root, 'sources/선정.md'), '| 글감 | 쓰임 | 쪽 | 이유 | 대표 |\n|---|---|---|---|---|\n| 01_이관/A4 | 본문 | 5 | x | y |\n')
  assert.deepEqual(selection(root).fact_only.map(s => s.split(' ')[0]), ['98.1%'])
  // a figure held on any row is handled: not listed again
  writeFileSync(join(root, 'sources/선정.md'), '| 글감 | 쓰임 | 쪽 | 이유 | 대표 |\n|---|---|---|---|---|\n| 01_이관/A4 | 본문 | 5 | 안 씀: 3건; 98.1% | y |\n')
  assert.deepEqual(selection(root).fact_only, [])
})

test('claims: a skeleton label slot (`text6: 해결`) is no reason to confirm', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-label-'))
  mkdirSync(join(root, 'sources', '01_이관'), { recursive: true })
  writeFileSync(join(root, 'sources/01_이관/A1_전환.md'), '# 전환\n## 사실\n- 응답이 0.7초에서 0.3초로 줄었다\n')
  const r = claims('## 5쪽 · @s12 · 전환\n글감: 01_이관/A1\ntext6: 해결\n- 응답이 0.7초에서 0.3초로 줄었다\n', readMaterial(root))
  assert.deepEqual(r.problems.filter(p => p.kind === 'to_confirm'), [])
})

test('heldFigs: `,` and `;` both separate, a sentence stop ends the list, a decimal point does not', () => {
  assert.deepEqual([...heldFigs('안 씀: 149건; 14건, 2.7초. 대표는 30%')], ['149건', '14건', '2.7초'])
  assert.deepEqual([...heldFigs('강한 신호')], [])
})

test('claims: a cover, contents or appendix attachment page is never no_figure', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-frame-'))
  mkdirSync(join(root, 'sources', '01_이관'), { recursive: true })
  writeFileSync(join(root, 'sources/01_이관/A1_전환.md'), '# 전환\n## 사실\n- 응답이 0.7초에서 0.3초로 줄었다\n')
  const page = h => `## ${h}\n글감: 01_이관/A1\n- 전환을 했습니다\n`
  const r = claims([page('4쪽 · 1장 배송 추적 이관'), page('21쪽 · 첨부 1 · 설계 문서'), page('5쪽 · 기준을 남겼습니다')].join('\n'), readMaterial(root))
  assert.deepEqual(r.problems.filter(p => p.kind === 'no_figure').map(p => p.page), [5])
  // the deck source keeps only `@sN`: the skeleton's frame titles name which archetypes are frames
  const skel = '## 4쪽 · @s5 · 1장 배송 추적 이관\n## 5쪽 · @s12 · 기준을 남겼습니다\n'
  assert.deepEqual([...frameSlots(skel)], ['@s5'])
  const mdx = deckPages('## @s5 4쪽 · 글감: 01_이관/A1\ntext1: 전환을 했습니다\n## @s12 5쪽 · 글감: 01_이관/A1\ntext1: 전환을 했습니다\n')
  const d = claims(mdx, readMaterial(root), [], null, [], frameSlots(skel))
  assert.deepEqual(d.problems.filter(p => p.kind === 'no_figure').map(p => p.page), [5])
})

test('selection: an item whose scene is a weak pass goes to 부록, never 제외', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-weak-'))
  mkdirSync(join(root, 'sources', '02_출고'), { recursive: true })
  writeFileSync(join(root, 'sources/02_출고/A5_조사.md'), '# 조사\n> 장면: 사용하지 않는 API를 남기기로 했다 — "Deprecated" (weak)\n')
  writeFileSync(join(root, 'sources/02_출고/A6_표.md'), '# 표\n> 장면: 결함을 한 표에 적었다 — "남은 위험"\n')
  writeFileSync(join(root, 'sources/선정.md'), '| 글감 | 쓰임 | 쪽 | 이유 | 대표 |\n|---|---|---|---|---|\n| 02_출고/A5 | 제외 | | x | |\n| 02_출고/A6 | 제외 | | x | |\n')
  assert.deepEqual(selection(root).problems.map(p => p.split(':')[0]), ['02_출고/A5'])
})

test('keep-render copies the previews under the deck version with one review row per page', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-render-'))
  assert.throws(() => keepRender(root, 'v1.0.0'), /no previews/)
  mkdirSync(join(root, 'build/pages'), { recursive: true })
  for (const n of [1, 2, 10]) writeFileSync(join(root, `build/pages/p-${n}.png`), 'png')
  const r = keepRender(root, 'v1.2.0')
  assert.equal(r.kept, 3)
  assert.ok(existsSync(join(root, 'snapshot/render/deck-v1.2.0/pages/p-10.png')))
  assert.equal(readFileSync(r.review, 'utf8'), '# 렌더 검토 · deck-v1.2.0\n\n| 쪽 | 본 것 | 문제 | next-render |\n|---|---|---|---|\n| 1 | | | |\n| 2 | | | |\n| 3 | | | |\n')
  writeFileSync(r.review, '채운 검토')
  keepRender(root, 'v1.2.0')
  assert.equal(readFileSync(r.review, 'utf8'), '채운 검토')
  assert.throws(() => keepRender(root, '1.2'), /--version/)
})

// card 102: a fictional workspace with two material items, the skeleton citing them by `글감:`
function claimsWorkspace() {
  const root = mkdtempSync(join(tmpdir(), 'manage-claims-'))
  const item = (id, parts) => {
    mkdirSync(join(root, 'sources/material', id), { recursive: true })
    for (const [p, body] of Object.entries(parts)) writeFileSync(join(root, 'sources/material', id, `${p}.md`), body)
  }
  item('retro--검색-지연', {
    meta: '# 메타\n\ntitle: 검색 지연\nstatus: selected\n',
    problem: '# 문제\n\n- 목록 조회가 매번 전체 인덱스를 스캔해 응답이 느렸다. — "전체 스캔" (retro.md + "## 검색")\n',
    decision: '# 결정\n\n- 조회 결과를 캐시에 두기로 했다. 갱신 주기가 길어서다. — "갱신은 하루 한 번" (retro.md + "## 검색")\n',
    result: '# 결과\n\n| number | evidence source | label |\n|---|---|---|\n| 820ms → 210ms | retro.md + "## 측정" | |\n| 40% | 근거 없음 | |\n| 3배 | retro.md + "## 메모" | 본인 확인 |\n| 12만 건 | retro.md + "## 규모" | |\n',
  })
  item('retro--알림-배치', {
    meta: '# 메타\n\ntitle: 알림 배치\nstatus: selected\n',
    result: '# 결과\n\n| number | evidence source | label |\n|---|---|---|\n| 2주 | 체감상 (메시지 3) | user-stated |\n',
  })
  item('retro--미사용', { meta: '# 메타\n\ntitle: 미사용\n', result: '# 결과\n\n수치 없음 — 자료에 단위·퍼센트가 붙은 수치가 없다.\n' })
  mkdirSync(join(root, 'docs'))
  writeFileSync(join(root, 'docs/확정사실.md'), '# 확정사실\n\n## 서술 기준\n- 진행 중인 장은 완료했을 때 기준으로 쓴다\n\n## 구조\n- 서로 다른 일은 한 블록에 섞지 않는다\n\n## 정정\n- 2026-01-03 본인: 다른 팀 결정\n')
  return root
}
const CLAIMS_SKEL = `# 가상 포트폴리오
version: v1.0.0

## 1 표지
가상 인물 · 백엔드 개발자
## 2 검색 — 문제
글감: retro--검색-지연
전체 스캔 때문에 목록 조회가 느렸다.
응답 시간 820ms → 210ms.
## 3 검색 — 결과
글감: retro--검색-지연
조회 비용이 40% 줄었다.
처리량은 3배가 됐다.
배포 위험을 줄이기 위해 카나리 배포를 도입했다.
캐시를 효율적으로 운용했다.
## 4 알림
글감: retro--알림-배치, retro--없는-글감
알림 배치 준비에 2주가 걸렸다.
대기 시간이 5분 줄었다.
## 5 회고
장애 대응 시간이 30분 줄었다.

## 맞춰야 할 것
| 번호 | 대상 | 쪽 |
|---|---|---|
| 1 | 결과 표 | 3 |
`

test('claims: each figure and reason checked against the material its page cites (card 102)', () => {
  const root = claimsWorkspace()
  const r = claims(CLAIMS_SKEL, readMaterial(root), settled(root))
  const kinds = r.problems.map(p => `${p.page}:${p.kind}`)
  assert.deepEqual(kinds.sort(), ['3:to_confirm', '3:unsupported', '4:not_in_material', '4:unknown_id', '5:uncited'].sort())
  assert.equal(r.ok, false)
  assert.match(r.problems.find(p => p.kind === 'unsupported').text, /^40%/)
  assert.match(r.problems.find(p => p.kind === 'to_confirm').text, /카나리/)
  // the reason sentence the material does say (전체 스캔) is grounded; the cover carries no claim
  assert.ok(!r.problems.some(p => p.page === 2 || p.page === 1))
  assert.deepEqual(r.listed.self_confirmed.map(x => x.text.split(' ')[0]), ['3배'])
  assert.deepEqual(r.listed.user_stated.map(x => x.id), ['retro--알림-배치'])
  assert.deepEqual(r.listed.tone.map(x => x.phrase), ['효율적으로'])
})

test('claims: the other way, results no page carries and items no page cites are listed', () => {
  const root = claimsWorkspace()
  const r = claims(CLAIMS_SKEL, readMaterial(root), settled(root))
  assert.deepEqual(r.unused_results, [{ id: 'retro--검색-지연', figure: '12만건' }])
  assert.deepEqual(r.uncited_items, ['retro--미사용'])
  assert.deepEqual(r.settled, ['진행 중인 장은 완료했을 때 기준으로 쓴다', '서로 다른 일은 한 블록에 섞지 않는다'])
})

test('claims: a page citing results but carrying none of their figures is a problem, results offered first', () => {
  const root = claimsWorkspace()
  const r = claims('## 1 검색\n글감: retro--검색-지연\n전체 스캔 때문에 목록 조회가 느렸다.\n', readMaterial(root))
  const p = r.problems.find(x => x.kind === 'no_figure')
  assert.ok(p && p.page === 1, JSON.stringify(r.problems))
  assert.match(p.text, /820ms|210ms|12만건/)
})

test('claims on a deck: a slot holding only a short label (`text6: 해결`) is not read as a reason', () => {
  const root = claimsWorkspace()
  const deck = '---\ntemplate: t.pptx\n---\n\n## @s3 1쪽 · 글감: retro--검색-지연\ntext6: 해결\ntext7: 응답 시간 820ms → 210ms\n'
  assert.deepEqual(claims(deckPages(deck), readMaterial(root)).problems, [])
})

test('claims: a figure the selection holds back (`안 씀:`) is a problem on a page citing the item, and never offered', () => {
  const root = claimsWorkspace()
  const sel = { rows: [{ id: 'retro--검색-지연', use: '본문', why: '도움: 재설계. 안 씀: 2.7초, 820ms. 측정: 응답 시간' }], problems: [] }
  const dec = claims('## 1 검색\n글감: retro--검색-지연\n예전에는 2.7초였다.\n', readMaterial(root), [], sel)
  assert.ok(dec.problems.some(p => p.kind === 'held' && /^2\.7초/.test(p.text)), 'a decimal in the list is held: ' + JSON.stringify(dec.problems))
  const r = claims('## 1 검색\n글감: retro--검색-지연\n응답 시간 820ms → 210ms.\n', readMaterial(root), [], sel)
  assert.deepEqual(r.problems.map(p => p.kind), ['held'])
  const none = claims('## 1 검색\n글감: retro--검색-지연\n전체 스캔 때문에 목록 조회가 느렸다.\n', readMaterial(root), [], sel)
  const p = none.problems.find(x => x.kind === 'no_figure')
  assert.ok(p && !p.text.includes('820ms'), p && p.text)
})

test('claims: a 글감 line reads id tokens only — a parenthetical note is no id (card 188)', () => {
  const root = claimsWorkspace()
  const items = readMaterial(root)
  const one = claims('## 1 검색\n글감: retro--검색-지연 (새 글감 없음 — 앞 장 요약)\n해결 820ms.\n', items)
  assert.ok(!one.problems.some(p => p.kind === 'unknown_id'), JSON.stringify(one.problems))
  const none = claims('## 2 목차\n글감: (새 글감 없음. 3 ~ 23쪽의 목차, 확정사실 2026-11-04, 2026-11-07)\n목차\n', items)
  assert.deepEqual(none.problems.filter(p => p.kind === 'unknown_id'), [])
  const typo = claims('## 3 x\n글감: retro--없는것 (메모)\n', items)
  assert.deepEqual(typo.problems.filter(p => p.kind === 'unknown_id').map(p => p.text), ['retro--없는것'])
})

test('claims: an item whose only figures are all `안 씀:` on its row raises no no_figure (card 188)', () => {
  const root = claimsWorkspace()
  const sel = { rows: [{ id: 'retro--검색-지연', use: '본문', why: '판단: 고른다. 안 씀: 820ms, 210ms, 3배, 12만 건' }], problems: [] }
  const r = claims('## 1 검색\n글감: retro--검색-지연\n전체 스캔 때문에 느렸다.\n', readMaterial(root), [], sel)
  assert.deepEqual(r.problems.filter(p => p.kind === 'no_figure'), [])
})

test('claims: a figure under a draft or plan heading, or on a plan line, is never offered as a result', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-plan-'))
  mkdirSync(join(root, 'sources', '01_이관'), { recursive: true })
  writeFileSync(join(root, 'sources', '01_이관', 'A1_이관.md'),
    '# 이관안을 바꿨다\n## 사실\n### 최초안 — RFC\n- 단계마다 25% 이관, 총 4주\n## 결과\n- 초안에는 50% 단계도 있었다\n- 운영 대조 2,138행 일치(98.1%)\n')
  const r = claims('## 1 이관\n글감: 01_이관/A1\n병행 대조로 바꿨다.\n', readMaterial(root))
  const p = r.problems.find(x => x.kind === 'no_figure')
  assert.ok(p && /98\.1%/.test(p.text) && !/25%|50%|4주/.test(p.text), p && p.text)
})

test('claims: a figure 확정사실 rules out (struck, or in a clause saying not to use it) is never offered', () => {
  assert.deepEqual(bannedFigs('| ~~`2.7초`~~ → `0.33초 이내` | 0.33초는 최댓값. 4~10분과 전후 비교 금지 |').includes('0.33초'), false)
  assert.ok(bannedFigs('| ~~`2.7초`~~ → `0.33초 이내` | 0.33초는 최댓값. 4~10분과 전후 비교 금지 |').includes('2.7초'))
  const root = claimsWorkspace()
  const r = claims('## 1 검색\n글감: retro--검색-지연\n전체 스캔 때문에 목록 조회가 느렸다.\n', readMaterial(root), [], null,
    [{ figs: ['820ms'], banned: ['820ms'], text: '820ms는 쓰지 않는다' }])
  const p = r.problems.find(x => x.kind === 'no_figure')
  assert.ok(p && !p.text.includes('820ms'), p && p.text)
})

test('claims: a sentence already marked [확인 필요] is not raised again, and a clean skeleton is ok', () => {
  const root = claimsWorkspace()
  const clean = '## 1 검색\n글감: retro--검색-지연\n응답 시간 820ms → 210ms.\n카나리 배포를 도입했다 위해 [확인 필요: 이유].\n'
  const r = claims(clean, readMaterial(root))
  assert.deepEqual(r.problems, [])
  assert.equal(r.ok, true)
})

test('claims reads deck.mdx: one page per slide, cites from the slide comment, slot values as lines', () => {
  const root = claimsWorkspace()
  const deck = '---\ntemplate: t.pptx\n---\n\n## @s1 표지\ntitle: 가상 인물\n\n## @s3 2쪽 · 글감: retro--검색-지연\ntitle: 검색이 느렸다\ntext1:\n  - 응답 시간 820ms → 210ms\n  - 조회 비용 40% 감소\npic1: assets/a.svg\nnotes: 99% 말로\n\n## @s3\ntitle: 알림\ntext1: 대기 5분 감소\n'
  const pages = deckPages(deck)
  assert.match(pages, /^## 1쪽 · @s1\n가상 인물/m)
  assert.match(pages, /## 2쪽 · @s3\n글감: retro--검색-지연\n검색이 느렸다\n응답 시간 820ms → 210ms\n조회 비용 40% 감소/)
  assert.ok(!pages.includes('99%') && !pages.includes('a.svg'))
  const r = claims(pages, readMaterial(root))
  assert.deepEqual(r.problems.map(p => `${p.page}:${p.kind}`), ['2:unsupported', '3:uncited'])
})

test('claims reads resume.md: each section or entry heading is a page, its bullets the lines (card 104)', () => {
  const root = claimsWorkspace()
  const resume = '---\ntemplate: template/resume.docx\n---\n# 가상 인물\nbackend@example.invalid\n## 경력\n### 가상 회사 · 2021–2024\n- 응답 시간 820ms → 210ms\n- 조회 비용 40% 감소\n글감: retro--검색-지연\n### 다른 회사\n- 대기 5분 감소\n'
  const pages = resumePages(resume)
  assert.ok(!pages.includes('example.invalid'), 'the header is not a claim')
  const r = claims(pages, readMaterial(root))
  assert.deepEqual(r.problems.map(p => `${p.page}:${p.kind}`), ['2:unsupported', '3:uncited'])
})

test('claims reads a ledger workspace: a figure on a ledger line, `근거 없음` on that line', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-ledger-'))
  mkdirSync(join(root, 'sources/01_가상검색'), { recursive: true })
  writeFileSync(join(root, 'sources/01_가상검색/A1_검색개편.md'), '# A1 검색 개편\n\n- 결과: 응답 50% 단축 (측정 문서)\n- 비용: 30% 절감 근거 없음\n')
  const r = claims('## 1 검색\n글감: 01_가상검색/A1\n응답이 50% 줄었다.\n비용이 30% 줄었다.\n', readMaterial(root))
  assert.deepEqual(r.problems.map(p => p.kind), ['unsupported'])
})

test('claims reads B- and C-grade ledger files as items, not only A', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-ledger-'))
  mkdirSync(join(root, 'sources/01_가상검색'), { recursive: true })
  writeFileSync(join(root, 'sources/01_가상검색/B1_캐시.md'), '# B1 캐시\n\n- 결과: 응답 2.7초 → 0.4초 (측정 문서)\n')
  writeFileSync(join(root, 'sources/01_가상검색/C2_로그.md'), '# C2 로그\n\n- 로그 12건 정리\n')
  const items = readMaterial(root)
  assert.deepEqual([...items.keys()].sort(), ['01_가상검색/B1', '01_가상검색/C2'])
  const r = claims('## 1 검색\n글감: 01_가상검색/B1, 01_가상검색/C2\n응답이 2.7초에서 줄었다.\n로그 12건을 정리했다.\n', items)
  assert.deepEqual(r.problems, [])
})

test('claims: a figure only docs/확정사실.md states is listed as confirmed, not not_in_material', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-ledger-'))
  mkdirSync(join(root, 'sources/01_가상검색'), { recursive: true })
  writeFileSync(join(root, 'sources/01_가상검색/A1_검색.md'), '# A1 검색\n\n- 결과: 응답 50% 단축\n')
  mkdirSync(join(root, 'docs'))
  writeFileSync(join(root, 'docs/확정사실.md'), '# 확정사실\n\n## 사실\n- 근속 9개월, 배포 47초\n')
  const r = claims('## 1 검색\n글감: 01_가상검색/A1\n9개월 동안 배포를 47초로 줄였다.\n응답이 80% 줄었다.\n', readMaterial(root), [], null, confirmedFacts(root))
  assert.deepEqual(r.problems.map(p => p.text.split(' ')[0]), ['80%'])
  assert.deepEqual(r.listed.confirmed.map(x => x.text.split(' ')[0]), ['9개월', '47초'])
})

test('claims: a page citing nothing passes a line whose figures 확정사실.md all states (a profile page)', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-ledger-'))
  mkdirSync(join(root, 'sources/01_가상검색'), { recursive: true })
  writeFileSync(join(root, 'sources/01_가상검색/A1_검색.md'), '# A1 검색\n\n- 결과: 응답 50% 단축\n')
  mkdirSync(join(root, 'docs'))
  writeFileSync(join(root, 'docs/확정사실.md'), '# 확정사실\n\n## 사실\n- 프로필: 총 경력 4년 2개월, 가상회사 1년 3개월\n')
  const r = claims('## 1 프로필\n경력 (총 경력 4년 2개월)\n가상회사 (1년 3개월)\n팀 8명을 이끌었다.\n', readMaterial(root), [], null, confirmedFacts(root))
  assert.deepEqual(r.problems.map(p => [p.kind, p.text]), [['uncited', '팀 8명을 이끌었다.']])
  assert.deepEqual(r.listed.confirmed.map(x => x.text.split(' ')[0]), ['2개월', '3개월'])
})

test('claims: a contents or strengths line repeating figures a citing page grounds is listed summary, not uncited', () => {
  const root = claimsWorkspace()
  const r = claims('## 1 목차\n03. 검색 지연 — 820ms → 210ms\n04. 다른 것 — 12배 개선\n05. 근거 없는 것 — 40% 단축\n## 2 검색\n글감: retro--검색-지연\n응답을 820ms에서 210ms로, 처리를 40% 줄였다.\n', readMaterial(root))
  assert.deepEqual(r.listed.summary.map(s => s.page), [1])
  assert.deepEqual(r.problems.map(p => [p.page, p.kind]), [[2, 'unsupported'], [1, 'uncited'], [1, 'uncited']])
})

test('claims: digits glued to a name (HS256, S3, ES512) are not figures', () => {
  assert.deepEqual(figs('HS256 대칭키, S3 2개, ES512 1회'), ['2개', '1회'])
  assert.deepEqual(figs('응답 1,200건, 3.5배'), ['1200건', '3.5배'])
})

test('claims: a template label (`해결:`) is not read as a reason sentence', () => {
  const root = claimsWorkspace()
  const r = claims('## 1 검색\n글감: retro--검색-지연\n해결: 카나리 배포 도입\n', readMaterial(root))
  assert.deepEqual(r.problems.filter(p => p.kind === 'to_confirm'), [])
  const why = claims('## 1 검색\n글감: retro--검색-지연\n해결: 장애가 잦았기 때문에 카나리 배포 도입\n', readMaterial(root))
  assert.deepEqual(why.problems.map(p => p.kind).filter(k => k !== 'no_figure'), ['to_confirm'])
  // a bare slot name on its own line, or one inside an HTML comment, is no sentence either (2026-11-21)
  const bare = claims('## 1 검색\n글감: retro--검색-지연\n해결\n<!-- 문제: 원인이 무엇이었기 때문에 -->\n응답 시간 820ms → 210ms.\n', readMaterial(root))
  assert.deepEqual(bare.problems, [])
})

test('claims and settle CLI say so when docs/확정사실.md has no 서술 기준 or 구조 section', () => {
  const root = workspace()
  writeFileSync(join(root, 'docs/확정사실.md'), '# 확정사실\n\n## 사실\n- 근속 9개월\n')
  const out = JSON.parse(spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'manage.mjs'), 'claims'], { cwd: root, encoding: 'utf8' }).stdout)
  assert.match(out.settled_note, /서술 기준.*구조/)
  writeFileSync(join(root, 'f.json'), '[]')
  const s = JSON.parse(settleCli(root, '--findings', 'f.json').stdout)
  assert.match(s.settled_note, /서술 기준.*구조/)
  writeFileSync(join(root, 'docs/확정사실.md'), '# 확정사실\n\n## 구조\n- 서로 다른 일은 한 블록에 섞지 않는다\n')
  assert.equal(JSON.parse(settleCli(root, '--findings', 'f.json').stdout).settled_note, undefined)
})

test('compare: a claim that lost its ground makes the round worse whatever the scores (card 102)', () => {
  const root = claimsWorkspace()
  const items = () => readMaterial(root)
  const before = claims('## 1 검색\n글감: retro--검색-지연\n응답 시간 820ms → 210ms.\n', items())
  const after = claims('## 1 검색\n글감: retro--검색-지연\n응답 시간 820ms → 210ms.\n조회 비용이 40% 줄었다.\n', items())
  const r = compare({ Impact: 5 }, { Impact: 7 }, before, after)
  assert.equal(r.verdict, 'worse')
  assert.deepEqual(r.lost_ground.map(p => p.kind), ['unsupported'])
  assert.equal(compare({ Impact: 5 }, { Impact: 7 }, before, before).verdict, 'better')
  assert.equal(compare({ Impact: 5 }, { Impact: 7 }).lost_ground, undefined)
})

// ── settle: findings that re-raise a 확정사실.md line (card 102); all names invented ──
const SETTLE_DOC = '# 확정사실\n\n## 서술 기준\n- 진행 중인 장은 완료했을 때 기준으로 쓴다\n\n## 구조\n- 서로 다른 일은 한 블록에 섞지 않는다\n\n## 정정\n- 2026-01-03 본인: 팀장 직함은 파트장으로 바로잡는다\n'
const F_BASIS = { id: 'f1', text: '진행 중인 장은 완료한 시점 기준으로 서술해야 한다' }
const F_OTHER = { id: 'f2', text: '표지 제목의 글꼴이 작아서 눈에 띄지 않는다' }
const F_STRUCT = { id: 'f3', text: '서로 다른 일은 한 블록에 섞어 쓰면 안 된다' }
const F_FIX = { id: 'f4', text: '팀장 직함은 파트장으로 바로잡는다고 2026-01-03에 본인이 말했다' }
const settleRoot = doc => {
  const root = mkdtempSync(join(tmpdir(), 'manage-settle-'))
  if (doc !== undefined) { mkdirSync(join(root, 'docs')); writeFileSync(join(root, 'docs/확정사실.md'), doc) }
  return root
}
const settleCli = (root, ...a) => spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'manage.mjs'), 'settle', ...a], { cwd: root, encoding: 'utf8' })

test('settle: a paraphrase of a 서술 기준 or 구조 line is settled with its line and share; the rest stays kept in input order', () => {
  const lines = settled(settleRoot(SETTLE_DOC))
  const r = settle([F_OTHER, F_BASIS, F_FIX, F_STRUCT], lines)
  assert.deepEqual(r.kept, [F_OTHER, F_FIX])
  assert.deepEqual(r.settled.map(s => s.finding), [F_BASIS, F_STRUCT])
  assert.equal(r.settled[0].line, '진행 중인 장은 완료했을 때 기준으로 쓴다')
  assert.equal(r.settled[1].line, '서로 다른 일은 한 블록에 섞지 않는다')
  for (const s of r.settled) { assert.equal(typeof s.share, 'number'); assert.ok(s.share >= 0.5 && s.share <= 1) }
})

test('settle: a finding echoing the 정정 line is kept (corrections are never matched)', () => {
  const root = settleRoot(SETTLE_DOC)
  assert.ok(!settled(root).some(l => l.includes('파트장')))
  assert.deepEqual(settle([F_FIX], settled(root)), { kept: [F_FIX], settled: [] })
})

test('settle: no settled lines keeps everything; an empty array is empty both ways', () => {
  assert.deepEqual(settle([F_BASIS, F_OTHER], settled(settleRoot())), { kept: [F_BASIS, F_OTHER], settled: [] })
  assert.deepEqual(settle([], ['진행 중인 장은 완료했을 때 기준으로 쓴다']), { kept: [], settled: [] })
})

test('settle: a 2-stem line under 서술 기준 never settles a finding that contains both stems', () => {
  const lines = settled(settleRoot('# 확정사실\n\n## 서술 기준\n- 배포 점검\n'))
  assert.deepEqual(lines, ['배포 점검'])
  const f = { id: 'g1', text: '배포 점검을 매번 하지 않아서 문제다' }
  assert.deepEqual(settle([f], lines), { kept: [f], settled: [] })
})

test('settle: a finding sharing exactly 2 stems with a 4-stem line is kept (share 0.5 but under the 3-stem minimum)', () => {
  const lines = ['달빛 상점 주문 처리']
  const f = { id: 'g2', text: '주문 처리 속도가 느리다' }
  assert.deepEqual(settle([f], lines), { kept: [f], settled: [] })
  const f3 = { id: 'g3', text: '달빛 상점 주문 흐름이 느리다' } // 3 of 4 stems: settled
  assert.equal(settle([f3], lines).settled.length, 1)
})

test('settle CLI: one JSON line {kept, settled}', () => {
  const root = settleRoot(SETTLE_DOC)
  writeFileSync(join(root, 'findings.json'), JSON.stringify([F_BASIS, F_OTHER]))
  const r = settleCli(root, '--findings', 'findings.json')
  assert.equal(r.status, 0)
  const rows = r.stdout.trim().split('\n')
  assert.equal(rows.length, 1)
  const out = JSON.parse(rows[0])
  assert.deepEqual(out.kept, [F_OTHER])
  assert.deepEqual(out.settled.map(s => s.finding), [F_BASIS])
  assert.deepEqual(Object.keys(out.settled[0]).sort(), ['finding', 'line', 'share'])
})

test('settle CLI: no docs/확정사실.md keeps every finding and says the file is missing; an empty file array gives empty lists', () => {
  const root = settleRoot()
  writeFileSync(join(root, 'findings.json'), JSON.stringify([F_BASIS, F_OTHER]))
  const missing = 'docs/확정사실.md not found: no settled decision or confirmed fact is read'
  assert.deepEqual(JSON.parse(settleCli(root, '--findings', 'findings.json').stdout), { kept: [F_BASIS, F_OTHER], settled: [], settled_note: missing })
  writeFileSync(join(root, 'none.json'), '[]')
  assert.deepEqual(JSON.parse(settleCli(root, '--findings', 'none.json').stdout), { kept: [], settled: [], settled_note: missing })
})

// A workspace synced from macOS keeps Korean names decomposed (NFD); Linux matches bytes (card 140).
test('NFD names: 확정사실 and 선정 are read and layout lists them present', NFD_SKIP, () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-nfd-'))
  mkdirSync(join(root, 'docs')); mkdirSync(join(root, 'sources'))
  writeFileSync(join(root, 'docs', '확정사실.md'.normalize('NFD')), SETTLE_DOC + '\n- 응답 시간 2.7초\n')
  writeFileSync(join(root, 'sources', '선정.md'.normalize('NFD')), '# 선정\n\n| 글감 | 쓰임 | 쪽 | 이유 | 대표 |\n|---|---|---|---|---|\n| 01_가상/A1 | 본문 | 3 | 핵심 | 예 |\n')
  assert.ok(!existsSync(join(root, 'docs', '확정사실.md'.normalize('NFC'))), 'the fixture holds only the NFD name')
  assert.deepEqual(settled(root), ['진행 중인 장은 완료했을 때 기준으로 쓴다', '서로 다른 일은 한 블록에 섞지 않는다'])
  assert.equal(confirmedFacts(root).length, 1)
  assert.equal(selection(root).rows.length, 1)
  const l = layout(root)
  assert.ok(l.present.includes('docs/확정사실.md') && l.present.includes('sources/선정.md'))
  assert.equal(settledNote(root), undefined)
})

test('scaffold renames NFD names (files and dirs) to NFC, keeps content, creates no twin, is idempotent', NFD_SKIP, () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-nfc-'))
  const d = '글감'.normalize('NFD')
  mkdirSync(join(root, 'sources')); mkdirSync(join(root, d))
  writeFileSync(join(root, 'sources', '선정.md'.normalize('NFD')), '내 표')
  writeFileSync(join(root, d, '메모.md'.normalize('NFD')), '메모')
  const r = scaffold(root)
  assert.deepEqual(r.nfc_renamed.sort(), ['글감', '글감/메모.md', 'sources/선정.md'].sort())
  assert.equal(r.nfc_conflicts, undefined)
  assert.ok(!r.created.includes('sources/선정.md'))
  assert.deepEqual(readdirSync(join(root, 'sources')), ['선정.md'.normalize('NFC')])
  assert.equal(readFileSync(join(root, 'sources', '선정.md'.normalize('NFC')), 'utf8'), '내 표')
  assert.equal(readFileSync(join(root, '글감'.normalize('NFC'), '메모.md'.normalize('NFC')), 'utf8'), '메모')
  assert.equal(scaffold(root).nfc_renamed, undefined)
})

test('nfcNames: an unreadable folder is listed in failed, the walk goes on; .hg .svn .jj are skipped', { skip: process.getuid?.() === 0 }, () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-nfc-fail-'))
  mkdirSync(join(root, 'locked')); mkdirSync(join(root, '.hg'))
  writeFileSync(join(root, '.hg', '선정.md'.normalize('NFD')), 'x')
  writeFileSync(join(root, '선정.md'.normalize('NFD')), 'y')
  chmodSync(join(root, 'locked'), 0o000)
  try {
    const r = nfcNames(root)
    assert.deepEqual(r.failed, [{ path: 'locked', code: 'EACCES' }])
    assert.deepEqual(r.renamed, ['선정.md'])
    assert.ok(existsSync(join(root, '.hg', '선정.md'.normalize('NFD'))), '.hg is left alone')
  } finally { chmodSync(join(root, 'locked'), 0o755) }
})

test('scaffold never overwrites: an NFD name whose NFC form exists is left and reported', NFD_SKIP, () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-nfc-conflict-'))
  mkdirSync(join(root, 'sources'))
  writeFileSync(join(root, 'sources', '선정.md'.normalize('NFD')), 'NFD본')
  writeFileSync(join(root, 'sources', '선정.md'.normalize('NFC')), 'NFC본')
  const r = scaffold(root)
  assert.deepEqual(r.nfc_conflicts, ['sources/선정.md'])
  assert.equal(r.nfc_renamed, undefined)
  assert.equal(readFileSync(join(root, 'sources', '선정.md'.normalize('NFC')), 'utf8'), 'NFC본')
  assert.equal(readFileSync(join(root, 'sources', '선정.md'.normalize('NFD')), 'utf8'), 'NFD본')
})

test('settledNote: a file with neither section is named; so is a missing one', () => {
  assert.match(settledNote(settleRoot('# 확정사실\n\n## 쓰지 않는 것\n- 직함\n')), /no `## 서술 기준` or `## 구조` section/)
  assert.match(settledNote(settleRoot()), /not found/)
})

test('settle CLI: a missing flag, a missing file and a non-array file are errors naming --findings', () => {
  const root = settleRoot(SETTLE_DOC)
  writeFileSync(join(root, 'obj.json'), '{"id":"f1"}')
  for (const a of [[], ['--findings', 'missing.json'], ['--findings', 'obj.json']]) {
    const r = settleCli(root, ...a)
    assert.notEqual(r.status, 0)
    assert.match(JSON.parse(r.stdout).error, /--findings/)
  }
})

test('settle CLI: a findings entry without string text exits non-zero and names its index', () => {
  const root = settleRoot(SETTLE_DOC)
  writeFileSync(join(root, 'bad.json'), JSON.stringify([F_OTHER, { id: 'x2' }]))
  const r = settleCli(root, '--findings', 'bad.json')
  assert.notEqual(r.status, 0)
  assert.match(JSON.parse(r.stdout).error, /findings\[1\]/)
})

test('settle CLI: an absolute --findings path and a ../ path are refused', () => {
  const root = settleRoot(SETTLE_DOC)
  writeFileSync(join(root, 'findings.json'), JSON.stringify([F_OTHER]))
  writeFileSync(join(root, '..', 'manage-outside-findings.json'), JSON.stringify([F_OTHER]))
  for (const p of [join(root, 'findings.json'), '../manage-outside-findings.json']) {
    const r = settleCli(root, '--findings', p)
    assert.notEqual(r.status, 0, p)
    assert.match(JSON.parse(r.stdout).error, /inside the workspace/, p)
  }
})

// ── round: one record of the collect → build loop (card 124); all names invented ──
const MANAGE = join(dirname(fileURLToPath(import.meta.url)), 'manage.mjs')
const st = (step, verdict, criteria = `기준 ${step}`, by = 'judge') => ({ step, criteria, verdict, by, reason: 'r' })
// a round input needs exactly steps 1-7: the steps a test names are kept in order, the rest are filled in as pass;
// `raw: true` leaves the steps as given, for the cases that are refused for their step list
const full = steps => [...steps, ...[1, 2, 3, 4, 5, 6, 7].filter(k => !steps.some(s => s.step === k)).map(k => st(k, 'pass'))]
const roundIn = (r, o = {}) => {
  const { raw, ...rest } = o
  const input = { round: r, n: 3, steps: [st(1, 'pass'), st(4, 'fail')], feedback: [], ...rest }
  return raw || !Array.isArray(input.steps) ? input : { ...input, steps: full(input.steps) }
}
const roundCli = (root, input, ...a) => spawnSync(process.execPath, [MANAGE, 'round', ...(a.length ? a : ['--input', '-'])], { cwd: root, input: JSON.stringify(input), encoding: 'utf8' })
const recOf = (root, n) => JSON.parse(readFileSync(join(root, `snapshot/rounds/round-${n}.json`), 'utf8'))
// mtimes are set, never raced: the copied fixture is "now"; a round file stamped in the future leaves it older
const future = 4_000_000_000
const stamp = (root, rel, t) => utimesSync(join(root, rel), t, t)
const afterRound = (root, n, t = future) => stamp(root, `snapshot/rounds/round-${n}.json`, t)
const edit = (root, rel) => writeFileSync(join(root, rel), `${readFileSync(join(root, rel), 'utf8')}\n<!-- edited -->\n`)

test('round 1, no previous file: empty started_from, no clauses, diff.new is every gap, record and summary written', () => {
  const root = workspace()
  const r = round(root, roundIn(1, { steps: [st(1, 'pass'), st(4, 'fail', '표 정렬'), st(7, 'skipped', '쪽 읽기')], feedback: [{ id: 'f1', text: 'x' }], feedback_mode: 'panel' }))
  assert.deepEqual(r, { round: 1, rounds: 1, stop_reason: null, continue: true, gaps: ['s4/표 정렬', 's7/쪽 읽기'], record_dir: 'snapshot/rounds/round-01' })
  const rec = recOf(root, 1)
  assert.deepEqual(rec.started_from, { gaps: [], feedback: [] })
  assert.deepEqual(rec.changed, [])
  assert.equal(rec.gate.clauses, null)
  assert.deepEqual(rec.gate.diff, { resolved: [], carried: [], new: ['s4/표 정렬', 's7/쪽 읽기'] })
  assert.deepEqual(rec.gate.verdict, { 1: 'pass', 2: 'pass', 3: 'pass', 4: 'fail', 5: 'pass', 6: 'pass', 7: 'skipped' })
  assert.deepEqual(rec.feedback, { mode: 'panel', ids: ['f1'] })
  assert.deepEqual(rec.steps[1], { step: 4, criteria: '표 정렬', verdict: 'fail', by: 'judge', reason: 'r' })
  assert.deepEqual([rec.round, rec.stop_reason, rec.continue], [1, null, true])
})

test('round 2: an end-1.json written with NFD keys against an NFC tree reports changed []', () => {
  const root = workspace()
  writeFileSync(join(root, '메모.md'), '메모')
  round(root, roundIn(1))
  const p = join(root, 'snapshot/rounds/end-1.json')
  const m = JSON.parse(readFileSync(p, 'utf8'))
  assert.ok('메모.md' in m, 'the manifest holds the NFC key')
  writeFileSync(p, JSON.stringify(Object.fromEntries(Object.entries(m).map(([k, v]) => [k.normalize('NFD'), v]))))
  round(root, roundIn(2))
  assert.deepEqual(recOf(root, 2).changed, [])
})

test('round 2: started_from comes from round 1, and the diff names resolved, carried and new', () => {
  const root = workspace()
  round(root, roundIn(1, { steps: [st(2, 'fail', 'a'), st(3, 'fail', 'b')], feedback: [{ id: 'f1', text: 'x' }, { id: 'f2', text: 'y' }], feedback_mode: 'panel' }))
  const r = round(root, roundIn(2, { steps: [st(2, 'pass', 'a'), st(3, 'fail', 'b'), st(5, 'skipped', 'c')], feedback: [{ id: 'f2', text: 'y' }, { id: 'f9', text: 'z' }], feedback_mode: 'panel' }))
  const rec = recOf(root, 2)
  assert.deepEqual(rec.started_from, { gaps: ['s2/a', 's3/b'], feedback: ['f1', 'f2'] })
  assert.deepEqual(rec.gate.diff, { resolved: ['s2/a'], carried: ['s3/b'], new: ['s5/c'] })
  assert.deepEqual(rec.gate.clauses, { no_new_gap: false, no_new_feedback: false, no_file_changed: true })
  assert.deepEqual([r.rounds, r.gaps], [2, ['s3/b', 's5/c']])
})

test('a gap id is s<step>/<criterion id>: rewording a criterion with the same id carries the gap, never resolved plus new', () => {
  const root = workspace()
  round(root, roundIn(1, { n: 9, steps: [{ ...st(6, 'fail', 'deck check'), id: 'c-check' }] })); afterRound(root, 1)
  round(root, roundIn(2, { n: 9, steps: [{ ...st(6, 'fail', 'deck-builder check passes on deck.mdx'), id: 'c-check' }] }))
  assert.deepEqual(recOf(root, 2).gate.gaps, ['s6/c-check'])
  assert.deepEqual(recOf(root, 2).gate.diff, { resolved: [], carried: ['s6/c-check'], new: [] })
})

test('a gap id without a criterion id never holds a newline: whitespace runs collapse to one space', () => {
  const r = round(workspace(), roundIn(1, { steps: [st(6, 'fail', 'deck\n  check')] }))
  assert.deepEqual(r.gaps, ['s6/deck check'])
})

test('a criterion id must be a non-empty string without a slash or whitespace', () => {
  for (const id of ['', ' ', 'a/b', 'a b', 3]) {
    assert.throws(() => round(workspace(), roundIn(1, { steps: [{ ...st(6, 'fail'), id }] })), /steps\[\d\]\.id/, JSON.stringify(id))
  }
})

// ── intake: the findings a round consumes, parsed from the feedback text in node ──
const FB = (clashes, prio = '1. **무엇을** 3쪽 · **왜** x · **어떻게** y · `근거: A1`\n2. **무엇을** 5쪽 · `근거: C1`\n3. **무엇을** 7쪽 · 근거 없음') => [
  '**[총평 / First Impression]**', '좋음', '', '**[개선 우선순위 / Improvement Priorities]**', prio, '',
  '**[예상 인터뷰 질문 / Expected Interview Questions]**', '- A: 왜?', '', '---', '', '**부록 / Appendix**', '',
  '**[충돌 / Clashes]**', ...clashes, '', '**[주장 감사 / Claim Audit]**',
  'A1 "30분 → 4분" — 기준선 없음', 'A2 "안정화" — 수치 없음', '**[정합성 / Consistency]**', 'C1 3쪽과 9쪽 기간 다름', 'C2 스킬 근거 없음',
].join('\n')

test('intake takes priorities and survived clashes, text from the appendix; dropped and uncited are not consumed', () => {
  const r = intake(FB(['패널 / Panel: A Staff · B EM · C Tech Lead · D OSS/DevTools — sonnet, 2 rounds', 'A2 — B: 기준선 있음 — survived', 'C2 — D: 근거 있음 — dropped']))
  assert.equal(r.mode, 'panel')
  assert.deepEqual(r.findings.map(f => f.id.split('#')[0]), ['A1', 'C1', 'A2'])
  assert.deepEqual(r.findings.map(f => f.text), ['"30분 → 4분" — 기준선 없음', '3쪽과 9쪽 기간 다름', '"안정화" — 수치 없음'])
  assert.deepEqual(r.not_consumed, ['3. **무엇을** 7쪽 · 근거 없음'])
})

test('intake with the panel not run is single-context and takes the priorities only', () => {
  const r = intake(FB(['패널 미실행 / panel could not run — single-context review']))
  assert.equal(r.mode, 'single-context')
  assert.deepEqual(r.findings.map(f => f.id.split('#')[0]), ['A1', 'C1'])
})

test('intake ids carry a content hash: the same appendix id with other text is another finding', () => {
  const a = intake(FB(['충돌 없음 / no clashes'])).findings[0].id
  const b = intake(FB(['충돌 없음 / no clashes']).replace('기준선 없음', '비교 대상 없음')).findings[0].id
  assert.match(a, /^A1#[0-9a-f]{8}$/)
  assert.notEqual(a, b)
  assert.equal(a, intake(FB(['충돌 없음 / no clashes'])).findings[0].id)
})

test('intake CLI: --feedback inside the workspace, --round N writes snapshot/rounds/findings-N.json; outside is refused', () => {
  const root = workspace()
  writeFileSync(join(root, 'fb.md'), FB(['충돌 없음 / no clashes']))
  const r = spawnSync(process.execPath, [MANAGE, 'intake', '--feedback', 'fb.md', '--round', '2'], { cwd: root, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout)
  const out = JSON.parse(r.stdout)
  assert.equal(out.written, 'snapshot/rounds/findings-2.json')
  assert.deepEqual(JSON.parse(readFileSync(join(root, out.written), 'utf8')), out.findings)
  const e = spawnSync(process.execPath, [MANAGE, 'intake', '--feedback', '../fb.md'], { cwd: root, encoding: 'utf8' })
  assert.equal(e.status, 1)
  assert.match(JSON.parse(e.stdout).error, /inside the workspace/)
})

test('intake refuses a text with no priorities block', () => {
  assert.throws(() => intake('**[총평 / First Impression]**\nx'), /개선 우선순위/)
})

// ── step: the engine records each step as it happens, so the order is read from the record ──
const reviewAll = (root, r) => { chapterReview(root, { round: r, chapter: 1, pages: '1-9', mode: 'subagent', findings: '없음' }); wholeAll(root, r, 'skeleton') }
const stepAll = (root, r, verdicts = {}) => {
  for (let k = 1; k <= 7; k++) {
    step(root, { round: r, step: k, id: `c${k}`, criteria: `기준 ${k}` })
    if (k === 3 && (verdicts[3] ?? 'pass') === 'pass') reviewAll(root, r)
    if (k === 6 && (verdicts[6] ?? 'pass') === 'pass') wholeAll(root, r, 'deck')
    step(root, { round: r, step: k, verdict: verdicts[k] ?? 'pass', by: 'judge', reason: 'r' })
  }
}

test('step records criteria then verdict per step with engine times; round without steps reads them, order recorded', () => {
  const root = bare()
  stepAll(root, 1, { 4: 'fail' })
  const r = round(root, { round: 1, n: 3, feedback: [] })
  assert.deepEqual(r.gaps, ['s4/c4'])
  const rec = recOf(root, 1)
  assert.equal(rec.gate.order, 'recorded')
  assert.equal(rec.steps.length, 7)
  for (const [i, s] of rec.steps.entries()) {
    assert.ok(s.criteria_at <= s.verdict_at, `step ${s.step}`)
    if (i > 0) assert.ok(rec.steps[i - 1].verdict_at <= s.criteria_at, `gate before step ${s.step}`)
  }
})

test('step refuses a verdict before criteria, and criteria for step s+1 before step s has its verdict', () => {
  const root = workspace()
  assert.throws(() => step(root, { round: 1, step: 1, verdict: 'pass', by: 'judge' }), /step 1 has no criteria/)
  step(root, { round: 1, step: 1, criteria: 'a' })
  assert.throws(() => step(root, { round: 1, step: 2, criteria: 'b' }), /step 1 has no verdict/)
  step(root, { round: 1, step: 1, verdict: 'pass', by: 'judge' })
  assert.throws(() => step(root, { round: 1, step: 3, criteria: 'b' }), /next step is 2/)
  assert.throws(() => step(root, { round: 1, step: 1, verdict: 'fail', by: 'judge' }), /already has its verdict/)
})

test('round with steps given in the input records order: caller (not proven by the engine)', () => {
  const root = workspace()
  round(root, roundIn(1))
  assert.equal(recOf(root, 1).gate.order, 'caller')
})

test('round without steps and with fewer than seven recorded verdicts is refused, nothing written', () => {
  const root = workspace()
  step(root, { round: 1, step: 1, criteria: 'a' })
  assert.throws(() => round(root, { round: 1, n: 3, feedback: [] }), /steps-1\.json.*seven verdicts/)
  assert.ok(!existsSync(join(root, 'snapshot/rounds/round-1.json')))
})

// ── chapter-review: step 3's per-chapter reviews, kept apart from round-N.json ──
const REVIEW = `R1 3쪽 규칙 2: 근거 없는 수치
R2 4쪽 규칙 5: 제목이 결과를 말하지 않음
R1 — noah — survived
다른 줄`
const cr = (root, o) => chapterReview(root, { round: 1, mode: 'subagent', findings: '없음', ...o })
const reo = (root, o) => cr(root, { reopen: true, answers: ['R1'], ...o })
const wr = (root, findings = 'R1 3쪽 흐름이 끊긴다\nR2 9쪽 반복', target = 'skeleton') => wholeReview(root, { round: 1, target, mode: 'subagent', findings })

test('chapter-review parses findings by ID once each, records time, sha256, mode and keeps round-N.json apart', () => {
  const root = bare()
  const r = cr(root, { chapter: 1, pages: '1-4', findings: REVIEW, mode: 'single-context' })
  assert.deepEqual([r.review, r.findings, r.closed, r.mode], [1, 2, false, 'single-context'])
  assert.deepEqual(reviewFindings(REVIEW).map(f => f.id), ['R1', 'R2'])
  const rec = JSON.parse(readFileSync(join(root, 'snapshot/rounds/chapters-1.json'), 'utf8'))
  assert.equal(rec[1].reviews[0].mode, 'single-context')
  assert.match(rec[1].reviews[0].at, /^\d{4}-\d\d-\d\dT/)
  assert.match(rec[1].reviews[0].sha256, /^[0-9a-f]{64}$/)
  assert.equal(existsSync(join(root, 'snapshot/rounds/round-1.json')), false)
  assert.throws(() => cr(root, { chapter: 1, mode: 'panel' }), /mode must be/)
})

test('chapter-review refuses chapter k+1 before chapter k is closed, and a fourth review', () => {
  const root = bare()
  cr(root, { chapter: 1, pages: '1-4', findings: REVIEW })
  assert.throws(() => cr(root, { chapter: 2, pages: '5-9' }), /chapter 1 is not closed/)
  assert.throws(() => cr(root, { chapter: 3, pages: '5-9' }), /chapter 2 is not closed/)
  assert.equal(cr(root, { chapter: 1, findings: REVIEW }).closed, false)
  assert.equal(cr(root, { chapter: 1, findings: REVIEW }).closed, true) // third review closes
  assert.throws(() => cr(root, { chapter: 1, findings: '' }), /already closed/)
  assert.equal(cr(root, { chapter: 2, pages: '5-9' }).closed, true) // no findings closes at once
  assert.throws(() => cr(root, { chapter: 2, findings: '' }), /already closed/)
  assert.throws(() => cr(bare(), { chapter: 1 }), /pages \(N-M\) is required/)
})

test('chapter-review --reopen: a closed chapter edited after a whole-review finding gets one recorded re-review, once', () => {
  const root = bare()
  cr(root, { chapter: 1, pages: '1-4' })
  wr(root)
  assert.throws(() => reo(root, { chapter: 1 }), /unchanged since its last review/)
  assert.throws(() => reo(root, { chapter: 2, pages: '5-9' }), /not closed/)
  const sk = join(root, 'portfolio-skeleton.md')
  writeFileSync(sk, readFileSync(sk, 'utf8').replace('## 4쪽', '## 4쪽 (고침)'))
  assert.throws(() => cr(root, { chapter: 1 }), /already closed .*--reopen/)
  assert.throws(() => reo(root, { chapter: 1, mode: 'single-context', findings: REVIEW }), /needs --mode subagent/)
  assert.throws(() => reo(root, { chapter: 1, answers: ['R2'], mode: 'subagent', findings: REVIEW }), /none of --answers R2 names a page of chapter 1 \(1-4\)/)
  const r = reo(root, { chapter: 1, answers: ['R1'], mode: 'subagent', findings: REVIEW })
  assert.deepEqual([r.review, r.findings, r.closed, r.mode], [2, 2, true, 'subagent'])
  const rec = JSON.parse(readFileSync(join(root, 'snapshot/rounds/chapters-1.json'), 'utf8'))
  assert.equal(rec[1].reviews[1].reopened, true)
  assert.deepEqual(rec[1].reviews[1].answers, ['R1'])
  assert.notEqual(rec[1].reviews[1].sha256, rec[1].reviews[0].sha256)
  writeFileSync(sk, readFileSync(sk, 'utf8').replace('(고침)', '(또 고침)'))
  assert.throws(() => reo(root, { chapter: 1 }), /already reopened/)
})

test('whole-review keeps every leading page token: a two-page finding reopens either chapter; one naming no page of it is refused', () => {
  const root = bare()
  cr(root, { chapter: 1, pages: '1-4' })
  cr(root, { chapter: 2, pages: '5-9' })
  wholeReview(root, { round: 1, target: 'skeleton', mode: 'subagent', findings: 'R1 3쪽 7-8쪽 두 곳\nR2 3쪽, 4쪽 앞쪽뿐' })
  const rec = JSON.parse(readFileSync(join(root, 'snapshot/rounds/whole-1.json'), 'utf8')).skeleton
  assert.deepEqual(rec.findings.map(f => f.pages), [[[3, 3], [7, 8]], [[3, 3], [4, 4]]])
  const sk = join(root, 'portfolio-skeleton.md')
  writeFileSync(sk, readFileSync(sk, 'utf8').replace('## 4쪽', '## 4쪽 (고침)').replace('## 9쪽', '## 9쪽 (고침)'))
  assert.throws(() => reo(root, { chapter: 2, answers: ['R2'] }), /none of --answers R2 names a page of chapter 2/)
  assert.equal(reo(root, { chapter: 2, answers: ['R1'] }).review, 2)
  assert.equal(reo(root, { chapter: 1, answers: ['R1'] }).review, 2)
})

test('chapter-review --reopen needs --answers: IDs of the recorded whole review, empty or unknown refused', () => {
  const root = bare()
  cr(root, { chapter: 1, pages: '1-4' })
  const sk = join(root, 'portfolio-skeleton.md')
  writeFileSync(sk, readFileSync(sk, 'utf8').replace('## 4쪽', '## 4쪽 (고침)'))
  assert.throws(() => cr(root, { chapter: 1, reopen: true, findings: '없음' }), /needs --answers/)
  assert.throws(() => cr(root, { chapter: 1, reopen: true, answers: [], findings: '없음' }), /needs --answers/)
  assert.throws(() => reo(root, { chapter: 1 }), /no whole review is recorded for round 1/)
  wr(root)
  assert.throws(() => reo(root, { chapter: 1, answers: ['R1', 'R7'] }), /R7 is not a finding of round 1's whole review \(recorded: R1, R2\)/)
  assert.throws(() => wr(root), /already recorded/)
  const r = reo(root, { chapter: 1, answers: ['R1', 'R2'] })
  assert.equal(r.review, 2)
  const none = bare()
  wholeReview(none, { round: 1, target: 'skeleton', mode: 'subagent', findings: '없음' })
  cr(none, { chapter: 1, pages: '1-4' })
  writeFileSync(join(none, 'portfolio-skeleton.md'), readFileSync(join(none, 'portfolio-skeleton.md'), 'utf8').replace('## 4쪽', '## 4쪽 (고침)'))
  assert.throws(() => reo(none, { chapter: 1 }), /not a finding of round 1's whole review \(recorded: none\)/)
})

test('whole-review: records skeleton and deck reviews apart, one each per round; bad input refused', () => {
  const root = bare()
  assert.throws(() => wr(bare(), 'R1 문제'), /R1: name its pages first/)
  const a = wr(root, 'R1 3쪽 문제\nR2 5-9쪽 문제')
  assert.deepEqual([a.target, a.findings, a.mode], ['skeleton', 2, 'subagent'])
  const single = bare()
  wholeReview(single, { round: 1, target: 'skeleton', mode: 'single-context', findings: 'R1 3쪽 문제' })
  cr(single, { chapter: 1, pages: '1-4' })
  writeFileSync(join(single, SK), readFileSync(join(single, SK), 'utf8').replace('## 4쪽', '## 4쪽 (고침)'))
  assert.throws(() => reo(single, { chapter: 1 }), /recorded as single-context/)
  const d = wr(root, '없음', 'deck')
  assert.deepEqual([d.target, d.findings], ['deck', 0])
  const rec = JSON.parse(readFileSync(join(root, 'snapshot/rounds/whole-1.json'), 'utf8'))
  assert.deepEqual([Object.keys(rec), rec.skeleton.findings.map(f => f.id), rec.deck.findings.length], [['skeleton', 'deck'], ['R1', 'R2'], 0])
  assert.deepEqual(rec.skeleton.findings.map(f => f.pages), [[3, 3], [5, 9]])
  assert.match(rec.deck.at, /^\d{4}-\d\d-\d\dT/)
  assert.throws(() => wr(root, '없음', 'deck'), /deck review of round 1 is already recorded/)
  assert.throws(() => wr(bare(), '  ', 'deck'), /empty review/)
  assert.throws(() => wr(bare(), '그냥 좋음', 'deck'), /no finding IDs/)
  assert.throws(() => wr(bare(), '없음', 'resume'), /target must be/)
  const run = a => spawnSync(process.execPath, [MANAGE, 'whole-review', ...a], { cwd: bare(), encoding: 'utf8' })
  assert.notEqual(run(['--round', '1', '--target', 'deck', '--mode', 'subagent', '--findings', '../x']).status, 0)
})

const s3Criteria = (root, r, id = 'c3') => step(root, { round: r, step: 3, id, criteria: '기준' })
const to3 = (root, r) => { for (const k of [1, 2]) { step(root, { round: r, step: k, criteria: 'a' }); step(root, { round: r, step: k, verdict: 'pass', by: 'judge' }) } }

test('chapter-review: list markers and bold around the ID count, 없음 or an empty file means none, other text is refused', () => {
  assert.deepEqual(reviewFindings('- R4 4쪽 문제\n**R1** 규칙 2\n1. **R7:** x\n* C3 y').map(f => f.id), ['R4', 'R1', 'R7', 'C3'])
  const root = bare()
  assert.equal(cr(root, { chapter: 1, pages: '1-4', findings: '- R4 4쪽 문제' }).findings, 1)
  assert.throws(() => cr(root, { chapter: 1, findings: '문제가 몇 개 보입니다' }), /no finding IDs found — write R1… or 없음/)
  assert.equal(cr(root, { chapter: 1, findings: '**없음.**\n' }).closed, true) // 없음 is zero findings: closes
})

const closeRound1 = root => { stepAll(root, 1); round(root, { round: 1, n: 9, feedback: [] }) }
const SK = 'portfolio-skeleton.md'
const addPages = root => writeFileSync(join(root, SK), readFileSync(join(root, SK), 'utf8').replace('## 맞춰야 할 것', '## 10쪽 · 새 장\n본문\n\n## 11쪽 · 새 장 결과\n본문\n\n## 맞춰야 할 것'))

test('step 3 in a later round needs every page in a closed chapter of that round, unchanged pages included', () => {
  const root = bare()
  closeRound1(root)
  to3(root, 2)
  s3Criteria(root, 2)
  const pass = () => step(root, { round: 2, step: 3, verdict: 'pass', by: 'judge' })
  assert.throws(pass, /no chapter-review recorded/) // an unchanged skeleton and round 1's reviews do not count
  chapterReview(root, { round: 2, chapter: 1, pages: '1-4', mode: 'subagent', findings: '없음' })
  assert.throws(pass, /pages 5, 6, 7, 8, 9 are in no reviewed chapter/)
  chapterReview(root, { round: 2, chapter: 2, pages: '5-9', mode: 'subagent', findings: '없음' })
  assert.throws(pass, /no whole review recorded for round 2/)
  wholeAll(root, 2, 'skeleton')
  assert.equal(pass().steps[2].verdict, 'pass')
  const add = bare()
  closeRound1(add)
  to3(add, 2)
  s3Criteria(add, 2)
  reviewAll(add, 2)
  addPages(add) // pages 10-11 are new: in no reviewed chapter
  assert.throws(() => step(add, { round: 2, step: 3, verdict: 'pass', by: 'judge' }), /pages 10, 11 are in no reviewed chapter/)
})

test('step 2 failed blocks step 3: criteria and pass are refused, a passed step 2 lets it through', () => {
  const root = bare()
  step(root, { round: 1, step: 1, criteria: 'a' }); step(root, { round: 1, step: 1, verdict: 'pass', by: 'judge' })
  step(root, { round: 1, step: 2, criteria: 'a' }); step(root, { round: 1, step: 2, verdict: 'fail', by: 'judge' })
  assert.throws(() => step(root, { round: 1, step: 3, criteria: 'b' }), /step 3 cannot start or pass: step 2 failed/)
  assert.throws(() => step(root, { round: 1, step: 3, verdict: 'pass', by: 'judge' }), /step 2 failed/)
  const ok = bare()
  to3(ok, 1)
  assert.equal(s3Criteria(ok, 1).next.step, 3)
})

test('step 3 passes only with every chapter of the skeleton closed: chapter 1 alone is refused naming the rest', () => {
  const root = bare()
  to3(root, 1)
  s3Criteria(root, 1)
  cr(root, { chapter: 1, pages: '1-4', findings: '없음' })
  assert.throws(() => step(root, { round: 1, step: 3, verdict: 'pass', by: 'judge' }), /pages 5, 6, 7, 8, 9 are in no reviewed chapter/)
  cr(root, { chapter: 2, pages: '5-9', findings: '없음' })
  wholeAll(root, 1, 'skeleton')
  assert.equal(step(root, { round: 1, step: 3, verdict: 'pass', by: 'judge' }).steps[2].verdict, 'pass')
})

test('an empty review is refused, never read as no findings', () => {
  const root = bare()
  for (const f of ['', '\n  \n']) assert.throws(() => cr(root, { chapter: 1, pages: '1-4', findings: f }), /empty review — write 없음 or finding IDs/)
  assert.equal(existsSync(join(root, 'snapshot/rounds/chapters-1.json')), false)
})

test('round --input with steps takes the step 3 gate: a pass with no chapter reviews on new pages is refused, nothing written', () => {
  const root = bare()
  assert.throws(() => round(root, roundIn(1)), /step 3 cannot pass: no chapter-review recorded/)
  assert.equal(roundCli(root, roundIn(1)).status, 1)
  assert.equal(existsSync(join(root, 'snapshot/rounds/round-1.json')), false)
  cr(root, { chapter: 1, pages: '1-9', findings: '없음' })
  assert.throws(() => round(root, roundIn(1)), /step 3 cannot pass: no whole review recorded/)
  wholeAll(root, 1, 'skeleton')
  assert.throws(() => round(root, roundIn(1)), /step 6 cannot pass: no review of the deck source/)
  wholeAll(root, 1, 'deck')
  assert.equal(round(root, roundIn(1)).round, 1)
  const skipped = bare() // a step 3 that is not a pass is no claim of drafting
  wholeAll(skipped, 1, 'deck')
  assert.equal(round(skipped, roundIn(1, { steps: [st(3, 'skipped')] })).round, 1)
})

test('a round whose step 3 is skipped or failed leaves the next round needing its own reviews', () => {
  for (const verdict of ['skipped', 'fail']) {
    const root = bare()
    wholeAll(root, 1, 'deck')
    round(root, roundIn(1, { n: 9, steps: [st(3, verdict)] }))
    to3(root, 2)
    s3Criteria(root, 2)
    assert.throws(() => step(root, { round: 2, step: 3, verdict: 'pass', by: 'judge' }), /no chapter-review recorded/)
  }
})

test('round --input with steps refuses a step 3 pass after a failed step 2, nothing written', () => {
  const root = workspace()
  assert.throws(() => round(root, roundIn(1, { steps: [st(2, 'fail')] })), /step 3 cannot start or pass: step 2 failed/)
  assert.equal(existsSync(join(root, 'snapshot/rounds/round-1.json')), false)
  assert.equal(round(root, roundIn(1, { steps: [st(2, 'fail'), st(3, 'skipped')] })).round, 1)
})

test('a chapter\'s trailing 남은 검수 is part of its hash', () => {
  const root = bare()
  to3(root, 1)
  s3Criteria(root, 1)
  const p = join(root, 'portfolio-skeleton.md')
  writeFileSync(p, readFileSync(p, 'utf8').replace('## 맞춰야 할 것', '## 남은 검수\n- R1 남김\n\n## 맞춰야 할 것'))
  cr(root, { chapter: 1, pages: '1-9', findings: '없음' })
  writeFileSync(p, readFileSync(p, 'utf8').replace('R1 남김', 'R1 바뀜'))
  assert.throws(() => step(root, { round: 1, step: 3, verdict: 'pass', by: 'judge' }), /chapter 1 changed after its last review/)
})

test('a reopen review with findings: step 3 passes only once each ID is listed under the chapter\'s 남은 검수', () => {
  const root = bare()
  to3(root, 1)
  s3Criteria(root, 1)
  const p = join(root, 'portfolio-skeleton.md')
  cr(root, { chapter: 1, pages: '1-9', findings: '없음' })
  writeFileSync(p, readFileSync(p, 'utf8').replace('## 맞춰야 할 것', '## 남은 검수\n- R1 남김\n\n## 맞춰야 할 것'))
  wr(root)
  reo(root, { chapter: 1, mode: 'subagent', findings: 'R1 3쪽 문제\nR2 4쪽 문제' })
  const pass = () => step(root, { round: 1, step: 3, verdict: 'pass', by: 'judge' })
  assert.throws(pass, /reopen review found R2: list each ID/)
  writeFileSync(p, readFileSync(p, 'utf8').replace('- R1 남김', '- R1 남김\n- R2 남김'))
  const listed = readFileSync(p, 'utf8')
  writeFileSync(p, listed.replace('## 4쪽', '## 4쪽 (몰래 고침)'))
  assert.throws(pass, /changed after its last review/)
  writeFileSync(p, listed)
  // text under the heading that is not a finding line is the leftover-findings area: allowed (card 192)
  writeFileSync(p, listed.replace('- R2 남김', '- R2 남김\n새 문장'))
  pass()   // listing under 남은 검수 after the review is not an unrecorded edit
})

test('reopen hash ignores the 남은 검수 heading and below: added after the reopen it passes, a body edit above it is refused', () => {
  const root = bare()
  to3(root, 1)
  s3Criteria(root, 1)
  const p = join(root, 'portfolio-skeleton.md')
  cr(root, { chapter: 1, pages: '1-9', findings: '없음' })
  writeFileSync(p, readFileSync(p, 'utf8').replace('## 3쪽', '## 3쪽 (고침)'))
  wr(root)
  reo(root, { chapter: 1, mode: 'subagent', findings: 'R1 3쪽 문제' })   // no heading yet
  const pass = () => step(root, { round: 1, step: 3, verdict: 'pass', by: 'judge' })
  const base = readFileSync(p, 'utf8')
  assert.throws(pass, /list each ID/)
  writeFileSync(p, base.replace('## 4쪽', '## 4쪽 (몰래 고침)').replace('## 맞춰야 할 것', '## 남은 검수\n- R1 남김\n\n## 맞춰야 할 것'))
  assert.throws(pass, /changed after its last review/)
  writeFileSync(p, base.replace('## 맞춰야 할 것', '## 남은 검수\n- R1 남김\n\n## 맞춰야 할 것'))
  pass()
})

test('--reopen hash: a 남은 검수 heading inserted mid-chapter cannot hide later pages from the hash', () => {
  const root = bare()
  to3(root, 1)
  s3Criteria(root, 1)
  const p = join(root, 'portfolio-skeleton.md')
  cr(root, { chapter: 1, pages: '1-9', findings: '없음' })
  const edited = readFileSync(p, 'utf8')
  writeFileSync(p, edited.replace('## 3쪽', '## 남은 검수\n- R1 남김\n\n## 3쪽').replace('## 4쪽', '## 4쪽 (고침)'))
  wr(root)
  assert.throws(() => reo(root, { chapter: 1, mode: 'subagent', findings: 'R1 문제' }), /page heading follows/)
  // a reopen recorded properly, then the heading inserted and a page rewritten after it
  writeFileSync(p, edited.replace('## 4쪽', '## 4쪽 (고침)'))
  reo(root, { chapter: 1, mode: 'subagent', findings: '없음' })
  writeFileSync(p, readFileSync(p, 'utf8').replace('## 3쪽', '## 남은 검수\n\n## 3쪽').replace('## 6쪽', '## 6쪽 (몰래)'))
  assert.throws(() => step(root, { round: 1, step: 3, verdict: 'pass', by: 'judge' }), /changed after its last review|page heading follows/)
})

test('step 3 cannot pass without every chapter closed, and not when a chapter changed after its last review', () => {
  const root = bare()
  const s3 = verdict => { s3Criteria(root, 1, 'c3'); return () => step(root, { round: 1, step: 3, verdict, by: 'judge' }) }
  for (const k of [1, 2]) { step(root, { round: 1, step: k, criteria: 'a' }); step(root, { round: 1, step: k, verdict: 'pass', by: 'judge' }) }
  const pass = s3('pass')
  assert.throws(pass, /no chapter-review recorded/)
  cr(root, { chapter: 1, pages: '1-4', findings: REVIEW })
  assert.throws(pass, /chapter 1 not closed/)
  cr(root, { chapter: 1, findings: '없음' })
  assert.throws(pass, /pages 5, 6, 7, 8, 9 are in no reviewed chapter/)
  cr(root, { chapter: 2, pages: '5-9' })
  wholeAll(root, 1, 'skeleton')
  writeFileSync(join(root, 'portfolio-skeleton.md'), readFileSync(join(root, 'portfolio-skeleton.md'), 'utf8').replace('## 4쪽 · `@s4` · 문제', '## 4쪽 · `@s4` · 문제\n검수 뒤에 몰래 고침'))
  assert.throws(pass, /chapter 1 changed after its last review/)
  const fresh = bare()
  for (const k of [1, 2]) { step(fresh, { round: 1, step: k, criteria: 'a' }); step(fresh, { round: 1, step: k, verdict: 'pass', by: 'judge' }) }
  s3Criteria(fresh, 1)
  reviewAll(fresh, 1)
  assert.equal(step(fresh, { round: 1, step: 3, verdict: 'pass', by: 'judge' }).steps[2].verdict, 'pass')
  assert.equal(JSON.parse(readFileSync(join(fresh, 'snapshot/rounds/chapters-1.json'), 'utf8'))[1].reviews[0].mode, 'subagent')
})

test('chapter-review CLI: records a review from a findings file and refuses a path outside the workspace', () => {
  const root = bare()
  writeFileSync(join(root, 'rev.txt'), REVIEW)
  const run = a => spawnSync(process.execPath, [MANAGE, 'chapter-review', ...a], { cwd: root, encoding: 'utf8' })
  const ok = run(['--round', '1', '--chapter', '1', '--pages', '1-4', '--mode', 'subagent', '--findings', 'rev.txt'])
  assert.equal(ok.status, 0, ok.stdout)
  assert.equal(JSON.parse(ok.stdout).findings, 2)
  assert.notEqual(run(['--round', '1', '--chapter', '1', '--mode', 'subagent', '--findings', '../x']).status, 0)
})

test('step CLI: --input - records one entry and prints the step list so far', () => {
  const root = workspace()
  const r = spawnSync(process.execPath, [MANAGE, 'step', '--input', '-'], { cwd: root, input: JSON.stringify({ round: 1, step: 1, criteria: 'a' }), encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout)
  assert.deepEqual(JSON.parse(r.stdout).next, { step: 1, needs: 'verdict' })
})

test('skipped is a gap, never a pass', () => {
  const root = workspace()
  const r = round(root, roundIn(1, { steps: [st(7, 'skipped', '쪽 읽기'), st(6, 'fail', '쪽 읽기'), st(1, 'pass', '쪽 읽기')] }))
  assert.deepEqual(r.gaps, ['s7/쪽 읽기', 's6/쪽 읽기'])
  assert.deepEqual([recOf(root, 1).gate.verdict[7], recOf(root, 1).gate.verdict[6]], ['skipped', 'fail'])
  assert.equal(round(workspace(), roundIn(1, { steps: [st(7, 'skipped')] })).gaps.length, 1)
})

test('changed lists files that differ from round N-1, sorted and relative, and leaves snapshot/rounds/ out', () => {
  const root = workspace()
  round(root, roundIn(1, { n: 9 }))
  afterRound(root, 1)
  assert.deepEqual(round(root, roundIn(2, { n: 9 })).stop_reason, 'nothing_new')
  assert.deepEqual(recOf(root, 2).changed, [])
  writeFileSync(join(root, 'snapshot/rounds/note.json'), '{}')
  edit(root, 'portfolio-skeleton.md'); edit(root, 'docs/확정사실.md')
  mkdirSync(join(root, 'sources/새'), { recursive: true }); writeFileSync(join(root, 'sources/새/a.md'), 'a')
  round(root, roundIn(3, { n: 9 }))
  assert.deepEqual(recOf(root, 3).changed, ['docs/확정사실.md', 'portfolio-skeleton.md', 'sources/새/a.md'])
  assert.equal(recOf(root, 3).gate.clauses.no_file_changed, false)
})

test('changed is by content: a touch with the same bytes is not a change, an edit, a new file and a removed file are', () => {
  const root = workspace()
  round(root, roundIn(1, { n: 9 })); afterRound(root, 1)
  stamp(root, 'portfolio-skeleton.md', future + 20)
  round(root, roundIn(2, { n: 9 }))
  assert.deepEqual(recOf(root, 2).changed, [])
  assert.equal(recOf(root, 2).gate.clauses.no_file_changed, true)
  edit(root, 'portfolio-skeleton.md'); writeFileSync(join(root, 'sources/new.md'), 'n'); rmSync(join(root, 'docs/확정사실.md'))
  round(root, roundIn(3, { n: 9 }))
  assert.deepEqual(recOf(root, 3).changed, ['docs/확정사실.md', 'portfolio-skeleton.md', 'sources/new.md'])
})

test('the --input file itself is not a change', () => {
  const root = workspace()
  round(root, roundIn(1, { n: 9 })); afterRound(root, 1)
  writeFileSync(join(root, 'in.json'), JSON.stringify(roundIn(2, { n: 9 }))); stamp(root, 'in.json', future + 5)
  const r = roundCli(root, null, '--input', 'in.json')
  assert.equal(r.status, 0, r.stdout)
  assert.deepEqual(recOf(root, 2).changed, [])
  assert.equal(JSON.parse(r.stdout).stop_reason, 'nothing_new')
})

test('nothing_new fires when any one clause holds; only all three failing keeps the loop going', () => {
  const same = { steps: [st(4, 'fail', 'k')], feedback: [{ id: 'f1', text: 'x' }], feedback_mode: 'panel', n: 9 }
  const newGap = [st(4, 'fail', 'k'), st(5, 'fail', 'm')]
  const newFb = [{ id: 'f1', text: 'x' }, { id: 'f2', text: 'y' }]
  const prep = () => { const root = workspace(); round(root, roundIn(1, same)); afterRound(root, 1); return root }
  const run = (input, touch) => {
    const root = prep(); if (touch) edit(root, 'portfolio-skeleton.md')
    const r = round(root, roundIn(2, input))
    return [r.stop_reason, r.continue, recOf(root, 2).gate.clauses]
  }
  // all three true
  assert.deepEqual(run(same), ['nothing_new', false, { no_new_gap: true, no_new_feedback: true, no_file_changed: true }])
  // only no_new_gap
  assert.deepEqual(run({ ...same, feedback: newFb }, true), ['nothing_new', false, { no_new_gap: true, no_new_feedback: false, no_file_changed: false }])
  // only no_new_feedback
  assert.deepEqual(run({ ...same, steps: newGap }, true), ['nothing_new', false, { no_new_gap: false, no_new_feedback: true, no_file_changed: false }])
  // only no_file_changed
  assert.deepEqual(run({ ...same, steps: newGap, feedback: newFb }), ['nothing_new', false, { no_new_gap: false, no_new_feedback: false, no_file_changed: true }])
  // reproduction: same gaps, a new feedback id, no file changed
  assert.deepEqual(run({ ...same, feedback: newFb }), ['nothing_new', false, { no_new_gap: true, no_new_feedback: false, no_file_changed: true }])
  // none true
  assert.deepEqual(run({ ...same, steps: newGap, feedback: newFb }, true), [null, true, { no_new_gap: false, no_new_feedback: false, no_file_changed: false }])
})

test('clauses are not evaluated in round 1: nothing_new never fires there', () => {
  assert.equal(round(workspace(), roundIn(1, { steps: [], n: 9 })).stop_reason, null)
})

test('n_reached at round >= n, null before it', () => {
  const root = workspace()
  assert.deepEqual(round(root, roundIn(1, { n: 2 })), { round: 1, rounds: 1, stop_reason: null, continue: true, gaps: ['s4/기준 4'], record_dir: 'snapshot/rounds/round-01' })
  afterRound(root, 1); edit(root, 'portfolio-skeleton.md')
  const r = round(root, roundIn(2, { n: 2, steps: [st(4, 'fail'), st(6, 'fail')], feedback: [{ id: 'f9', text: 'z' }], feedback_mode: 'panel' }))
  assert.deepEqual([r.stop_reason, r.continue], ['n_reached', false])
})

test('blocked is recorded with its text and ends the loop', () => {
  const root = workspace()
  const r = round(root, roundIn(1, { blocked: 'renderer missing' }))
  assert.deepEqual([r.stop_reason, r.continue], ['blocked', false])
  assert.equal(recOf(root, 1).blocked, 'renderer missing')
})

test('waiting_user is refused: a user-wait is answered by the user, noah or the proposal, nothing written', () => {
  const root = workspace()
  assert.throws(() => round(root, roundIn(1, { waiting_user: '2쪽 구성을 바꿀까요?' })), /answered_by/)
  assert.equal(existsSync(join(root, 'snapshot/rounds/round-1.json')), false)
})

test('answered_by on steps 2-4 is kept by step and round and listed by the read form', () => {
  const root = bare()
  for (let k = 1; k <= 7; k++) {
    step(root, { round: 1, step: k, id: `c${k}`, criteria: `기준 ${k}` })
    const answered = { 2: 'proposal', 3: 'noah' }[k]
    if (k === 3) reviewAll(root, 1)
    if (k === 6) wholeAll(root, 1, 'deck')
    step(root, { round: 1, step: k, verdict: 'pass', by: 'judge', ...(answered && { answered_by: answered }) })
  }
  round(root, { round: 1, n: 2, feedback: [] })
  const rec = recOf(root, 1)
  assert.equal(rec.steps[1].answered_by, 'proposal')
  assert.equal(rec.steps[2].answered_by, 'noah')
  assert.equal(rec.steps[0].answered_by, undefined)
  assert.deepEqual(readRounds(root).items[0].answered, { 2: 'proposal', 3: 'noah' })
})

test('answered_by is refused on steps other than 2-4 and for values other than user, noah, proposal', () => {
  const root = workspace()
  step(root, { round: 1, step: 1, id: 'c1', criteria: '기준 1' })
  assert.throws(() => step(root, { round: 1, step: 1, verdict: 'pass', by: 'judge', answered_by: 'user' }), /steps 2-4/)
  step(root, { round: 1, step: 1, verdict: 'pass', by: 'judge' })
  step(root, { round: 1, step: 2, id: 'c2', criteria: '기준 2' })
  assert.throws(() => step(root, { round: 1, step: 2, verdict: 'pass', by: 'judge', answered_by: 'me' }), /user, noah or proposal/)
  assert.throws(() => round(workspace(), roundIn(1, { steps: [{ ...st(5, 'pass'), answered_by: 'user' }] })), /steps 2-4/)
})

test('precedence: blocked > nothing_new > n_reached', () => {
  const same = { steps: [st(4, 'fail', 'k')], feedback: [], n: 2 }
  const prep = () => { const root = workspace(); round(root, roundIn(1, same)); afterRound(root, 1); return root }
  // round 2 of n=2 with nothing new: nothing_new beats n_reached
  assert.equal(round(prep(), roundIn(2, same)).stop_reason, 'nothing_new')
  assert.equal(round(prep(), roundIn(2, { ...same, blocked: 'b' })).stop_reason, 'blocked')
  // all three clauses failing (new gap, new feedback id, a changed file) removes nothing_new, so n_reached is what is left
  const changed = prep(); edit(changed, 'portfolio-skeleton.md')
  assert.equal(round(changed, roundIn(2, { ...same, steps: [st(4, 'fail', 'k'), st(5, 'fail', 'z')], feedback: [{ id: 'f9', text: 'z' }], feedback_mode: 'panel' })).stop_reason, 'n_reached')
})

test('empty or blank criteria are refused: exit 1, an error object, nothing written', () => {
  for (const criteria of ['', '   ']) {
    const root = workspace()
    const r = roundCli(root, roundIn(1, { steps: [st(1, 'pass'), { step: 2, criteria, verdict: 'fail', by: 'judge' }] }))
    assert.equal(r.status, 1)
    assert.match(JSON.parse(r.stdout).error, /steps\[1\].*criteria/)
    assert.ok(noRounds(root))
  }
})

test('round input is validated: step range, verdict, by, round, n, feedback; nothing is written', () => {
  const bad = [
    roundIn(1, { steps: [st(0, 'pass')] }), roundIn(1, { steps: [st(8, 'pass')] }), roundIn(1, { steps: [st(1, 'maybe')] }),
    roundIn(1, { steps: [st(1, 'pass', 'c', '')] }), roundIn(0), roundIn(1.5), roundIn(1, { n: 0 }), roundIn(1, { feedback: [{ id: 'a' }] }),
    roundIn(1, { steps: 'x' }),
  ]
  for (const input of bad) {
    const root = workspace()
    assert.throws(() => round(root, input), undefined, JSON.stringify(input))
    assert.ok(noRounds(root))
  }
})

// A refused round: exit 1, a plain error naming the rule, and snapshot/rounds/ exactly as it was before the call.
const roundsDir = root => (existsSync(join(root, 'snapshot/rounds')) ? readdirSync(join(root, 'snapshot/rounds')).sort() : null)
const refused = (root, input, message) => {
  const before = roundsDir(root)
  const r = roundCli(root, input)
  assert.equal(r.status, 1, r.stdout)
  const { error, ...rest } = JSON.parse(r.stdout)
  assert.match(error, message)
  assert.doesNotMatch(error, /is not a function|undefined/)
  assert.deepEqual(rest, {}, 'no summary: stop_reason is not recorded')
  assert.deepEqual(roundsDir(root), before)
}
const prevFile = (root, content) => {
  mkdirSync(join(root, 'snapshot/rounds'), { recursive: true })
  writeFileSync(join(root, 'snapshot/rounds/round-1.json'), typeof content === 'string' ? content : JSON.stringify(content))
}

test('a steps list that is not exactly steps 1-7 once each is refused: empty, partial, step 3 twice', () => {
  const seven = /exactly seven.*steps 1-7/
  refused(workspace(), roundIn(1, { raw: true, steps: [] }), seven)
  refused(workspace(), roundIn(1, { raw: true, steps: [st(1, 'pass'), st(4, 'fail')] }), seven)
  refused(workspace(), roundIn(1, { raw: true, steps: [1, 2, 3, 3, 5, 6, 7].map(k => st(k, 'pass')) }), seven)
  refused(workspace(), roundIn(1, { raw: true, steps: [1, 2, 3, 4, 5, 6, 7, 7].map(k => st(k, 'pass')) }), seven)
})

test('round N>1 with no round-(N-1).json is refused and writes nothing', () => {
  const root = workspace()
  refused(root, roundIn(3, { n: 9 }), /round-2\.json.*missing/)
  round(root, roundIn(1, { n: 9 }))
  refused(root, roundIn(3, { n: 9 }), /round-2\.json.*missing/)
})

test('an existing round-N.json is never overwritten: refused, the file byte-identical', () => {
  const root = workspace()
  round(root, roundIn(1)); round(root, roundIn(2))
  for (const r of [1, 2]) {
    const before = readFileSync(join(root, `snapshot/rounds/round-${r}.json`))
    refused(root, roundIn(r, { steps: [st(2, 'fail', 'else')] }), /round-\d\.json already exists.*never overwrite/)
    assert.ok(readFileSync(join(root, `snapshot/rounds/round-${r}.json`)).equals(before))
  }
})

test('a previous record of the wrong shape is refused as malformed, never read as an empty round', () => {
  const cases = [
    [{}, /field round/], [[1, 2], /must be a JSON object/], ['null', /must be a JSON object/], ['{not json', /cannot be read as JSON/],
    [{ gate: { gaps: 'oops' }, feedback: 7 }, /field round/],
    [{ round: 1, n: 3, steps: [], gate: { gaps: 'oops' }, feedback: 7 }, /gate\.gaps/],
    [{ round: 1, n: 3, steps: [], gate: { gaps: [] }, feedback: 7 }, /feedback/],
    [{ round: 1, n: 3, steps: [], gate: { gaps: [] }, feedback: [{ text: 'no id' }] }, /feedback/],
    [{ round: 1, n: 3, steps: 'x', gate: { gaps: [] }, feedback: [] }, /steps/],
    [{ round: 1, n: 3, steps: [], gate: [], feedback: [] }, /gate/],
    [{ round: 1, n: 'three', steps: [], gate: { gaps: [] }, feedback: [] }, /field n/],
  ]
  for (const [content, why] of cases) {
    const root = workspace()
    prevFile(root, content)
    const before = readFileSync(join(root, 'snapshot/rounds/round-1.json'))
    refused(root, roundIn(2), new RegExp(`previous record malformed: snapshot/rounds/round-1\\.json .*${why.source}`))
    assert.ok(readFileSync(join(root, 'snapshot/rounds/round-1.json')).equals(before))
  }
})

test('n must equal the previous record n, and round may not pass n', () => {
  const root = workspace()
  round(root, roundIn(1, { n: 3 }))
  refused(root, roundIn(2, { n: 4 }), /n 4 differs from n 3 in snapshot\/rounds\/round-1\.json/)
  refused(root, roundIn(2, { n: 2 }), /n 2 differs from n 3/)
  refused(workspace(), roundIn(3, { n: 2 }), /round 3 is past n 2/)
  const late = workspace()
  round(late, roundIn(1, { n: 1 }))
  refused(late, roundIn(2, { n: 1 }), /round 2 is past n 1/)
  // a finished loop (round n recorded): the next round opens a new loop with its own n
  assert.equal(round(late, roundIn(2, { n: 3 })).round, 2)
  refused(late, roundIn(3, { n: 4 }), /n 4 differs from n 3/)   // inside the new loop n is fixed again
})

test('a valid input with a valid predecessor still writes the record and gives the same stop_reason', () => {
  const root = workspace()
  round(root, roundIn(1, { n: 2 }))
  afterRound(root, 1); edit(root, 'portfolio-skeleton.md')
  const r = round(root, roundIn(2, { n: 2, steps: [st(4, 'fail'), st(6, 'fail')], feedback: [{ id: 'f9', text: 'z' }], feedback_mode: 'panel' }))
  assert.deepEqual([r.stop_reason, r.continue, r.rounds], ['n_reached', false, 2])
  assert.equal(recOf(root, 2).steps.length, 7)
})

test('feedback is recorded as {mode, ids}: the mode the input names, ids in input order', () => {
  for (const mode of ['panel', 'single-context']) {
    const root = workspace()
    round(root, roundIn(1, { feedback: [{ id: 'f2', text: 'y' }, { id: 'f1', text: 'x' }], feedback_mode: mode }))
    assert.deepEqual(recOf(root, 1).feedback, { mode, ids: ['f2', 'f1'] })
  }
})

test('empty feedback is recorded as {mode: null, ids: []}, with feedback_mode absent or null', () => {
  for (const o of [{}, { feedback_mode: null }, { feedback: undefined }]) {
    const root = workspace()
    round(root, roundIn(1, o))
    assert.deepEqual(recOf(root, 1).feedback, { mode: null, ids: [] })
  }
})

test('feedback without a valid feedback_mode is refused naming it, and no file is written', () => {
  const fb = [{ id: 'f1', text: 'x' }]
  for (const o of [{ feedback: fb }, { feedback: fb, feedback_mode: 'x' }, { feedback: fb, feedback_mode: '' }, { feedback: fb, feedback_mode: null }, { feedback: [], feedback_mode: 'x' }]) {
    const root = workspace()
    assert.throws(() => round(root, roundIn(1, o)), /feedback_mode/, JSON.stringify(o))
    assert.ok(noRounds(root))
  }
})

test('round 2 reads round 1 the same whether it holds {mode, ids} or the legacy [{id, text}] array', () => {
  const run = legacy => {
    const root = workspace()
    round(root, roundIn(1, { feedback: [{ id: 'f1', text: 'x' }, { id: 'f2', text: 'y' }], feedback_mode: 'panel', n: 9 }))
    if (legacy) writeFileSync(join(root, 'snapshot/rounds/round-1.json'), JSON.stringify({ ...recOf(root, 1), feedback: [{ id: 'f1', text: 'x' }, { id: 'f2', text: 'y' }] }))
    afterRound(root, 1)
    round(root, roundIn(2, { feedback: [{ id: 'f2', text: 'y' }, { id: 'f9', text: 'z' }], feedback_mode: 'panel', n: 9 }))
    return recOf(root, 2)
  }
  const [obj, old] = [run(false), run(true)]
  assert.deepEqual(obj.started_from.feedback, ['f1', 'f2'])
  assert.deepEqual(old.started_from.feedback, obj.started_from.feedback)
  assert.equal(obj.gate.clauses.no_new_feedback, false)
  assert.deepEqual(old.gate.clauses, obj.gate.clauses)
})

test('round CLI: stdin and a file inside the workspace both work; an outside path and a missing --input are errors', () => {
  const root = workspace()
  const r = roundCli(root, roundIn(1))
  assert.equal(r.status, 0)
  assert.deepEqual(JSON.parse(r.stdout), { round: 1, rounds: 1, stop_reason: null, continue: true, gaps: ['s4/기준 4'], record_dir: 'snapshot/rounds/round-01' })
  assert.ok(existsSync(join(root, 'snapshot/rounds/round-1.json')))
  writeFileSync(join(root, 'in.json'), JSON.stringify(roundIn(2)))
  const f = roundCli(root, null, '--input', 'in.json')
  assert.equal(f.status, 0)
  assert.equal(JSON.parse(f.stdout).rounds, 2)
  for (const a of [['--input', '../x.json'], ['--input', join(root, 'in.json')], []]) {
    const e = spawnSync(process.execPath, [MANAGE, 'round', ...a], { cwd: root, input: '', encoding: 'utf8' })
    assert.equal(e.status, 1, a.join(' '))
    assert.ok(JSON.parse(e.stdout).error)
  }
})

test('round --read prints every recorded round from the files alone: verdicts, gate, changed, stop_reason, feedback', () => {
  const root = workspace()
  const empty = spawnSync(process.execPath, [MANAGE, 'round', '--read'], { cwd: root, encoding: 'utf8' })
  assert.equal(empty.status, 0, empty.stdout)
  assert.deepEqual(JSON.parse(empty.stdout), { rounds: 0, last: null, items: [] })
  round(root, roundIn(1, { n: 2, feedback: [{ id: 'f1', text: 'x' }], feedback_mode: 'panel' })); afterRound(root, 1)
  round(root, roundIn(2, { n: 2, steps: [st(4, 'fail'), st(6, 'fail')] }))
  const r = spawnSync(process.execPath, [MANAGE, 'round', '--read'], { cwd: root, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout)
  const out = JSON.parse(r.stdout)
  assert.equal(out.rounds, 2)
  assert.deepEqual(out.last, { round: 2, stop_reason: 'nothing_new', continue: false })
  assert.deepEqual(out.items.map(i => i.round), [1, 2])
  const two = recOf(root, 2)
  assert.deepEqual(out.items[1], { round: 2, n: 2, verdict: two.gate.verdict, gaps: two.gate.gaps, diff: two.gate.diff, clauses: two.gate.clauses, changed: two.changed, stop_reason: 'nothing_new', continue: false, feedback: two.feedback })
  assert.deepEqual(out.items[0].feedback, { mode: 'panel', ids: ['f1'] })
})

test('rounds counts the round-*.json files and the shared fixture is left alone', () => {
  const root = workspace()
  round(root, roundIn(1)); round(root, roundIn(2))
  assert.equal(round(root, roundIn(3)).rounds, 3)
  assert.deepEqual(readdirSync(join(root, 'snapshot/rounds')).sort(), ['chapters-1.json', 'chapters-2.json', 'chapters-3.json', 'chapters-4.json', 'end-1.json', 'end-2.json', 'end-3.json', 'round-01', 'round-02', 'round-03', 'round-1.json', 'round-2.json', 'round-3.json', 'whole-1.json', 'whole-2.json', 'whole-3.json', 'whole-4.json'])
  assert.ok(!existsSync(join(WORKSPACE, 'snapshot/rounds')))
})

// ── containment follows symlinks: a link inside the workspace that points out is outside ──
const outsideDir = () => { const d = mkdtempSync(join(tmpdir(), 'manage-out-')); copies.push(d); return d }
const manageCli = (script, root, ...a) => spawnSync(process.execPath, [script, ...a], { cwd: root, input: '', encoding: 'utf8' })

test('symlink: round --input and settle --findings through a link to an outside file are refused, the outside file is not read', () => {
  const root = workspace()
  const out = outsideDir()
  writeFileSync(join(out, 'in.json'), JSON.stringify(roundIn(1)))
  writeFileSync(join(out, 'findings.json'), JSON.stringify([F_OTHER]))
  symlinkSync(join(out, 'in.json'), join(root, 'in.json'))
  symlinkSync(join(out, 'findings.json'), join(root, 'findings.json'))
  const r = manageCli(MANAGE, root, 'round', '--input', 'in.json')
  assert.equal(r.status, 1)
  assert.match(JSON.parse(r.stdout).error, /must be a path inside the workspace root/)
  assert.ok(!existsSync(join(root, 'snapshot/rounds/round-1.json')), 'the outside file was read and acted on')
  const s = manageCli(MANAGE, root, 'settle', '--findings', 'findings.json')
  assert.equal(s.status, 1)
  assert.match(JSON.parse(s.stdout).error, /must be a path inside the workspace root/)
  assert.ok(!s.stdout.includes(F_OTHER.id), 'the outside file was read')
})

test('symlink: a link to an outside directory inside the path is refused too', () => {
  const root = workspace()
  const out = outsideDir()
  writeFileSync(join(out, 'in.json'), JSON.stringify(roundIn(1)))
  symlinkSync(out, join(root, 'docs-link'))
  const r = manageCli(MANAGE, root, 'round', '--input', 'docs-link/in.json')
  assert.equal(r.status, 1)
  assert.match(JSON.parse(r.stdout).error, /must be a path inside the workspace root/)
})

test('symlink: snapshot/rounds linked out writes nothing outside; a snapshot dir linked out does the same', () => {
  const root = workspace()
  const out = outsideDir()
  rmSync(join(root, 'snapshot/rounds'), { recursive: true })
  symlinkSync(out, join(root, 'snapshot/rounds'))
  assert.throws(() => round(root, roundIn(1)), /must be a path inside the workspace root/)
  const r = roundCli(root, roundIn(1))
  assert.equal(r.status, 1)
  assert.match(JSON.parse(r.stdout).error, /must be a path inside the workspace root/)
  assert.deepEqual(readdirSync(out), [])

  const root2 = workspace()
  const out2 = outsideDir()
  rmSync(join(root2, 'snapshot/skeleton'), { recursive: true })
  symlinkSync(out2, join(root2, 'snapshot/skeleton'))
  assert.throws(() => snapshot(root2, { kind: 'skeleton', level: 'patch', note: 'x' }), /must be a path inside the workspace root/)
  assert.deepEqual(readdirSync(out2), [])
  rmSync(join(root2, 'snapshot/deck'), { recursive: true })
  symlinkSync(out2, join(root2, 'snapshot/deck'))
  assert.throws(() => snapshot(root2, { kind: 'deck', level: 'patch', note: 'x' }), /must be a path inside the workspace root/)
  assert.deepEqual(readdirSync(out2), [])
})

test('symlink: a dangling link in the round-file position is refused', () => {
  const root = workspace()
  const out = outsideDir()
  mkdirSync(join(root, 'snapshot/rounds'), { recursive: true })
  symlinkSync(join(out, 'gone.json'), join(root, 'snapshot/rounds/round-1.json'))
  assert.throws(() => round(root, roundIn(1)), /must be a path inside the workspace root/)
  assert.deepEqual(readdirSync(out), [])
})

test('symlink: run through a link to the script from a cwd reached by a link, it still prints and accepts in-workspace paths', () => {
  const root = workspace()
  const holder = outsideDir()
  const scriptLink = join(holder, 'manage-link.mjs')
  symlinkSync(MANAGE, scriptLink)
  const wsLink = join(holder, 'ws-link')
  symlinkSync(root, wsLink)
  const l = manageCli(scriptLink, wsLink, 'layout')
  assert.equal(l.status, 0)
  assert.deepEqual(JSON.parse(l.stdout).missing, [])
  writeFileSync(join(root, 'in.json'), JSON.stringify(roundIn(1)))
  writeFileSync(join(root, 'findings.json'), JSON.stringify([F_OTHER]))
  const r = manageCli(scriptLink, wsLink, 'round', '--input', 'in.json')
  assert.equal(r.status, 0)
  assert.equal(JSON.parse(r.stdout).round, 1)
  assert.ok(existsSync(join(root, 'snapshot/rounds/round-1.json')))
  const s = manageCli(scriptLink, wsLink, 'settle', '--findings', 'findings.json')
  assert.equal(s.status, 0)
  assert.deepEqual(JSON.parse(s.stdout).kept, [F_OTHER])
  // a link that stays inside the workspace is fine
  writeFileSync(join(root, 'in2.json'), JSON.stringify(roundIn(2)))
  symlinkSync(join(root, 'in2.json'), join(root, 'in-link.json'))
  assert.equal(manageCli(MANAGE, wsLink, 'round', '--input', 'in-link.json').status, 0)
})

// card 141: sync, verify-build, layout's optional folders and conflict copies, snapshot --kind resume
const SLOT_SKEL = '# 가상\nversion: v1.0.0\n\n## 2쪽 · `@s2` · 문제\ntitle: 검색이 느렸다\ntext1:\n  - 응답 2.1초\n  - 원인은 인덱스 [1]{sup}\nnotes: 말할 것\npic1: assets/s2.svg\n\n## 3쪽 · `@s3` · 결과\ntitle: 응답 340ms\n\n## 4쪽 · `@s4` · 알림\ntitle: 알림 배치\n'
const SLOT_DECK = '---\ntemplate: template.pptx\n---\n\n## @s2 2쪽\ntitle: 검색이 느렸다\ntext1:\n  - 응답 2.1초\n  - 원인은 [옛 문구]{sup}\npic1: assets/s2.svg\n\n## @s3 3쪽\ntitle: 응답 **340ms**\n'

function zipOf(entries) {
  const parts = []; const central = []; let off = 0
  for (const [name, data] of Object.entries(entries)) {
    const raw = deflateRawSync(Buffer.from(data)); const nm = Buffer.from(name)
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(raw.length, 18); lh.writeUInt16LE(nm.length, 26)
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(raw.length, 20); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42)
    parts.push(lh, nm, raw); central.push(ch, nm); off += 30 + nm.length + raw.length
  }
  const cd = Buffer.concat(central); const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16)
  return Buffer.concat([...parts, cd, end])
}
// a run with spaces is written `<a:t xml:space="preserve">`, read like any other
const slideXml = (...t) => `<p:sld>${t.map((x, i) => (i % 2 ? `<a:t xml:space="preserve">${x}</a:t>` : `<a:t>${x}</a:t>`)).join('')}</p:sld>`

function slotWs() {
  const root = mkdtempSync(join(tmpdir(), 'manage-slot-')); copies.push(root)
  writeFileSync(join(root, 'portfolio-skeleton.md'), SLOT_SKEL)
  writeFileSync(join(root, 'portfolio-deck.mdx'), SLOT_DECK)
  return root
}

test('sync reports each skeleton slot missing or different, ignoring markup, and writes only with the flag', () => {
  const root = slotWs()
  const r = sync(root)
  assert.deepEqual(r.different.map(d => `${d.slide}.${d.key}`), ['s2 2쪽.text1'])
  assert.deepEqual(r.missing, [])
  assert.deepEqual(r.slide_missing, ['s4 4쪽'])
  assert.equal(r.written, false)
  assert.equal(readFileSync(join(root, 'portfolio-deck.mdx'), 'utf8'), SLOT_DECK, 'a report writes nothing')
  writeFileSync(join(root, 'portfolio-skeleton.md'), SLOT_SKEL.replace('title: 응답 340ms', 'title: 응답 340ms\nsubtitle: 한 줄'))
  const w = sync(root, { write: true })
  assert.deepEqual(w.missing.map(m => m.key), ['subtitle'])
  assert.equal(w.written, true)
  const deck = readFileSync(join(root, 'portfolio-deck.mdx'), 'utf8')
  assert.match(deck, /text1:\n  - 응답 2\.1초\n  - 원인은 \[옛 문구\]\{sup\}\npic1: assets\/s2\.svg/, 'a different slot is not overwritten')
  assert.match(deck, /title: 응답 \*\*340ms\*\*\nsubtitle: 한 줄/)
  assert.ok(!deck.includes('@s4'), 'a missing slide is never created')
  assert.deepEqual([sync(root).missing, sync(root).different.map(d => d.key)], [[], ['text1']])
})

test('sync names a deck slot the skeleton dropped and leaves it in place', () => {
  const root = slotWs()
  writeFileSync(join(root, 'portfolio-deck.mdx'), SLOT_DECK.replace('title: 응답 **340ms**', 'title: 응답 **340ms**\ntext2: 지운 줄'))
  const r = sync(root, { write: true })
  assert.deepEqual(r.deck_only, [{ slide: 's3 3쪽', key: 'text2', deck: '지운 줄' }])
  assert.match(readFileSync(join(root, 'portfolio-deck.mdx'), 'utf8'), /text2: 지운 줄/, 'never removed')
})

test('sync reads a table skeleton: slots named in backticks, several slots per row, pages sharing an archetype', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-table-'))
  const skel = ['# 가상 skeleton', '', '## 6쪽 · `@s12` · 문제와 해결(1/2)', '', '| 슬롯 | 내용 |', '|---|---|',
    '| 제목 `text4` | 문제와 해결(1/2) 느린 검색 |', '| 문제 `text9` | · 응답이 느렸다.<br>· 원인은 인덱스였다. |',
    '| 캡션 `text11`·`text12` | <!-- [ 전 ] --> · [ 후 ] |', '| 그림 `pic1` | `assets/a.svg` |', '| 노트 | 쓰지 않는다 |', '',
    '## 7쪽 · `@s12` · 문제와 해결(2/2)', '', '| `text4` | 문제와 해결(2/2) 캐시 |', '',
    '## 2쪽 · `@s2` · 목차', '', '| 칸 | 번호 | 쪽 |', '|---|---|---|', '| `text3`·`text2` | 01. 검색 | 3 |', ''].join('\n')
  const deck = ['---', 'template: t.pptx', '---', '## @s12 6쪽', 'text4: 문제와 해결(1/2) 느린 검색', 'text9:', '  - 응답이 느렸다.',
    '  - 원인은 인덱스였다.', 'text12: \\[ 후 \\]', 'pic1: assets/a.svg', '', '## @s12 7쪽', 'text4: 옛 제목', '', '## @s2 2쪽', 'text3: 01. 검색', 'text2: 3', ''].join('\n')
  writeFileSync(join(root, 'portfolio-skeleton.md'), skel)
  writeFileSync(join(root, 'portfolio-deck.mdx'), deck)
  const r = sync(root)
  assert.deepEqual(r.missing, [])
  assert.deepEqual(r.different.map(d => `${d.slide}.${d.key}`), ['s12 7쪽.text4'])
  assert.deepEqual(r.slide_missing, [])
})

test('claims: dates and a unit-like first syllable are not figures; a unit followed by a particle is', () => {
  assert.deepEqual(figs('2024-02, 배치가 돌았다. 09:30 기준. 3 대응팀'), [])
  assert.deepEqual(figs('응답이 3배가 됐다, 37건 → 1건, 2 건이 남았다'), ['3배', '37건', '1건', '2건'])
})

test('claims: a number the cited item states outside its results (a team size) is listed in_text, not a problem', () => {
  const root = claimsWorkspace()
  const items = readMaterial(root)
  const id = [...items.keys()][0]
  items.get(id).text += '\n- 백엔드 3명 중 1명으로 참여했다.\n'
  const r = claims(`## 1 검색\n글감: ${id}\n백엔드 3명 중 1명으로 820ms를 210ms로 줄였다.\n`, items)
  assert.deepEqual(r.problems, [])
  assert.deepEqual(r.listed.in_text.map(x => x.text.split(' ')[0]), ['3명', '1명'])
})

test('compare: a figure that had no ground before is not lost ground when only its sentence changes', () => {
  const before = { problems: [{ page: 3, kind: 'unsupported', text: '40% — 처리를 40% 줄였다.' }] }
  const after = { problems: [{ page: 4, kind: 'unsupported', text: '40% — 처리 시간을 40% 줄였습니다.' },
    { page: 5, kind: 'unsupported', text: '40% — 다시 40%' }] }
  const r = compare({ a: 5 }, { a: 5 }, before, after)
  assert.equal(r.lost_ground.length, 1, 'the same figure failing in one more place is new')
  assert.equal(compare({ a: 5 }, { a: 5 }, before, { problems: [after.problems[0]] }).verdict, 'same')
})

test('sync: a table and a nested list inside a slot are carried whole; a line split in two is different', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-nest-'))
  const skel = ['# s', '', '## 2쪽 · `@s2` · 결과', 'table1:', '  | 지표 | 이전 | 이후 |', '  | p95 | 2.4초 | 0.6초 |',
    'text1:', '  - 강점', '    - 근거 한 줄', 'text2: 한 줄 / 두 줄', ''].join('\n')
  writeFileSync(join(root, 'portfolio-skeleton.md'), skel)
  writeFileSync(join(root, 'portfolio-deck.mdx'), '---\ntemplate: t.pptx\n---\n## @s2 2쪽\ntext2: 한 줄 두 줄\n')
  const r = sync(root, { write: true })
  assert.deepEqual(r.missing.map(m => m.key), ['table1', 'text1'])
  assert.deepEqual(r.different.map(d => d.key), ['text2'])
  const deck = readFileSync(join(root, 'portfolio-deck.mdx'), 'utf8')
  assert.match(deck, /table1:\n {2}\| 지표 \| 이전 \| 이후 \|\n {2}\| p95 \| 2\.4초 \| 0\.6초 \|/)
  assert.match(deck, /text1:\n {2}- 강점\n {4}- 근거 한 줄/)
  assert.match(deck, /text2: 한 줄 두 줄\n/)   // a different slot is reported, never overwritten (card 192)
  assert.deepEqual([sync(root).missing, sync(root).different.map(d => d.key)], [[], ['text2']])
})

test('sync --write leaves a different slot (table, <br>) byte-identical and fills the missing one', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-keep-'))
  writeFileSync(join(root, 'portfolio-skeleton.md'), ['# s', '', '## 2쪽 · `@s2` · 결과', 'text1: 가 / 나', 'text2: 다', ''].join('\n'))
  const kept = 'text1:\n  | a | b |<br>x\n'
  const deck = `---\ntemplate: t.pptx\n---\n## @s2 2쪽\n${kept}`
  writeFileSync(join(root, 'portfolio-deck.mdx'), deck)
  const r = sync(root, { write: true })
  assert.deepEqual([r.missing.map(m => m.key), r.different.map(d => d.key)], [['text2'], ['text1']])
  assert.equal(readFileSync(join(root, 'portfolio-deck.mdx'), 'utf8'), deck + 'text2: 다\n')
  assert.match(r.next, /different slots not written/)
  writeFileSync(join(root, 'portfolio-deck.mdx'), deck + 'text2: 다\n')
  writeFileSync(join(root, 'portfolio-skeleton.md'), ['# s', '', '## 2쪽 · `@s2` · 결과', 'text2: 다', ''].join('\n'))
  assert.equal(sync(root).next, undefined)   // nothing different: no hint
})

test('claims: a range carries its unit to both numbers (30 → 50초, 4~6개)', () => {
  assert.deepEqual(figs('30 → 50초, 4~6개, 1.8초 → 0.4초'), ['30초', '50초', '4개', '6개', '1.8초', '0.4초'])
})

test('verify-build: skeleton slot text, footnote marks and picture files against the built pptx', () => {
  const root = slotWs()
  assert.throws(() => verifyBuild(root), /build first/)
  mkdirSync(join(root, 'build'))
  writeFileSync(join(root, 'build', 'deck.pptx'), zipOf({
    'ppt/slides/slide1.xml': slideXml('검색이', ' 느렸다', '응답 2.1초', '원인은 인덱스 [1]'),
    'ppt/slides/slide2.xml': slideXml('응답 340ms', '알림 배치'), 'ppt/presentation.xml': '<x/>' }))
  const r = verifyBuild(root)
  assert.equal(r.checked, 5)
  assert.deepEqual(r.absent, [])
  assert.deepEqual(r.footnotes_absent, ['옛 문구'])
  assert.deepEqual(r.assets_absent, ['assets/s2.svg'])
  assert.equal(r.ok, false)
  mkdirSync(join(root, 'assets')); writeFileSync(join(root, 'assets', 's2.svg'), '<svg/>')
  writeFileSync(join(root, 'portfolio-deck.mdx'), SLOT_DECK.replace('[옛 문구]{sup}', '[1]{sup}'))
  assert.equal(verifyBuild(root).ok, true)
  writeFileSync(join(root, 'build', 'deck.pptx'), zipOf({ 'ppt/slides/slide1.xml': slideXml('검색이 느렸다') }))
  const bad = verifyBuild(root)
  assert.deepEqual(bad.absent.map(a => `${a.slide}.${a.key}`), ['s2 2쪽.text1', 's2 2쪽.text1', 's3 3쪽.title', 's4 4쪽.title'])
  assert.equal(bad.ok, false)
})

test('a pic slot is never compared as text: skeleton prose, deck image path -> no absent, missing or different', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-pic-')); copies.push(root)
  writeFileSync(join(root, 'portfolio-skeleton.md'), 'version: v1.0.0\n\n## 1쪽 · 표지 @s1\ntext1: 이름\npic1: 새로 그림: 구조도\n')
  writeFileSync(join(root, 'portfolio-deck.mdx'), '---\ntemplate: t.pptx\n---\n\n## @s1 1쪽\ntext1: 이름\npic1: assets/x.svg\n')
  mkdirSync(join(root, 'assets')); writeFileSync(join(root, 'assets', 'x.svg'), '<svg/>')
  mkdirSync(join(root, 'build'))
  writeFileSync(join(root, 'build', 'deck.pptx'), zipOf({ 'ppt/slides/slide1.xml': slideXml('이름') }))
  const v = verifyBuild(root)
  assert.deepEqual([v.checked, v.absent], [1, []])
  const s = sync(root)
  assert.deepEqual([s.missing, s.different], [[], []])
  writeFileSync(join(root, 'portfolio-deck.mdx'), '---\ntemplate: t.pptx\n---\n\n## @s1 1쪽\ntext1: 이름\n')
  assert.deepEqual(verifyBuild(root).absent.map(a => a.key), ['pic1'])
  assert.deepEqual(sync(root).missing.map(m => m.key), ['pic1'])
})

test('card 196: pic slots written as a table row (and a `pic1`~`pic3` range) are checked for presence', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-picrow-')); copies.push(root)
  writeFileSync(join(root, 'portfolio-skeleton.md'), 'version: v1.0.0\n\n## 1쪽 · 문제 @s1\n\n| 슬롯 | 내용 |\n|---|---|\n| 제목 `text1` | 이름 |\n| 그림 `pic1`·`pic2` | `assets/a.svg` · `assets/b.svg` |\n| 그림 `pic3`~`pic5` | `assets/c.svg` |\n')
  assert.deepEqual(slotsOf(readFileSync(join(root, 'portfolio-skeleton.md'), 'utf8')).get('s1 1쪽').order, ['text1', 'pic1', 'pic2', 'pic3', 'pic5', 'pic4'])
  const deck = k => writeFileSync(join(root, 'portfolio-deck.mdx'), `---\ntemplate: t.pptx\n---\n\n## @s1 1쪽\ntext1: 이름\n${k}`)
  deck('pic1: assets/a.svg\npic2: !drop\npic3: assets/c.svg\npic4: assets/c.svg\npic5: assets/c.svg\n')
  mkdirSync(join(root, 'assets'))
  for (const f of ['a', 'c']) writeFileSync(join(root, 'assets', `${f}.svg`), '<svg/>')
  mkdirSync(join(root, 'build'))
  writeFileSync(join(root, 'build', 'deck.pptx'), zipOf({ 'ppt/slides/slide1.xml': slideXml('이름') }))
  assert.deepEqual(verifyBuild(root).absent, [])
  assert.deepEqual(sync(root).missing, [])
  deck('pic1: assets/a.svg\npic3: assets/c.svg\npic4: assets/c.svg\npic5: assets/c.svg\n')
  assert.deepEqual(verifyBuild(root).absent.map(a => a.key), ['pic2'])
  assert.deepEqual(sync(root).missing.map(m => m.key), ['pic2'])
})

test('card 196: verify-build does not judge pic slots of a slide the deck keys differently (heading without 쪽)', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-picnokey-')); copies.push(root)
  writeFileSync(join(root, 'portfolio-skeleton.md'), 'version: v1.0.0\n\n## 6쪽 · 문제 @s1\n\n| 슬롯 | 내용 |\n|---|---|\n| 제목 `text1` | 이름 |\n| 그림 `pic1`·`pic2` | `assets/a.svg` · `assets/b.svg` |\n')
  writeFileSync(join(root, 'portfolio-deck.mdx'), '---\ntemplate: t.pptx\n---\n\n## @s1\ntext1: 이름\n')
  mkdirSync(join(root, 'build'))
  writeFileSync(join(root, 'build', 'deck.pptx'), zipOf({ 'ppt/slides/slide1.xml': slideXml('이름') }))
  assert.deepEqual(verifyBuild(root).absent, [])
})

test('card 196: whole-review reads 12쪽과 23쪽 / 와 / 및 as two pages; a word starting with 과 is not a page', () => {
  const root = bare()
  wholeReview(root, { round: 1, target: 'skeleton', mode: 'subagent', findings: 'R1 12쪽과 23쪽 겹침\nR2 3쪽 및 5쪽\nR3 7쪽와 9쪽 반복\nR4 4쪽 과도한 설명' })
  const f = JSON.parse(readFileSync(join(root, 'snapshot/rounds/whole-1.json'), 'utf8')).skeleton.findings
  assert.deepEqual(f.map(x => x.pages), [[[12, 12], [23, 23]], [[3, 3], [5, 5]], [[7, 7], [9, 9]], [4, 4]])
})

test('card 198: an open [확인 필요] in the skeleton slot the deck fills is listed by claims and verify-build, not a gate', () => {
  const sk = '## 9쪽 · 성과 @s9\n\n| 슬롯 | 내용 |\n|---|---|\n| 결과 `text3` | 대조했습니다. [확인 필요: 둘째 결함] |\n| 요약 `text2` | 확인했습니다. |\n'
  const dk = '---\ntemplate: t.pptx\n---\n\n## @s9 9쪽\ntext3: 대조했습니다. 둘째 결함도 고쳤습니다.\ntext2: 확인했습니다.\n'
  const r = openUnconfirmed(sk, dk)
  assert.deepEqual(r.map(x => [x.slide, x.key, x.marker]), [['s9 9쪽', 'text3', '[확인 필요: 둘째 결함]']])
  assert.deepEqual(openUnconfirmed(sk, '---\ntemplate: t.pptx\n---\n\n## @s9 9쪽\ntext2: 확인했습니다.\n'), [])
  const root = mkdtempSync(join(tmpdir(), 'manage-open-')); copies.push(root)
  writeFileSync(join(root, 'portfolio-skeleton.md'), `version: v1.0.0\n\n${sk}`)
  writeFileSync(join(root, 'portfolio-deck.mdx'), dk)
  mkdirSync(join(root, 'build'))
  writeFileSync(join(root, 'build', 'deck.pptx'), zipOf({ 'ppt/slides/slide1.xml': slideXml('대조했습니다. 둘째 결함도 고쳤습니다.', '확인했습니다.') }))
  const v = verifyBuild(root)
  assert.equal(v.open_unconfirmed.length, 1)
  assert.equal(v.ok, true)
})

test('card 198: keep-render counts deck pages p-N.png only, not resume-p-N.png', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-render2-'))
  mkdirSync(join(root, 'build/pages'), { recursive: true })
  for (const f of ['p-01.png', 'p-02.png', 'resume-p-01.png', 'resume-p-02.png', 'p-01.txt']) writeFileSync(join(root, 'build/pages', f), 'x')
  const r = keepRender(root, 'v1.0.0')
  assert.equal(r.kept, 2)
  assert.ok(!existsSync(join(root, 'snapshot/render/deck-v1.0.0/pages/resume-p-01.png')))
})

test('verify-build: a slot the deck keeps or drops, and a caption moved into the picture, are not absent', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-vb-')); copies.push(root)
  writeFileSync(join(root, 'portfolio-skeleton.md'), 'version: v1.0.0\n\n## 1쪽 · 표지 @s1\ntext1: 이름\ntext2: 템플릿 라벨\ntext3: \\[ 그림 설명 \\]\ntext4: 빼는 칸\n')
  writeFileSync(join(root, 'portfolio-deck.mdx'), '---\ntemplate: t.pptx\ncaptions: into-picture\n---\n\n## @s1 1쪽\ntext1: 이름\ntext2: !keep\ntext4: !drop\n')
  mkdirSync(join(root, 'build'))
  writeFileSync(join(root, 'build', 'deck.pptx'), zipOf({ 'ppt/slides/slide1.xml': slideXml('이름') }))
  const r = verifyBuild(root)
  assert.deepEqual([r.checked, r.absent], [1, []])
})

test('verify-build: a dropped figure the skeleton asks for, and a page of pictures with every picture dropped, fail', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-vbf-')); copies.push(root)
  const cat = id => `## @${id} · 첨부\n\n| slot | type | template shows | capacity |\n|---|---|---|---|\n| \`text1\` | text | "a" | 12pt · ~7 chars/line |\n| \`pic1\` | picture | P | 1:1 frame |\n| \`pic2\` | picture | P | 1:1 frame |\n\n`
  writeFileSync(join(root, 'deck.catalog.md'), cat('s5') + cat('s6').replace(/\| `text1`.*\n/, '| `text1` | text | "a" | 12pt · ~7 chars/line |\n| `list1` | list | "a" | 12pt · ~7 chars/line |\n'))
  const fig = '| 그림 `pic1`·`pic2` | `[확인 필요: 그림 필요 — 구조]` · `[확인 필요: 그림 필요 — 흐름]` |\n'
  writeFileSync(join(root, 'portfolio-skeleton.md'), `version: v1.0.0\n\n## 1쪽 · @s5 첨부\n\n| 슬롯 | 내용 |\n|---|---|\n| 제목 \`text1\` | 이름 |\n${fig}\n## 2쪽 · @s6 본문\n\n| 슬롯 | 내용 |\n|---|---|\n| 제목 \`text1\` | 이름 |\n${fig}`)
  mkdirSync(join(root, 'build'))
  writeFileSync(join(root, 'build', 'deck.pptx'), zipOf({ 'ppt/slides/slide1.xml': slideXml('이름', '이름') }))
  const run = deck => { writeFileSync(join(root, 'portfolio-deck.mdx'), `---\ntemplate: t.pptx\n---\n\n${deck}`); return verifyBuild(root) }
  const all = run('## @s5 1쪽\ntext1: 이름\npic1: !drop\npic2: !drop\n\n## @s6 2쪽\ntext1: 이름\npic1: !drop\n')
  assert.deepEqual(all.figures_dropped, [{ slide: 's5 1쪽', key: 'pic1' }, { slide: 's5 1쪽', key: 'pic2' }, { slide: 's6 2쪽', key: 'pic1' }])
  assert.deepEqual(all.figure_led_empty, [{ slide: 's5 1쪽', pics: ['pic1', 'pic2'] }])   // s6 holds a list: not figure-led
  assert.equal(all.ok, false)
  const kept = run('## @s5 1쪽\ntext1: 이름\npic1: a.svg\npic2: b.svg\n\n## @s6 2쪽\ntext1: 이름\n')
  assert.deepEqual([kept.figures_dropped, kept.figure_led_empty], [[], []])
  const part = run('## @s5 1쪽\ntext1: 이름\npic1: a.svg\npic2: !drop\n\n## @s6 2쪽\ntext1: 이름\n')
  assert.deepEqual([part.figures_dropped.length, part.figure_led_empty.length], [1, 0])
  // `!drop # why` is a drop; a catalog pic slot the deck never mentions counts as dropped on a figure-led page
  const note = run('## @s5 1쪽\ntext1: 이름\npic1: !drop # 나중에\npic2: !drop # 나중에\n\n## @s6 2쪽\ntext1: 이름\n')
  assert.deepEqual([note.figures_dropped.length, note.figure_led_empty.length], [2, 1])
  // an omitted slot keeps the template's content: not a drop
  const omitted = run('## @s5 1쪽\ntext1: 이름\n\n## @s6 2쪽\ntext1: 이름\n')
  assert.deepEqual([omitted.figures_dropped.length, omitted.figure_led_empty.length], [0, 0])
  // `그림 필요 없음` and a non-picture slot naming a figure are not a needed figure
  writeFileSync(join(root, 'portfolio-skeleton.md'), `version: v1.0.0\n\n## 1쪽 · @s5 첨부\n\n| 슬롯 | 내용 |\n|---|---|\n| 제목 \`text1\` | 이름 |\n| 그림 \`pic1\`·\`pic2\` | \`[그림 필요 없음]\` · \`[그림 필요 없음]\` |\n`)
  assert.equal(run('## @s5 1쪽\ntext1: 이름\npic1: !drop\npic2: !drop\n').figures_dropped.length, 0)
})

test('layout: optional folders are present or absent, a stray deck conflict copy warns', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-opt-')); copies.push(root)
  mkdirSync(join(root, 'style')); mkdirSync(join(root, 'decisions'))
  let l = layout(root)
  assert.deepEqual(l.optional, { present: ['decisions', 'style'], absent: ['feedback', 'consensus', 'stable', 'scripts', 'docs/확인할-것.md'] })
  assert.ok(!l.missing.includes('style') && l.warnings === undefined)
  writeFileSync(join(root, 'portfolio-deck.conflict-2026.mdx'), '')
  writeFileSync(join(root, 'deck.conflict-x.mdx'), '')
  writeFileSync(join(root, 'portfolio-deck.mdx'), '')
  l = layout(root)
  assert.equal(l.warnings.length, 2)
  assert.match(l.warnings[0], /^deck\.conflict-x\.mdx: /)
})

test('snapshot --kind resume counts its own versions, apart from deck', () => {
  const root = workspace()
  writeFileSync(join(root, 'resume-skeleton.md'), '# 이력서\n')
  writeFileSync(join(root, 'resume-deck.mdx'), '---\n---\n')
  const a = snapshot(root, { kind: 'resume', level: 'patch', note: '첫 판', date: '2026-01-08' })
  assert.equal(a.to, 'v1.0.0')
  assert.deepEqual(readdirSync(join(root, 'snapshot/resume/resume-v1.0.0')).sort(), ['NOTES.md', 'assets', 'resume-deck.mdx', 'resume-skeleton.md'])
  assert.equal(snapshot(root, { kind: 'resume', level: 'minor', note: '둘째', date: '2026-01-09' }).to, 'v1.1.0')
  assert.equal(snapshot(root, { kind: 'deck', level: 'patch', note: 'x' }).to, 'v1.0.1', 'deck keeps its own count (fixture holds deck-v1.0.0)')
})

// ── the standard workspace: round record folder, stable baseline, style, questions (all names invented) ──
test('round writes snapshot/rounds/round-NN/ with every record file, copies what exists, never overwrites', () => {
  const root = workspace()
  mkdirSync(join(root, 'snapshot/rounds'), { recursive: true })
  writeFileSync(join(root, 'snapshot/rounds/feedback-1.md'), '# 피드백 원문\n')
  const r = round(root, roundIn(1))
  assert.equal(r.record_dir, 'snapshot/rounds/round-01')
  const dir = join(root, r.record_dir)
  assert.deepEqual(readdirSync(dir).sort(), ['compare.json', 'feedback-after.json', 'feedback-before.json', 'feedback.md', 'noah.md', 'overrides.md',
    'pattern-a.json', 'pattern-b.json', 'portfolio-skeleton.md', 'report.md'])
  assert.equal(readFileSync(join(dir, 'portfolio-skeleton.md'), 'utf8'), readFileSync(join(root, 'portfolio-skeleton.md'), 'utf8'))
  assert.equal(readFileSync(join(dir, 'feedback.md'), 'utf8'), '# 피드백 원문\n')
  assert.match(readFileSync(join(dir, 'report.md'), 'utf8'), /\| 쪽 \| 칸 \| 이전 → 이후 \| 출처 \| 근거 파일 \| 이유 \|/)
  // a record file the person filled is not replaced when the folder is written again
  writeFileSync(join(dir, 'noah.md'), '판정: 통과\n')
  assert.throws(() => round(root, roundIn(1)), /already exists/)
  assert.equal(readFileSync(join(dir, 'noah.md'), 'utf8'), '판정: 통과\n')
  assert.deepEqual(readRounds(root).items.map(i => i.round), [1], 'the folder is not a round record')
})

test('round-check: a template report has open verification lines; an edit with no reason, a rejected finding with none and no noah verdict are problems', () => {
  const root = workspace()
  round(root, roundIn(1))
  let c = roundCheck(root, 1)
  assert.equal(c.ok, false)
  assert.ok(c.problems.includes('noah.md has no 판정'))
  assert.ok(c.problems.some(p => /검증: "pptx 문구/.test(p)))
  assert.ok(c.problems.some(p => /기본값으로 정한 것: empty/.test(p)))
  assert.ok(c.unfilled.includes('compare.json') && c.unfilled.includes('feedback.md'))
  const dir = join(root, 'snapshot/rounds/round-01')
  writeFileSync(join(dir, 'noah.md'), '판정: 보완\n근거: 인용\n')
  const rep = readFileSync(join(dir, 'report.md'), 'utf8')
  const filled = rep
    .replace('|---|---|---|---|---|---|\n', '|---|---|---|---|---|---|\n| 3 | 제목 | A → B | panel | feedback-1.md C2 | |\n')
    .replace('| 쓰지 않은 이유 |\n|---|---|---|\n', '| 쓰지 않은 이유 |\n|---|---|---|\n| C5 이름 바꾸자 | noah | |\n')
  writeFileSync(join(dir, 'report.md'), filled)
  c = roundCheck(root, 1)
  assert.ok(c.problems.includes('report.md 고친 것 row 1 (3): "이유" is empty'))
  assert.ok(c.problems.includes('report.md 쓰지 않은 지적 row 1 (C5 이름 바꾸자): "쓰지 않은 이유" is empty'))
  // every part answered: ok
  writeFileSync(join(dir, 'report.md'), filled
    .replace('| panel | feedback-1.md C2 | |', '| panel | feedback-1.md C2 | 숫자 근거가 글감에 있다 |').replace('| C5 이름 바꾸자 | noah | |', '| C5 이름 바꾸자 | noah | 확정사실에 있다 |')
    .replace(/\(작성\)[^\n]*/g, '없음').replace(/(- [^:\n]+:)\n/g, '$1 통과\n').replace(/(- [^:\n]+:)$/g, '$1 통과'))
  c = roundCheck(root, 1)
  assert.deepEqual(c.problems, [])
  assert.throws(() => roundCheck(root, 9), /does not exist/)
})

test('snapshot --stable freezes skeleton, deck, resume sources and style read-only, one README row, never overwritten', () => {
  const root = workspace()
  writeFileSync(join(root, 'resume-skeleton.md'), '# 이력서\n')
  scaffold(root)
  const r = freezeStable(root, { note: '첫 기준본', date: '2026-02-01' })
  assert.equal(r.stable, 'stable/2026-02-01-skeleton-v3.1.0')
  const dir = join(root, r.stable)
  assert.deepEqual(readdirSync(dir).sort(), ['portfolio-deck.mdx', 'portfolio-skeleton.md', 'resume-skeleton.md', 'style'])
  assert.deepEqual(readdirSync(join(dir, 'style')).length, 4)
  assert.throws(() => writeFileSync(join(dir, 'portfolio-skeleton.md'), 'x'), /EACCES|EPERM/)
  const readme = readFileSync(join(root, 'stable/README.md'), 'utf8')
  assert.match(readme, /\| 2026-02-01 \| skeleton v3\.1\.0 · deck v1\.0\.0 · resume - \| 첫 기준본 \|/)
  assert.throws(() => freezeStable(root, { date: '2026-02-01' }), /never overwritten/)
  freezeStable(root, { note: '둘째', date: '2026-02-02' })
  assert.equal(readFileSync(join(root, 'stable/README.md'), 'utf8').trim().split('\n').length, readme.trim().split('\n').length + 1)
  assert.deepEqual(layout(root).known.stable, ['2026-02-01-skeleton-v3.1.0', '2026-02-02-skeleton-v3.1.0'])
})

test('scaffold writes the style templates and the questions file once, the guide has the base principles and no pinned path', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-style-')); copies.push(root)
  scaffold(root)
  assert.match(readFileSync(join(root, 'style/문체.md'), 'utf8'), /## 규칙[\s\S]*## 내 문단/)
  assert.match(readFileSync(join(root, 'style/표기규칙.md'), 'utf8'), /## 각주[\s\S]*## 캡션/)
  assert.match(readFileSync(join(root, 'style/이력서-서식.md'), 'utf8'), /## ATS·파서 규칙/)
  writeFileSync(join(root, 'style/문체.md'), '내 규칙')
  assert.deepEqual(scaffold(root).created, [])
  assert.equal(readFileSync(join(root, 'style/문체.md'), 'utf8'), '내 규칙')
  const guide = readFileSync(join(root, 'CLAUDE.md'), 'utf8')
  for (const w of ['## 기본 원칙', '안전 영역', '줄여 맞추지 않는다', 'AI나 도구의 흔적', 'docs/확인할-것.md', 'stable/<날짜>', 'consensus/', 'decisions/', 'analysis/']) assert.ok(guide.includes(w), w)
  assert.deepEqual(enginePathWarnings(root), [], 'the guide itself pins nothing')
  assert.equal(safeArea(root), null, 'an empty template gives no safe area')
  writeFileSync(join(root, 'style/레이아웃.md'), '# 레이아웃\n- top: 36\n- bottom: 30pt\n- left: 40\n- right: 40\n')
  assert.deepEqual(layout(root).safe_area, { top: 36, bottom: 30, left: 40, right: 40 })
  writeFileSync(join(root, 'style/레이아웃.md'), '# 레이아웃\n\n| 변 | 좌표(pt) | 여백 | 근거 |\n|---|---|---|---|\n'
    + '| 왼쪽 | x ≥ 23.4 | 23.4 | a |\n| 오른쪽 | x ≤ 936.6 | 23.4 | b |\n| 위 | y ≥ 13.5 | 13.5 | c |\n| 아래 | y ≤ 510 | 30 | d |\n')
  assert.deepEqual(safeArea(root), { left: 23.4, right: 23.4, top: 13.5, bottom: 30 }, 'a table with a 여백 column reads the same')
})

test('layout lists the known folders, reports a broken analysis link and an engine path that is not on disk', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-known-')); copies.push(root)
  scaffold(root)
  mkdirSync(join(root, 'consensus')); writeFileSync(join(root, 'consensus/2026-02-01-순서.md'), '원문')
  mkdirSync(join(root, 'decisions')); writeFileSync(join(root, 'decisions/01-블록.md'), '정함')
  symlinkSync(join(root, 'no-such-archive'), join(root, 'analysis'))
  writeFileSync(join(root, 'style/표기규칙.md'), '# 표기\n실행: node ~/.claude/plugins/cache/x/portfolio/9.9.9/skills/manage/scripts/resume.py build\n' +
    'R=~/.claude/plugins/marketplaces/x/portfolio/skills/manage/scripts/old.py\n')
  writeFileSync(join(root, 'CLAUDE.md'), `${readFileSync(join(root, 'CLAUDE.md'), 'utf8')}\n\`node \${CLAUDE_PLUGIN_ROOT}/skills/manage/scripts/gone.mjs\` 그리고 \${CLAUDE_PLUGIN_ROOT}/skills/manage/scripts/manage.mjs\n`)
  const l = layout(root)
  assert.deepEqual(l.known.consensus, ['2026-02-01-순서.md'])
  assert.deepEqual(l.known.decisions, ['01-블록.md'])
  assert.equal(l.known.style.length, 4)
  assert.deepEqual(l.analysis, { link: join(root, 'no-such-archive'), ok: false })
  assert.ok(l.warnings.some(w => /^analysis\/: a broken link/.test(w)))
  assert.ok(l.warnings.some(w => /^style\/표기규칙\.md: names .*9\.9\.9.*resume\.py, a version-pinned plugin cache path/.test(w)))
  assert.ok(l.warnings.some(w => /^style\/표기규칙\.md: names ~\/\.claude\/plugins\/marketplaces\/.*old\.py, which does not exist/.test(w)), 'a `VAR=` assignment does not hide the path')
  assert.ok(l.warnings.some(w => /^CLAUDE\.md: .*gone\.mjs/.test(w)))
  assert.equal(l.warnings.filter(w => /manage\.mjs/.test(w)).length, 0, 'an engine file that exists is not warned')
  assert.ok(l.optional.present.includes('consensus') && l.optional.present.includes('docs/확인할-것.md'))
})

test('questions: add appends a dated line with its page, a duplicate is not added twice, read returns open and answered', () => {
  const root = workspace()
  assert.deepEqual(readQuestions(root).open, [])
  assert.deepEqual(addQuestion(root, { text: '이 수치는 본인 확인인가', page: 3, date: '2026-03-01' }), { added: true, date: '2026-03-01', page: '3쪽', text: '이 수치는 본인 확인인가' })
  assert.equal(addQuestion(root, { text: '이 수치는 본인 확인인가', page: '3쪽', date: '2026-03-02' }).duplicate, true)
  addQuestion(root, { text: '부록으로 옮길까', date: '2026-03-01' })
  const p = join(root, 'docs/확인할-것.md')
  assert.match(readFileSync(p, 'utf8'), /# 확인할 것[\s\S]*- \[ \] 2026-03-01 · 3쪽 · 이 수치는 본인 확인인가\n- \[ \] 2026-03-01 · - · 부록으로 옮길까\n$/)
  writeFileSync(p, readFileSync(p, 'utf8').replace('- [ ] 2026-03-01 · 3쪽 · 이 수치는 본인 확인인가', '- [x] 2026-03-01 · 3쪽 · 이 수치는 본인 확인인가 → 답: 맞다, 직접 했다'))
  const q = readQuestions(root)
  assert.deepEqual(q.answered, [{ date: '2026-03-01', page: '3쪽', text: '이 수치는 본인 확인인가', answer: '맞다, 직접 했다' }])
  assert.deepEqual(q.open.map(o => o.text), ['부록으로 옮길까'])
  assert.throws(() => addQuestion(root, { text: '' }), /--text/)
})

test('CLI: snapshot --stable, round-check and questions print one JSON object', () => {
  const root = workspace()
  const run = (...a) => JSON.parse(spawnSync(process.execPath, [MANAGE, ...a], { cwd: root, encoding: 'utf8' }).stdout)
  assert.match(run('snapshot', '--stable', '--note', '기준', '--date', '2026-04-01').stable, /^stable\/2026-04-01-skeleton-v3\.1\.0$/)
  assert.equal(run('questions', '--add', '--text', '묻는다', '--page', '2').added, true)
  assert.equal(run('questions', '--read').open.length, 1)
  assert.match(run('round-check', '--round', '1').error, /does not exist/)
})

test('readMaterial: ledger grades are A, B, C; X_ and other letters are never items', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-grades-'))
  const p = join(root, 'sources', '01_가상결제')
  mkdirSync(p, { recursive: true })
  for (const f of ['A1_정산.md', 'B2_재시도.md', 'C3_각주.md', 'D1_기타.md', 'X_쓰지않을것.md']) writeFileSync(join(p, f), '처리 30% 단축\n')
  const ids = [...readMaterial(root).keys()].sort()
  assert.deepEqual(ids, ['01_가상결제/A1', '01_가상결제/B2', '01_가상결제/C3'])
  rmSync(root, { recursive: true, force: true })
})

test('layout names each post-build script and the deck or resume line that does its job inside the build', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-scripts-'))
  mkdirSync(join(root, 'scripts'))
  writeFileSync(join(root, 'scripts', 'move.py'), 'LAYOUT = {\n  3: {"TextBox 5": (26.4, 270)},\n}\n')
  writeFileSync(join(root, 'scripts', 'fmt.py'), 'SRC = "template/t.docx"\nppr = "<w:spacing w:after=\\"40\\"/>"\n')
  writeFileSync(join(root, 'scripts', 'pdf.py'), 'p.ParaIsCharacterDistance = False\n')
  writeFileSync(join(root, 'scripts', 'note.py'), 'print("nothing here")\n')
  const s = layout(root).scripts
  const jobs = Object.fromEntries(s.map(x => [x.script, x.jobs.map(j => j.instead)]))
  assert.deepEqual(Object.keys(jobs), ['scripts/fmt.py', 'scripts/move.py', 'scripts/pdf.py'], 'a script with no known job is not listed')
  assert.match(jobs['scripts/move.py'][0], /place:.*deck\.py shapes/)
  assert.match(jobs['scripts/fmt.py'][0], /look:.*spacing:.*keep:/)
  assert.match(jobs['scripts/pdf.py'][0], /already/)
  rmSync(root, { recursive: true, force: true })
})

const CAT = `# Deck catalog

## Palette

| slot | hex |
|---|---|
| \`dk1\` | x |

## @s1 · 표지  (layout: A)

| slot | type | template shows | capacity |
|---|---|---|---|
| \`text1\` | text | "a" | 28pt · ~35 chars/line |
| \`text2\` | list | 2 items · b | 16pt · ~56 chars/line, 20 lines before the slide edge |
| \`text3\` | text | "c" | 10pt · ~20 chars/line |

| slot | 서체 | 예산 |
|---|---|---|
| \`text1\` | N 28pt | 1줄 35자 (줄바꿈 없음) |
| \`text2\` | N 16pt | 한 줄 56자 × 최대 13줄 |
| \`text3\` | N 10pt | 한 줄 20자 × 최대 2줄 |

\`\`\`markdown
## @s1   <!-- 표지 -->
text1: x
\`\`\`

## @s2 · 같은 구성  (layout: A)

| slot | type | template shows | capacity |
|---|---|---|---|
| \`text1\` | text | "a" | 28pt · ~30 chars/line |
| \`text2\` | list | 2 items · b | 16pt · ~50 chars/line, 10 lines before the slide edge |
| \`text3\` | text | "c" | 12pt · ~20 chars/line |

## @s3 · 그림 쪽  (layout: B)

| slot | type | template shows | capacity |
|---|---|---|---|
| \`text1\` | text | "a" | 28pt · ~30 chars/line |
| \`pic1\` | picture | P | 3:4 frame · author at 100x100 pt |
| \`pic2\` | picture | P | 3:4 frame · author at 100x100 pt |
`
const ROLES_MD = `## 필요

| 쪽 종류 | 글 | 목록 | 그림 |
|---|---|---|---|
| 표지 | 2 | 1 | 0 |
| 도식 | 1 | 0 | 2 |
| 풀이 | 1 | 1 | 0 |
| 없는 칸 | 1 | 0 | 0 |
| 모자람 | 1 | 0 | 3 |

## 대응

| 쪽 종류 | @sN |
|---|---|
| 표지 | @s1 |
| 도식 | @s3 |
| 풀이 | @s2 |
| 없는 칸 | @s9 |
| 모자람 | @s3 |
`

test('roles reads a catalog into slot kinds with capacities and ignores fenced samples', async () => {
  const { catalogSlots, composition } = await import('./manage.mjs')
  const a = catalogSlots(CAT)
  assert.deepEqual(a.map(x => x.id), ['@s1', '@s2', '@s3'])
  const c = composition(a)
  assert.deepEqual(c[0].count, { text: 1, list: 1, small: 1, pic: 0, table: 0 })
  assert.deepEqual(c[0].slots.find(s => s.id === 'text2'), { id: 'text2', kind: 'list', size: 16, chars: 56, lines: 13 })
  assert.equal(c[0].slots.find(s => s.id === 'text3').kind, 'small')
  assert.equal(c[2].count.pic, 2)
})

test('roles groups archetypes with the same slot composition', async () => {
  const { rolesCheck } = await import('./manage.mjs')
  const r = rolesCheck(CAT, null)
  assert.equal(r.archetypes, 3)
  assert.equal(r.groups.length, 2)
  assert.deepEqual(r.groups[0].archetypes.map(a => a.id), ['@s1', '@s2'])
  assert.equal(r.matched, undefined)
})

test('roles checks the 대응 table: matched, an @sN the catalog lacks, a need the slots cannot hold', async () => {
  const { rolesCheck } = await import('./manage.mjs')
  const r = rolesCheck(CAT, ROLES_MD)
  assert.deepEqual(r.matched.map(m => m.kind), ['표지', '도식', '풀이'])
  const missing = r.unmatched.find(u => u.kind === '없는 칸')
  assert.match(missing.reason, /카탈로그에 없음: @s9/)
  assert.deepEqual(missing.options.other, ['@s1', '@s2', '@s3'])
  const short = r.unmatched.find(u => u.kind === '모자람')
  assert.match(short.reason, /칸이 모자람: @s3/)
  assert.deepEqual(short.options.other, [])
  assert.deepEqual(short.options.split, { archetype: '@s3', pages: 2 })
  assert.equal(JSON.stringify(r).includes('recommend'), false)
})

test('roles lists a skeleton archetype outside the 대응 table', async () => {
  const { rolesCheck } = await import('./manage.mjs')
  const skel = `## 1쪽 · @s1 · 표지
text1: 가

## 2쪽 · @s3 · 도식
text1: 나

## 3쪽 · @s7 · 밖
text1: 다
`
  assert.deepEqual(rolesCheck(CAT, ROLES_MD, skel).outside, ['s7 3쪽'])
})

test('roles lists the same figure on two non-frame pages, not on a frame page', async () => {
  const { rolesCheck } = await import('./manage.mjs')
  const skel = `## 1쪽 · @s1 · 표지
text1: 응답을 5초로 줄였다

## 2쪽 · @s2 · 본문
text1: 응답을 5초로 줄였다

## 3쪽 · @s3 · 본문
text1: 5초 안에 끝난다
`
  const r = rolesCheck(CAT, ROLES_MD, skel)
  assert.deepEqual(r.repeated, [{ fig: '5초', pages: ['s2 2쪽', 's3 3쪽'] }])
})

const arch = (n, rows) => `## @s${n} · t${n}  (layout: A)\n\n| slot | type | template shows | capacity |\n|---|---|---|---|\n${rows.map(([id, type, cap]) => `| \`${id}\` | ${type} | x | ${cap} |`).join('\n')}\n\n`

test('roles small slot: below the most common size of all text and list slots, whatever the list size is', async () => {
  const { catalogSlots, composition } = await import('./manage.mjs')
  // lists are 9pt (the old rule's body size), text is mostly 12pt: a 10pt lone text is small, a 9pt list is a list
  const cat = arch(1, [['text1', 'text', '12pt · ~40 chars/line'], ['text2', 'text', '12pt · ~40 chars/line'], ['text3', 'text', '10pt · ~30 chars/line'], ['text4', 'list', '9pt · ~50 chars/line, 9 lines before the slide edge']])
    + arch(2, [['text1', 'text', '12pt · ~40 chars/line'], ['text2', 'text', '9pt · ~30 chars/line'], ['text3', 'list', '9pt · ~50 chars/line, 9 lines before the slide edge']])
    + arch(3, [['text1', 'text', '12pt · ~40 chars/line'], ['text2', 'text', '12pt · ~40 chars/line'], ['text3', 'text', '12pt · ~40 chars/line']])
    + arch(4, [['text1', 'text', '12pt · ~40 chars/line'], ['text2', 'text', '12pt · ~40 chars/line'], ['text3', 'text', '12pt · ~40 chars/line']])
  const c = composition(catalogSlots(cat))
  assert.deepEqual(c[0].count, { text: 2, list: 1, small: 1, pic: 0, table: 0 })
  assert.equal(c[0].slots.find(s => s.id === 'text3').kind, 'small')
  assert.deepEqual(c[1].count, { text: 1, list: 1, small: 1, pic: 0, table: 0 })
})

test('roles without the 서체/예산 table: size and characters from the capacity cell, deck.py defaults otherwise, marked estimated', async () => {
  const { catalogSlots, composition, rolesCheck } = await import('./manage.mjs')
  const bare = CAT.replace(/\| slot \| 서체 \| 예산 \|[\s\S]*?\n\n/, '')
  assert.ok(!bare.includes('서체'))
  const s = composition(catalogSlots(bare))[0].slots
  assert.deepEqual(s.find(x => x.id === 'text1'), { id: 'text1', kind: 'text', size: 28, chars: 35, lines: 1 })
  assert.deepEqual(s.find(x => x.id === 'text2'), { id: 'text2', kind: 'list', size: 16, chars: 56, lines: 20 })
  assert.equal(s.find(x => x.id === 'text3').kind, 'small')
  const inherit = composition(catalogSlots(arch(1, [['text1', 'text', '~8 chars/line'], ['text2', 'text', '12pt · ~40 chars/line']])))[0].slots
  assert.deepEqual(inherit[0], { id: 'text1', kind: 'text', size: 18, chars: 8, lines: 1, estimated: true })
  assert.match(rolesCheck(bare, null).groups[0].archetypes[0].slots.join(' '), /text1:text 28pt 35자x1/)
})

test('roles groups by kind presence and counts within one', async () => {
  const { rolesCheck } = await import('./manage.mjs')
  const t = n => Array.from({ length: n }, (_, i) => [`text${i + 1}`, 'text', '12pt · ~40 chars/line'])
  const cat = arch(1, t(6)) + arch(2, t(7)) + arch(3, t(9)) + arch(4, [...t(6), ['pic1', 'picture', 'p']])
  const g = rolesCheck(cat, null).groups
  assert.deepEqual(g.map(x => x.archetypes.map(a => a.id)), [['@s1', '@s2'], ['@s3'], ['@s4']])
  assert.deepEqual(g[0].range.text, [6, 7])
})

test('roles body size leaves each archetype\'s title out and breaks a tie to the smaller size', async () => {
  const { catalogSlots, composition } = await import('./manage.mjs')
  const row = [['text1', 'text', '28pt · ~35 chars/line'], ['text2', 'text', '18pt · ~40 chars/line'], ['text3', 'text', '12pt · ~40 chars/line']]
  // sizes 28 x3, 18 x3, 12 x2: counting titles, 28 and 18 tie and 28 would win; without them 18 is the body
  const c = composition(catalogSlots(arch(1, row) + arch(2, row) + arch(3, row.slice(0, 2))))
  assert.deepEqual(c.map(a => a.count.small), [1, 1, 0])
  assert.equal(c[0].slots.find(s => s.id === 'text2').kind, 'text')
  // 18 x1 and 12 x1 once titles are out: a tie goes to 12, so nothing is small
  assert.equal(composition(catalogSlots(arch(1, row)))[0].count.small, 0)
})

test('roles groups split a chain: every member within one of every other', async () => {
  const { rolesCheck } = await import('./manage.mjs')
  const t = n => Array.from({ length: n }, (_, i) => [`text${i + 1}`, 'text', '12pt · ~40 chars/line'])
  const g = rolesCheck(arch(1, t(6)) + arch(2, t(7)) + arch(3, t(8)), null).groups
  assert.deepEqual(g.map(x => x.archetypes.map(a => a.id)), [['@s1', '@s2'], ['@s3']])
})

test('roles keeps apart archetypes that differ in the presence of small or pic', async () => {
  const { rolesCheck } = await import('./manage.mjs')
  const body = [['text1', 'text', '12pt · ~40 chars/line'], ['text2', 'text', '12pt · ~40 chars/line'], ['text3', 'text', '12pt · ~40 chars/line']]
  const cat = arch(1, body) + arch(2, [...body, ['text4', 'text', '9pt · ~40 chars/line']]) + arch(3, [...body, ['pic1', 'picture', 'p']])
  assert.deepEqual(rolesCheck(cat, null).groups.map(x => x.archetypes.map(a => a.id)), [['@s1'], ['@s2'], ['@s3']])
})

test('roles: a page kind in 대응 with no 필요 row is matched on the catalog alone, the need is the pages\'', async () => {
  const { rolesCheck } = await import('./manage.mjs')
  const roles = '## 대응\n\n| 쪽 종류 | @sN |\n|---|---|\n| 표지 | @s1 |\n| 덤 | @s9 |\n'
  const r = rolesCheck(CAT, roles)
  assert.equal(r.problems, undefined)
  assert.deepEqual(r.matched.map(m => m.kind), ['표지'])
  assert.match(r.unmatched[0].reason, /카탈로그에 없음: @s9/)
})

test('roles split: a need for a kind the archetype lacks lists the archetypes that have it', async () => {
  const { rolesCheck } = await import('./manage.mjs')
  const roles = '## 필요\n\n| 쪽 종류 | 글 | 목록 | 그림 |\n|---|---|---|---|\n| 도식 | 1 | 0 | 1 |\n\n## 대응\n\n| 쪽 종류 | @sN |\n|---|---|\n| 도식 | @s2 |\n'
  const u = rolesCheck(CAT, roles).unmatched[0]
  assert.equal(u.options.split, null)
  assert.deepEqual(u.options.with, { pic: ['@s3'] })
  assert.deepEqual(u.options.other, ['@s3'])
})

test('roles without roles.md: reported as a problem, repeated figures still checked', async () => {
  const { rolesCheck } = await import('./manage.mjs')
  const skel = `## 1쪽 · @s2 · 본문\ntext1: 5초로 줄였다\n\n## 2쪽 · @s3 · 본문\ntext1: 5초 안에 끝난다\n`
  const r = rolesCheck(CAT, null, skel)
  assert.match(r.problems[0], /no template\/roles\.md/)
  assert.deepEqual(r.repeated, [{ fig: '5초', pages: ['s2 1쪽', 's3 2쪽'] }])
  assert.equal(r.outside, undefined)
})

test('roles command reads the workspace and refuses without a catalog', () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-roles-'))
  const run = () => spawnSync('node', [join(dirname(fileURLToPath(import.meta.url)), 'manage.mjs'), 'roles'], { cwd: root, encoding: 'utf8' })
  assert.match(JSON.parse(run().stdout).error, /deck\.catalog\.md/)
  writeFileSync(join(root, 'deck.catalog.md'), CAT)
  assert.equal(JSON.parse(run().stdout).archetypes, 3)
  mkdirSync(join(root, 'template'))
  writeFileSync(join(root, 'template', 'roles.md'), ROLES_MD)
  assert.equal(JSON.parse(run().stdout).matched.length, 3)
  rmSync(root, { recursive: true, force: true })
})

test('roles over: a page with more lists, pictures or text than its archetype has slots for', async () => {
  const { rolesCheck, pageNeeds } = await import('./manage.mjs')
  const skel = `## 1쪽 · @s1 · 표지
글감: a/A1

- 제목: 가
- 부제: 나
- 문제
  - x
- 역할
  - y
- 그림: 도식

## 2쪽 · @s3 · 그림 둘
- 부제: 다
- 그림: 하나
- 그림: 둘

## 남은 검수

- R1 3쪽: 아무 말
`
  assert.deepEqual([...pageNeeds(skel)].map(([k, v]) => [k, v.need]), [['s1 1쪽', { text: 2, list: 2, pic: 1 }], ['s3 2쪽', { text: 1, list: 0, pic: 2 }]])
  const r = rolesCheck(CAT, null, skel)
  assert.equal(r.over.length, 1)
  const o = r.over[0]
  assert.equal(o.page, 's1 1쪽')
  assert.equal(o.archetype, '@s1')
  assert.deepEqual(o.exceeds, ['list', 'pic'])
  assert.deepEqual(o.holds, { text: 2, list: 1, pic: 0 })
  assert.equal(o.options.split, null)
  assert.deepEqual(o.options.with, { pic: ['@s3'] })
  assert.equal(JSON.stringify(r).includes('recommend'), false)
  // a page in slot form carries no bullets: nothing to compare
  assert.equal(rolesCheck(CAT, null, '## 1쪽 · @s1 · 표지\ntext1: 가\n').over, undefined)
})

test('roles over: consecutive bullets repeating one label are one list, so a third list overflows an archetype of two', async () => {
  const { rolesCheck, pageNeeds } = await import('./manage.mjs')
  const skel = `## 1쪽 · @s2 · 본문
- 부제: 가
- 문제
  - x
- 역할
  - y
- 결과: a
- 결과: b
- 결과: c
- 비고: d
`
  const n = [...pageNeeds(skel)][0][1].need
  assert.deepEqual(n, { text: 2, list: 3, pic: 0 })
  // @s2 holds two lists in CAT: the repeated label made a third
  const r = rolesCheck(CAT, null, skel)
  assert.deepEqual(r.over.map(o => o.exceeds), [['list']])
  // two bullets with different labels stay two texts
  assert.deepEqual([...pageNeeds('## 1쪽 · @s2 · t\n- 가: a\n- 나: b\n')][0][1].need, { text: 2, list: 0, pic: 0 })
})

test('roles over: bracketed notes are not content, and a page in slot form is not counted', async () => {
  const { pageNeeds, rolesCheck } = await import('./manage.mjs')
  const notes = '## 1쪽 · @s2 · 본문\n- 부제: 가\n- [확인 필요: a]\n- [확인 필요: b]\n- <!-- c -->\n  - x\n'
  assert.deepEqual([...pageNeeds(notes)][0][1].need, { text: 1, list: 0, pic: 0 })
  const slots = '## 1쪽 · @s1 · 표지\n\n| 제목 `text1` | 가 |\n- [확인 필요: a]\n- 그림: a\n- 그림: b\n\n## 2쪽 · @s1 · 표지\ntext1: 가\n- 그림: a\n- 그림: b\n'
  assert.equal(pageNeeds(slots).size, 0)
  assert.equal(rolesCheck(CAT, null, slots).over, undefined)
})

const histWs = () => {
  const root = mkdtempSync(join(tmpdir(), 'manage-hist-'))
  copies.push(root)
  writeFileSync(join(root, 'deck.catalog.md'), `---\ntemplate_hash: abc123\n---\n${CAT}`)
  return root
}
const put = (root, rel, text) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text) }

test('roles history: both heading forms, weight by place, a template_hash of another template left out', async () => {
  const { roles } = await import('./manage.mjs')
  const root = histWs()
  put(root, 'portfolio-skeleton.md', '## 1쪽 · @s1 · 표지 가\n\n- 제목: a\n\n## 2쪽 · @s2 · 본문 나\n\n## 3쪽 · @s2 · 본문 다\n')
  put(root, 'snapshot/deck/deck-v1.0.0/portfolio-deck.mdx', '---\ntemplate_hash: abc123\n---\n\n## @s3 1쪽 · 글감: a/A1\n## @s2 2쪽\n')
  put(root, 'snapshot/deck/deck-v0.9.0/portfolio-deck.mdx', '---\ntemplate_hash: zzz999\n---\n\n## @s1 1쪽\n## @s1 2쪽\n## @s1 3쪽\n')
  put(root, '_archive/old/portfolio-deck.mdx', '---\ntemplate_hash: abc123\n---\n\n## @s3 1쪽\n')
  put(root, 'snapshot/resume/resume-v1.0.0/resume-deck.mdx', '---\ntemplate_hash: abc123\n---\n\n## @s1 1쪽\n')
  const r = roles(root)
  const h = Object.fromEntries(r.history.map(x => [x.archetype, x]))
  // @s1: only the unbound skeleton page (the other template's three pages and the resume are not counted)
  assert.equal(h['@s1'].count, 1)
  assert.equal(h['@s1'].weight, 1)
  assert.deepEqual(h['@s1'].titles, ['표지 가'])
  // @s2: two pages in the unbound skeleton, one bound page in the snapshot deck: the larger file, the heavier weight
  assert.equal(h['@s2'].count, 2)
  assert.equal(h['@s2'].weight, 2)
  assert.deepEqual(h['@s2'].sources.map(s => [s.file, s.weight, s.pages]), [['snapshot/deck/deck-v1.0.0/portfolio-deck.mdx', 2, 1], ['portfolio-skeleton.md', 1, 2]])
  // @s3: snapshot (2) over the archive (1), and the archive file kept as a source
  assert.deepEqual(h['@s3'].sources.map(s => s.weight), [2, 1])
  assert.deepEqual(r.history.map(x => x.archetype), ['@s2', '@s3', '@s1'])
  assert.deepEqual(r.history_excluded.map(x => x.file), ['snapshot/deck/deck-v0.9.0/portfolio-deck.mdx'])
  assert.equal(r.history.every(x => x.inCatalog), true)
})

test('roles history: the current deck weighs most when it names the catalog\'s hash', async () => {
  const { roles } = await import('./manage.mjs')
  const root = histWs()
  put(root, 'portfolio-deck.mdx', '---\ntemplate_hash: abc123\n---\n\n## @s2 1쪽\n')
  put(root, 'snapshot/deck/d/portfolio-deck.mdx', '---\ntemplate_hash: abc123\n---\n\n## @s3 1쪽\n')
  const h = roles(root).history
  assert.deepEqual(h.map(x => [x.archetype, x.weight]), [['@s2', 3], ['@s3', 2]])
})

test('roles with no history: the catalog\'s names and the user\'s notes are the basis, nothing crashes', async () => {
  const { roles } = await import('./manage.mjs')
  const root = histWs()
  put(root, 'template/NOTES.md', '표지는 첫 쪽\n')
  put(root, 'template/analysis.md', 'x')
  put(root, 'portfolio-skeleton.md', '## 1쪽 · @s3 · 도식\n- 그림: a\n- 그림: b\n- 그림: c\n')
  const r = roles(root)
  assert.deepEqual(r.history.map(h => h.archetype), ['@s3'])
  assert.equal(r.history[0].weight, 1)
  rmSync(join(root, 'portfolio-skeleton.md'))
  const none = roles(root)
  assert.deepEqual(none.history, [])
  assert.equal(none.history_excluded, undefined)
  assert.deepEqual(none.basis.notes, ['template/NOTES.md'])
  assert.deepEqual(none.basis.catalog.map(a => [a.id, a.title, a.layout]), [['@s1', '표지', 'A'], ['@s2', '같은 구성', 'A'], ['@s3', '그림 쪽', 'B']])
  assert.deepEqual(r.over.map(o => o.page), ['s3 1쪽'])
})
