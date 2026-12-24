import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fixture, jsonl, write } from './fixtures/engine-kit.mjs';
import { buildIndex, evalQuestions, searchIndex } from './sqlite-knowledge.mjs';

function seedStockTables(root, { withRelation = true } = {}) {
  write(join(root, 'notes', 'stock-ledger.md'), `# 재고 수불부\n\n${[
    '재고 수불부는 기간별 입고와 출고 수량을 품목 단위로 누적해 보여준다.',
    '출고 모수는 확정된 출고 지시 기준으로 집계한다.',
    '조회 조건은 창고, 품목, 기간을 조합해 지정한다.',
  ].join('\n')}\n`);
  write(join(root, 'notes', 'stock-change.md'), `# 재고 변동표\n\n${[
    '재고 변동표는 변동 사유를 버킷으로 분해해 증감을 보여준다.',
    '버킷은 입고, 출고, 조정, 폐기로 구분한다.',
    '집계 단위는 일자이며 창고별로 나눈다.',
  ].join('\n')}\n`);
  const notes = [
    {
      id: 'stock-ledger',
      path: 'notes/stock-ledger.md',
      title: '재고 수불부',
      summary: '기간별 입출고 누적',
      source_symbols: ['getStockGoodsListVer2'],
    },
    {
      id: 'stock-change',
      path: 'notes/stock-change.md',
      title: '재고 변동표',
      summary: '사유 버킷 분해',
      source_symbols: ['getStockChangeGridVer2'],
    },
  ];
  if (withRelation) {
    write(join(root, 'notes', 'stock-contrast.md'), `# 재고 보고서 대조\n\n${[
      '두 보고서는 같은 원장에서 나오지만 집계 축이 다르다.',
      '한쪽은 누적 잔고를, 다른 쪽은 사유별 증감을 답한다.',
      '따라서 합계가 어긋나 보여도 오류가 아니다.',
    ].join('\n')}\n`);
    notes.push({
      id: 'stock-contrast',
      path: 'notes/stock-contrast.md',
      title: '재고 보고서 대조',
      type: 'relation',
      relation_type: 'contrast',
      participants: ['stock-ledger', 'stock-change'],
      summary: '집계 축 차이',
    });
  }
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(notes));
}

test('promotes a relation note above its participants when the query names two of them', async () => fixture(async (root) => {
  seedStockTables(root);
  const built = await buildIndex(root, { provider: 'hash', dimensions: 128 });
  assert.equal(built.relations, 1);

  const found = await searchIndex(root, '재고 수불부와 재고 변동표 차이', { limit: 5 });
  const order = found.results.map((item) => item.id);
  assert.equal(found.results[0].id, 'stock-contrast', `unexpected order: ${order.join(', ')}`);
  assert.ok(order.indexOf('stock-contrast') < order.indexOf('stock-ledger'));
  assert.ok(order.indexOf('stock-contrast') < order.indexOf('stock-change'));
  assert.equal(found.relation_promotions, 1);
  assert.deepEqual(found.relation_promoted_ids, ['stock-contrast']);
  assert.equal(found.results[0].relation_promoted, 2);
}));

test('never lets promotion alone put an unmatched relation note on top, at any fusion split', async () => fixture(async (root) => {
  // The query names both sides but not a word of the contrast note. Promotion
  // may lift it into the window; it may not outrank the notes that matched.
  // The bonus is measured against the lexical signal, so a semantic-heavy split
  // must shrink it too — at 0.7 / 0.3 a fixed bonus outweighed a top lexical hit.
  seedStockTables(root);
  await buildIndex(root, { provider: 'hash', dimensions: 128 });
  for (const lexicalWeight of [null, 0.3]) {
    const found = await searchIndex(root, '수불부 변동표', { limit: 5, lexicalWeight });
    const order = found.results.map((item) => item.id);
    assert.equal(found.relation_promotions, 1);
    assert.notEqual(order[0], 'stock-contrast', `lexical ${lexicalWeight}: ${order.join(', ')}`);
  }
}));

test('leaves a relation note unpromoted when the query reaches only one participant', async () => fixture(async (root) => {
  seedStockTables(root);
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const found = await searchIndex(root, '수불부 누적 잔고', { limit: 5 });
  const order = found.results.map((item) => item.id);
  assert.equal(found.relation_promotions, 0);
  assert.deepEqual(found.relation_promoted_ids, []);
  assert.equal(found.results[0].id, 'stock-ledger', `unexpected order: ${order.join(', ')}`);
  const promoted = order.indexOf('stock-contrast');
  assert.ok(promoted === -1 || promoted > order.indexOf('stock-ledger'), `unexpected order: ${order.join(', ')}`);
}));

