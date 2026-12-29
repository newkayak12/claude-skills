// Query embeddings kept across processes, in a disposable file beside the index:
// writing inside the index would drop every held search connection.
// KNOWLEDGE_CACHE=off computes every time and touches no file.
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { redkaFor } from './knowledge-redka.mjs';

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {}

const FILE = 'query-embeddings.sqlite';
const MAX_ROWS = 10_000;

// One held connection per cache file and process.
const held = new Map();

function fileStamp(path) {
  const file = statSync(path, { throwIfNoEntry: false });
  return file && `${file.dev}:${file.ino}:${file.birthtimeMs}`;
}

function drop(path) {
  held.get(path)?.db.close();
  held.delete(path);
}

function openCache(path) {
  const entry = held.get(path);
  if (entry && entry.stamp === fileStamp(path)) return entry.db;
  drop(path);
  const db = new DatabaseSync(path);
  try {
    // Short, so a locked cache delays a search only briefly. The wait can still
    // exceed computing a hash vector.
    db.exec('PRAGMA busy_timeout = 50');
    db.exec('CREATE TABLE IF NOT EXISTS embeddings (key TEXT PRIMARY KEY, vector BLOB NOT NULL)');
  } catch (error) {
    db.close();
    throw error;
  }
  held.set(path, { db, stamp: fileStamp(path) });
  return db;
}

const TTL_SECONDS = 7 * 24 * 3600;

/**
 * KNOWLEDGE_CACHE=redka only: {get(key), set(key, bytes)} on a Redka server beside
 * the index, else null (any other setting, or Redka absent or failed: the caller
 * keeps today's path). A fault in get or set is swallowed: a cache never fails a call.
 * The evidence probes live in a folder of their own and keep the sqlite file.
 */
export async function redkaCache(database, env = process.env) {
  const dir = dirname(database);
  if (env.KNOWLEDGE_CACHE !== 'redka' || basename(dir) === 'evidence-probes') return null;
  const server = await redkaFor(dir, env);
  if (!server) return null;
  return {
    get: (key) => server.client.send('GET', key),
    async set(key, bytes) {
      try { await server.client.send('SET', key, bytes, 'EX', TTL_SECONDS); } catch {}
    },
  };
}

/**
 * The stored vector for this question under the index's embedding settings, else
 * `compute()`, stored. A cache fault never fails the call; a compute error does.
 */
export async function cachedQueryEmbedding(database, metadata, text, compute) {
  if (process.env.KNOWLEDGE_CACHE === 'off') return compute();
  // A JSON array keeps the parts apart. The question itself is not stored.
  const key = createHash('sha256').update(JSON.stringify([
    metadata.embedding_provider,
    metadata.embedding_model,
    metadata.embedding_prompt,
    metadata.embedding_dimensions,
    text,
  ])).digest('hex');
  const redka = await redkaCache(database);
  if (redka) {
    const size = Number(metadata.embedding_dimensions) * 4;
    try {
      const stored = await redka.get(`emb:${key}`);
      if (stored?.byteLength === size) return new Float32Array(Uint8Array.from(stored).buffer);
    } catch {}
    const vector = await compute();
    await redka.set(`emb:${key}`, Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength));
    return vector;
  }
  if (!DatabaseSync) return compute();
  const path = join(dirname(database), FILE);
  try {
    const row = openCache(path).prepare('SELECT vector FROM embeddings WHERE key = ?').get(key);
    if (row?.vector.byteLength === Number(metadata.embedding_dimensions) * 4) {
      return new Float32Array(Uint8Array.from(row.vector).buffer);
    }
  } catch {
    drop(path);
    return compute();
  }
  const vector = await compute();
  try {
    const db = openCache(path);
    db.prepare('INSERT OR REPLACE INTO embeddings(key, vector) VALUES (?, ?)')
      .run(key, new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength));
    // rowid grows with every insert, so this removes the oldest rows.
    db.prepare('DELETE FROM embeddings WHERE rowid <= (SELECT max(rowid) FROM embeddings) - ?').run(MAX_ROWS);
  } catch {
    drop(path);
  }
  return vector;
}
