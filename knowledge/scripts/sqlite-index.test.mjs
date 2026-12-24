import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fixture, seed, write } from './fixtures/engine-kit.mjs';
import { buildIndex, indexStatus, parseArgs, searchIndex } from './sqlite-knowledge.mjs';

test('reuses embeddings for unchanged documents and re-embeds the ones that moved', async () => fixture(async (root) => {
  assert.equal(parseArgs(['index']).reuseEmbeddings, true);
  assert.equal(parseArgs(['index', '--no-reuse-embeddings']).reuseEmbeddings, false);

  seed(root);
  const first = await buildIndex(root, { provider: 'hash', dimensions: 128 });
  assert.equal(first.embeddings_reused, 0, 'nothing to reuse on a cold build');
  assert.equal(first.embeddings_computed, first.documents);

  const unchanged = await buildIndex(root, { provider: 'hash', dimensions: 128 });
  assert.equal(unchanged.embeddings_computed, 0);
  assert.equal(unchanged.embeddings_reused, unchanged.documents);

  // Only the edited note misses the cache.
  write(join(root, 'notes', 'shipping.md'), '# Shipping\n\n배송 추적과 반품 회수 절차를 설명한다.\n');
  const edited = await buildIndex(root, { provider: 'hash', dimensions: 128 });
  assert.equal(edited.embeddings_computed, 1);
  assert.equal(edited.embeddings_reused, edited.documents - 1);

  // A different embedding configuration cannot reuse vectors built under the
  // old one, and --no-reuse-embeddings forces a cold rebuild on demand.
  const rebuilt = await buildIndex(root, { provider: 'hash', dimensions: 256 });
  assert.equal(rebuilt.embeddings_reused, 0);
  const forced = await buildIndex(root, { provider: 'hash', dimensions: 256, reuseEmbeddings: false });
  assert.equal(forced.embeddings_reused, 0);
  assert.equal(forced.embeddings_computed, forced.documents);

  // Reuse must not change what search returns.
  const found = await searchIndex(root, '결제 승인 재시도', { limit: 3 });
  assert.equal(found.results[0].id, 'payment-retry');
}));

test('builds SQLite from catalog, RAG, and graph artifacts', async () => fixture(async (root) => {
  seed(root);
  const built = await buildIndex(root, { provider: 'hash', dimensions: 128 });
  assert.equal(built.documents, 5);
  assert.equal(built.notes, 2);
  assert.equal(built.chunks, 1);
  assert.equal(built.nodes, 2);
  assert.equal(built.edges, 1);

  const status = indexStatus(root);
  assert.equal(status.exists, true);
  assert.equal(status.stale, false);
  assert.equal(status.counts.chunk, 1);
  assert.equal(status.graph.edges, 1);

  const header = readFileSync(built.database).subarray(0, 15).toString();
  assert.equal(header, 'SQLite format 3');
}));