test('leaves ordering untouched in a vault that declares no relation notes', async () => fixture(async (root) => {
  seedStockTables(root, { withRelation: false });
  const built = await buildIndex(root, { provider: 'hash', dimensions: 128 });
  assert.equal(built.relations, 0);

  // The unpromoted baseline ordering: with no relation rows to join, the two
  // participants must come back in exactly the order lexical fusion alone gives.
  const found = await searchIndex(root, '재고 수불부와 재고 변동표 차이', { limit: 5 });
  assert.deepEqual(found.results.map((item) => item.id), ['stock-change', 'stock-ledger']);
  assert.equal(found.relation_promotions, 0);
  assert.deepEqual(found.relation_promoted_ids, []);
  assert.deepEqual(found.results.map((item) => item.relation_promoted), [0, 0]);
}));

// The participants are named only in code vocabulary, so a question phrased in
// the language of the contrast reaches the relation note and nothing else.
function seedContrastOnly(root) {
  const notes = [];
  for (const [id, symbol] of [['stock-ledger', 'getStockGoodsListVer2'], ['stock-change', 'getStockChangeGridVer2']]) {
    write(join(root, 'notes', `${id}.md`), `# ${symbol}\n\n${symbol}는 창고별 집계를 반환한다.\n`);
    notes.push({ id, path: `notes/${id}.md`, title: symbol, summary: '창고별 집계', source_symbols: [symbol] });
  }
  write(join(root, 'notes', 'stock-contrast.md'), '# 재고 보고서 대조\n\n두 보고서는 집계 축이 다르다.\n');
  notes.push({
    id: 'stock-contrast',
    path: 'notes/stock-contrast.md',
    title: '재고 보고서 대조',
    type: 'relation',
    relation_type: 'contrast',
    participants: ['stock-ledger', 'stock-change'],
    summary: '집계 축 차이',
  });
  for (let index = 0; index < 12; index += 1) {
    const id = `filler-${index}`;
    write(join(root, 'notes', `${id}.md`), `# 주문 정산 ${index}\n\n주문 정산 화면 ${index} 처리 절차.\n`);
    notes.push({ id, path: `notes/${id}.md`, title: `주문 정산 ${index}`, summary: '정산 화면' });
  }
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(notes));
}

test('pulls the declared participants in when only the relation note matches', async () => fixture(async (root) => {
  seedContrastOnly(root);
  await buildIndex(root, { provider: 'hash', dimensions: 128 });
  write(join(root, '_knowledge', 'questions.jsonl'), jsonl([{
    id: 'stock-table-differences',
    question: '재고 보고서 대조',
    kind: 'comparison',
    required_note_ids: ['stock-contrast', 'stock-ledger', 'stock-change'],
  }]));

  const found = await searchIndex(root, '재고 보고서 대조', { limit: 5 });
  const order = found.results.map((item) => item.id);
  assert.equal(order[0], 'stock-contrast', `unexpected order: ${order.join(', ')}`);
  assert.equal(found.relation_participant_promotions, 2);
  assert.deepEqual(
    [...found.relation_participant_promoted_ids].sort(),
    ['stock-change', 'stock-ledger'],
  );
  // Inherited, not matched: the participants carry no lexical hit of their own
  // and must still stay below the relation note that vouched for them.
  for (const id of ['stock-ledger', 'stock-change']) {
    const item = found.results.find((result) => result.id === id);
    assert.equal(item.lexical_match, false);
    assert.equal(item.relation_promotion, 'relation-matched');
    assert.ok(item.score < found.results[0].score);
    assert.ok(order.indexOf(id) > order.indexOf('stock-contrast'));
  }

  // The comparison question needs every side, so this is the whole point:
  // without the reverse promotion only one of three required notes is retrieved.
  const scored = await evalQuestions(root, { k: 5 });
  assert.equal(scored.questions[0].hit, true);
  assert.equal(scored.recall_at_k, 1);
}));

