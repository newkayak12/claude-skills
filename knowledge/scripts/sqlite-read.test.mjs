import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { fixture, jsonl, seed, write } from './fixtures/engine-kit.mjs';
import { buildIndex, graphNeighbors, indexStatus, listDocuments, searchIndex } from './sqlite-knowledge.mjs';

test('queries direct graph relationships by canonical name', async () => fixture(async (root) => {
  seed(root);
  await buildIndex(root, { provider: 'hash', dimensions: 128 });

  const graph = graphNeighbors(root, 'CheckoutService', { direction: 'out' });
  assert.equal(graph.node.id, 'checkout');
  assert.equal(graph.edges.length, 1);
  assert.equal(graph.edges[0].relationship_type, 'DEPENDS_ON');
  assert.equal(graph.edges[0].target.id, 'payments-service');
}));

test('detects stale source artifacts after indexing', async () => fixture(async (root) => {
  seed(root);
  await buildIndex(root, { provider: 'hash', dimensions: 128 });
  write(join(root, 'notes', 'payments.md'), '# Payments\n\n변경된 결제 정책\n');
  assert.equal(indexStatus(root).stale, true);
}));

test('filters search and list by domain, doc_type, section, and path prefix', async () => fixture(async (root) => {
  write(join(root, 'notes', 'a.md'), '# 상품 정책 A\n\n상품 등록 규칙.\n');
  write(join(root, 'notes', 'b.md'), '# 상품 사건 B\n\n상품 장애 기록.\n');
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl([
    { id: 'a', path: 'notes/a.md', title: '상품 정책 A', domain: 'goods', doc_type: '정책' },
    { id: 'b', path: 'notes/b.md', title: '상품 사건 B', domain: 'goods', doc_type: '사건' },
  ]));
  write(join(root, '_rag', 'chunks.jsonl'), jsonl([
    { id: 'a-claim', note_id: 'a', text: '상품 코드가 아니라 표시명을 키로 쓴다.', source_ref: 'notes/a.md#claim', metadata: { section: '주장', doc_type: '정책', domain: 'goods' } },
  ]));
  await buildIndex(root, { provider: 'hash', dimensions: 64 });

  const policy = await searchIndex(root, '상품', { docType: '정책', group: 'none' });
  assert.deepEqual(policy.results.map((item) => item.id).sort(), ['a', 'a-claim']);
  const claim = await searchIndex(root, '상품', { section: '주장' });
  assert.deepEqual(claim.results.map((item) => item.id), ['a-claim']);

  const listed = listDocuments(root, { domain: 'goods', kind: 'note' });
  assert.deepEqual(listed.results.map((item) => item.id), ['a', 'b']);
  assert.equal(listed.results[0].doc_type, '정책');
  assert.throws(() => listDocuments(root, {}), /at least one filter/);

  const status = indexStatus(root);
  assert.ok(status.filters.metadata_keys_seen.includes('doc_type'));
}));
