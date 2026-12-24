// Query embeddings kept across processes, in a disposable file beside the index:
// writing inside the index would drop every held search connection.
// KNOWLEDGE_CACHE=off computes every time and touches no file.
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';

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

/**
 * The stored vector for this question under the index's embedding settings, else
 * `compute()`, stored. A cache fault never fails the call; a compute error does.
 */
export async function cachedQueryEmbedding(database, metadata, text, compute) {
  if (process.env.KNOWLEDGE_CACHE === 'off' || !DatabaseSync) return compute();
  const path = join(dirname(database), FILE);
  // A JSON array keeps the parts apart. The question itself is not stored.
  const key = createHash('sha256').update(JSON.stringify([
    metadata.embedding_provider,
    metadata.embedding_model,
    metadata.embedding_prompt,
    metadata.embedding_dimensions,
    text,
  ])).digest('hex');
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