test('does not let a relation note the query never reached vouch for its sides', async () => fixture(async (root) => {
  // In a small vault a zero-score relation note still sits inside the top eight
  // by tie order. It did not match the query, so it has nothing to vouch with.
  seedContrastOnly(root);
  write(join(root, 'notes', 'refund.md'), '# 환불 규정\n\n환불은 7일 이내 접수한다.\n');
  const catalog = readFileSync(join(root, '_knowledge', 'catalog.jsonl'), 'utf8').trim().split('\n')
    .map((line) => JSON.parse(line))
    .filter((record) => !record.id.startsWith('filler-'));
  catalog.push({ id: 'refund', path: 'notes/refund.md', title: '환불 규정', summary: '환불 접수 기한' });
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(catalog));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const found = await searchIndex(root, '환불 규정', { limit: 5 });
  assert.equal(found.results[0].id, 'refund');
  assert.equal(found.relation_participant_promotions, 0,
    `promoted: ${found.relation_participant_promoted_ids.join(', ')}`);
  assert.ok(found.results.every((item) => item.relation_promotion !== 'relation-matched'));
}));

test('promotes a participant that matched only weakly, below a wall of distractors', async () => fixture(async (root) => {
  // The case a "did it match at all" guard gets wrong: the sides do match, and
  // are still unreachable. Every distractor answers more of the query's words
  // than the vendor notes do, so lexical rank alone buries them.
  const notes = [];
  write(join(root, 'notes', 'box-size-contrast.md'), '# 택배사별 박스 사이즈 코드가 다른 이유\n\n계약 시점의 운임표를 그대로 쓰기 때문이다.\n');
  notes.push({
    id: 'box-size-contrast',
    path: 'notes/box-size-contrast.md',
    title: '택배사별 박스 사이즈 코드가 다른 이유',
    type: 'relation',
    relation_type: 'contrasts',
    participants: ['hanjin', 'cj'],
    summary: '계약 부록 차이',
  });
  for (const [id, name] of [['hanjin', '한진'], ['cj', '씨제이']]) {
    write(join(root, 'notes', `${id}.md`), `# ${name} 벤더\n\n송장 채번과 정산 주기. 박스 사이즈 코드는 계약 부록에 있다.\n`);
    notes.push({ id, path: `notes/${id}.md`, title: `${name} 벤더`, summary: '벤더 연동 규격' });
  }
  for (let index = 0; index < 12; index += 1) {
    const id = `distractor-${index}`;
    write(join(root, 'notes', `${id}.md`), `# 택배사 코드 매핑 ${index}\n\n택배사 코드 체계와 사이즈 구분, 택배사별 차이 ${index}.\n`);
    notes.push({ id, path: `notes/${id}.md`, title: `택배사 코드 매핑 ${index}`, summary: '코드 매핑' });
  }
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(notes));
  write(join(root, '_knowledge', 'questions.jsonl'), jsonl([{
    id: 'box-size-code',
    question: '택배사별 박스 사이즈 코드가 왜 다른가',
    kind: 'comparison',
    required_note_ids: ['box-size-contrast', 'hanjin', 'cj'],
  }]));
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const found = await searchIndex(root, '택배사별 박스 사이즈 코드가 왜 다른가', { limit: 5 });
  const order = found.results.map((item) => item.id);
  assert.equal(order[0], 'box-size-contrast', `unexpected order: ${order.join(', ')}`);
  for (const id of ['hanjin', 'cj']) {
    assert.ok(order.includes(id), `${id} missing: ${order.join(', ')}`);
  }
  // The sides did match, just too weakly to survive the wall, and they enter at
  // the tail of the window — retrievable, not ranked second. (Leaving a side
  // alone when it would come back on its own is covered by the cap test below.)
  const promoted = found.results.filter((item) => item.relation_promotion === 'relation-matched');
  assert.ok(promoted.length >= 1);
  assert.equal(found.relation_participant_promotions, promoted.length);
  for (const item of promoted) {
    assert.equal(item.lexical_match, true, `${item.id} did match, just too weakly`);
  }
  assert.deepEqual(order.slice(-promoted.length), promoted.map((item) => item.id), `unexpected order: ${order.join(', ')}`);

  const scored = await evalQuestions(root, { k: 5 });
  assert.equal(scored.questions[0].hit, true);
}));

