import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { vectorLibraryPath } from '../knowledge-vector.mjs';

// No test reaches the public registry or the real ~/.cache.
process.env.npm_config_registry = 'http://127.0.0.1:9';
// `index` does not calibrate first here; its own test turns that back on.
process.env.KNOWLEDGE_CALIBRATE = 'off';
process.env.HOME = mkdtempSync(join(tmpdir(), 'sqlite-knowledge-home-'));

// A stand-in for llama.cpp `/v1/rerank`: same wire shape, deterministic order.
export function rerankerStub(handler) {
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const payload = handler(JSON.parse(body), request.url);
      response.writeHead(payload.status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(payload.body));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${server.address().port}`,
      close: () => new Promise((done) => server.close(done)),
    }));
  });
}

export function fixture(run) {
  const root = mkdtempSync(join(tmpdir(), 'sqlite-knowledge-'));
  return Promise.resolve(run(root)).finally(() => rmSync(root, { recursive: true, force: true }));
}

export function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

export function jsonl(records) {
  return `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;
}

export function seed(root) {
  write(join(root, 'notes', 'payments.md'), '# Payments\n\n결제 승인은 PaymentService가 담당한다.\n');
  write(join(root, 'notes', 'shipping.md'), '# Shipping\n\n배송 추적과 택배 상태를 설명한다.\n');
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl([
    {
      id: 'payments',
      path: 'notes/payments.md',
      title: 'Payment Authorization',
      summary: '결제 승인 처리',
      aliases: ['payment approval'],
      user_terms: ['결제 승인 화면'],
      source_symbols: ['PaymentService.authorize'],
      source_refs: ['src/PaymentService.ts'],
    },
    {
      id: 'shipping',
      path: 'notes/shipping.md',
      title: 'Shipping Tracking',
      summary: '배송 조회',
      source_refs: ['src/ShippingService.ts'],
    },
  ]));
  write(join(root, '_rag', 'chunks.jsonl'), jsonl([
    {
      id: 'payment-retry',
      note_id: 'payments',
      title: 'Payment retry policy',
      text: '결제 승인 실패는 세 번 재시도한 뒤 수동 검토 큐로 보낸다.',
      source_ref: 'notes/payments.md#retry',
    },
  ]));
  write(join(root, '_graph', 'nodes.jsonl'), jsonl([
    { id: 'checkout', canonical_name: 'CheckoutService', label: 'Service' },
    { id: 'payments-service', canonical_name: 'PaymentService', label: 'Service', aliases: ['결제 서비스'] },
  ]));
  write(join(root, '_graph', 'edges.jsonl'), jsonl([
    {
      id: 'checkout-payments',
      from: 'checkout',
      to: 'payments-service',
      type: 'DEPENDS_ON',
      evidence: 'Checkout delegates authorization.',
      source_refs: ['src/CheckoutService.ts'],
    },
  ]));
}

// A stand-in for an OpenAI-compatible `/v1/embeddings`: records each request and
// answers with a fixed 4-d vector per input, listed in reverse `index` order.
export function embeddingsStub(status = 200) {
  const requests = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      requests.push({ url: request.url, auth: request.headers.authorization, body: JSON.parse(body) });
      response.writeHead(status, { 'content-type': 'application/json' });
      if (status !== 200) return response.end('{"error":"nope"}');
      const data = JSON.parse(body).input.map((_, index) => ({ index, embedding: [1, index, 0, 0] })).reverse();
      return response.end(JSON.stringify({ data }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${server.address().port}`,
      requests,
      close: () => new Promise((done) => server.close(done)),
    }));
  });
}

export function oneNoteVault(root) {
  write(join(root, 'notes', 'pay.md'), '# 결제 승인\n\n결제 승인 재시도 정책.\n');
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl([{ id: 'pay', path: 'notes/pay.md', title: '결제 승인' }]));
}

const LIBRARY = vectorLibraryPath();
export const noLibrary = LIBRARY && existsSync(LIBRARY) ? false : 'sqlite-vector library absent: set KNOWLEDGE_SQLITE_VECTOR to it';

export function vectorSeed(root) {
  write(join(root, 'notes', 'payments.md'), '# Payments\n\n결제 승인은 PaymentService가 담당한다.\n');
  write(join(root, 'notes', 'shipping.md'), '# Shipping\n\n배송 추적과 택배 상태를 설명한다.\n');
  write(join(root, '_knowledge', 'catalog.jsonl'), jsonl([
    { id: 'payments', path: 'notes/payments.md', title: 'Payment Authorization', summary: '결제 승인 처리' },
    { id: 'shipping', path: 'notes/shipping.md', title: 'Shipping Tracking', summary: '배송 조회' },
  ]));
  write(join(root, '_rag', 'chunks.jsonl'), jsonl([
    { id: 'payment-retry', note_id: 'payments', title: 'Payment retry policy', text: '결제 승인 실패는 세 번 재시도한 뒤 수동 검토 큐로 보낸다.' },
  ]));
  // `bare-node` has no body: it must never get a semantic score.
  write(join(root, '_graph', 'nodes.jsonl'), jsonl([{ id: 'checkout', canonical_name: 'CheckoutService' }, { id: 'bare-node' }]));
}

export async function withLibrary(value, run) {
  const before = process.env.KNOWLEDGE_SQLITE_VECTOR;
  const set = (next) => {
    if (next === undefined) delete process.env.KNOWLEDGE_SQLITE_VECTOR;
    else process.env.KNOWLEDGE_SQLITE_VECTOR = next;
  };
  set(value);
  try {
    return await run();
  } finally {
    set(before);
  }
}

export async function withCache(value, run) {
  const before = process.env.KNOWLEDGE_CACHE;
  const set = (next) => {
    if (next === undefined) delete process.env.KNOWLEDGE_CACHE;
    else process.env.KNOWLEDGE_CACHE = next;
  };
  set(value);
  try {
    return await run();
  } finally {
    set(before);
  }
}