// A contrast note that the query reaches only weakly on its own words, but that
// forward promotion lifts to the top through its participants.
function seedForwardPromotedContrast(root) {
  const notes = [];
  const filler = '계약 시점 운임표를 승계하고 정산 조건과 반품 규정, 집화 스케줄, 부피 계수를 다르게 적용한다. '.repeat(6);
  write(join(root, 'notes', 'box-size-contrast.md'), `# 계약 부록 승계 문제\n\n택배사별 박스 사이즈 코드가 왜 다른가에 대한 답이다. ${filler}\n`);
  notes.push({
    id: 'box-size-contrast',
    path: 'notes/box-size-contrast.md',
    title: '계약 부록 승계 문제',
    type: 'relation',
    relation_type: 'contrasts',
    participants: ['hanjin', 'cj', 'lotte'],
    summary: '계약 부록 차이',
  });
  for (const [id, name] of [['hanjin', '한진'], ['cj', '씨제이'], ['lotte', '롯데']]) {
    write(join(root, 'notes', `${id}.md`), `# ${name} 벤더 연동\n\n${name} 벤더 연동 규격. 박스 사이즈 코드는 계약 부록에 있다. ${'송장 채번과 집화, 반품 회수, 정산 주기, 에러 매핑, 주소 정제. '.repeat(5)}\n`);
    notes.push({ id, path: `notes/${id}.md`, title: `${name} 벤더 연동`, summary: '벤더 연동 규격' });
  }
  for (let index = 0; index < 30; index += 1) {
    const id = `distractor-${index}`;
    write(join(root, 'notes', `${id}.md`), `# 택배사 박스 사이즈 코드 매핑 ${index}\n\n택배사별 박스 사이즈 코드가 다른 규칙 ${index}.\n`);
    notes.push({ id, path: `notes/${id}.md`, title: `택배사 박스 사이즈 코드 매핑 ${index}`, summary: '코드 매핑' });
  }
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl(notes));
  write(join(root, '_knowledge', 'questions.jsonl'), jsonl([{
    id: 'box-size-code',
    question: '택배사별 박스 사이즈 코드가 왜 다른가',
    kind: 'comparison',
    required_note_ids: ['box-size-contrast', 'hanjin', 'cj', 'lotte'],
  }]));
}

test('nominates participants off the fused order, not the lexical one', async () => fixture(async (root) => {
  // The relation note is buried in the lexical list — thirty distractors answer
  // more of the query's words — and reaches the top only because its own
  // participants promoted it. Judging it by lexical rank would disqualify it
  // from vouching for those same participants.
  seedForwardPromotedContrast(root);
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const found = await searchIndex(root, '택배사별 박스 사이즈 코드가 왜 다른가', { limit: 10 });
  const order = found.results.map((item) => item.id);
  assert.equal(order[0], 'box-size-contrast', `unexpected order: ${order.join(', ')}`);
  assert.equal(found.results[0].relation_promotion, 'participants-matched');
  assert.equal(found.relation_participant_promotions, 3);
  for (const id of ['hanjin', 'cj', 'lotte']) {
    assert.ok(order.includes(id), `${id} missing: ${order.join(', ')}`);
    assert.ok(found.results.find((item) => item.id === id).score < found.results[0].score);
  }

  const scored = await evalQuestions(root, { k: 10 });
  assert.equal(scored.recall_at_k, 1);
  assert.equal(scored.questions[0].hit, true);
}));

test('caps promotion at half the window and leaves retrievable sides alone', async () => fixture(async (root) => {
  seedForwardPromotedContrast(root);
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  // Three declared sides, a window of four: promotion may claim two slots.
  const capped = await searchIndex(root, '택배사별 박스 사이즈 코드가 왜 다른가', { limit: 4 });
  const promoted = capped.results.filter((item) => item.relation_promotion === 'relation-matched');
  assert.equal(promoted.length, 2);
  assert.equal(capped.results[0].id, 'box-size-contrast');
  assert.deepEqual(
    capped.results.slice(0, 2).map((item) => item.relation_promotion),
    ['participants-matched', null],
    'promotion must not take the top slots',
  );

  // A side that ranks on its own evidence is not moved to the tail.
  const found = await searchIndex(root, '한진 벤더 연동 규격', { limit: 5 });
  const hanjin = found.results.find((item) => item.id === 'hanjin');
  assert.equal(found.results[0].id, 'hanjin', `unexpected order: ${found.results.map((item) => item.id).join(', ')}`);
  assert.equal(hanjin.relation_promotion, null);
}));

test('does not re-promote participants the query already matched', async () => fixture(async (root) => {
  seedStockTables(root);
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const found = await searchIndex(root, '재고 수불부와 재고 변동표 차이', { limit: 5 });
  assert.equal(found.relation_promotions, 1);
  assert.equal(found.relation_participant_promotions, 0);
  assert.deepEqual(found.relation_participant_promoted_ids, []);
  assert.deepEqual(
    found.results.map((item) => item.relation_promotion),
    ['participants-matched', null, null],
  );
}));
