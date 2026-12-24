// Stored vectors and their similarity, through sqlite-vector or in JavaScript.
import { basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadVector, vectorLibraryPath } from './knowledge-vector.mjs';
import { openSqlite } from './sqlite-db.mjs';

function vectorBuffer(vector) {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
}

function bufferVector(value) {
  const bytes = Buffer.from(value);
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return new Float32Array(copy);
}

function cosine(left, right) {
  if (left.length !== right.length) return null;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftNorm += left[index] * left[index];
    rightNorm += right[index] * right[index];
  }
  if (!leftNorm || !rightNorm) return 0;
  return dot / Math.sqrt(leftNorm * rightNorm);
}

// sqlite-vector: an int8 copy of documents.embedding, made by the extension, orders
// every row and the best are rescored with the float cosine. Without it, or without
// the metadata a build writes last, the JS cosine answers.
const RESCORE_DEPTH = 400;
const NOT_BUILT = 'index built without sqlite-vector: run index again';
const INSTALLER = fileURLToPath(new URL('./knowledge-vector.mjs', import.meta.url));

function initVector(db, dimensions) {
  db.prepare("SELECT vector_init('documents', 'embedding', ?)")
    .get(`dimension=${dimensions},type=FLOAT32,distance=COSINE`);
}

// Whether the library loads at all, asked of a database that holds nothing.
function probeVector() {
  const db = openSqlite(':memory:', { allowExtension: true });
  try {
    return loadVector(db);
  } finally {
    db.close();
  }
}

// What index and status say about the extension, and how to get it.
function vectorSummary(loaded, built) {
  const path = vectorLibraryPath();
  let reason = built ? null : NOT_BUILT;
  let install = null;
  if (loaded.reason === 'off') {
    reason = 'sqlite-vector is off (KNOWLEDGE_SQLITE_VECTOR=off)';
  } else if (loaded.reason === 'not-installed' && basename(path) !== basename(vectorLibraryPath({}))) {
    // ensureVector skips such an override, and the install command writes another name.
    reason = `sqlite-vector is not installed: no file at ${path}; nothing installs a file of that name, KNOWLEDGE_SQLITE_VECTOR must name a file called ${basename(vectorLibraryPath({}))}`;
  } else if (loaded.reason === 'not-installed') {
    reason = `sqlite-vector is not installed: no file at ${path}; the next index tries to install it, or run the command below`;
    const where = process.env.KNOWLEDGE_SQLITE_VECTOR ? ` "${dirname(path)}"` : '';
    install = `node "${INSTALLER}" install${where}`;
  } else if (!loaded.loaded) {
    reason = `sqlite-vector failed to load: ${loaded.error}`;
  }
  return { state: reason ? 'js' : 'sqlite-vector', reason, install };
}

// Runs after the content is committed: a failure leaves the index to the JS path.
function quantizeIndex(db, dimensions, bodyless) {
  const loaded = loadVector(db);
  if (!loaded.loaded) return vectorSummary(loaded, false);
  try {
    initVector(db, dimensions);
    db.prepare("SELECT vector_quantize('documents', 'embedding', 'qtype=INT8')").get();
    db.prepare("INSERT INTO metadata(key, value) VALUES ('vector_index', 'int8'), ('vector_bodyless', ?)")
      .run(JSON.stringify(bodyless));
    return vectorSummary(loaded, true);
  } catch (error) {
    return { state: 'js', reason: `sqlite-vector quantize failed: ${error.message}`, install: null };
  }
}

// Extension state of one search connection: init and preload happen once.
function openVector(db, metadata) {
  const built = metadata.vector_index === 'int8';
  const loaded = built ? loadVector(db) : probeVector();
  if (!loaded.loaded || !built) {
    return { ready: false, reason: vectorSummary(loaded, built).reason, error: loaded.error };
  }
  try {
    initVector(db, metadata.embedding_dimensions);
    db.prepare("SELECT vector_quantize_preload('documents', 'embedding')").get();
    return { ready: true, bodyless: new Set(JSON.parse(metadata.vector_bodyless)) };
  } catch (error) {
    return { ready: false, reason: `sqlite-vector failed: ${error.message}`, error: error.message };
  }
}

// Order past RESCORE_DEPTH is the int8 order, so it is approximate on larger vaults.
function vectorScores(db, queryVector, rowsById, bodyless) {
  const best = (left, right) => (right.score - left.score) || (left.rowid - right.rowid);
  const scored = db.prepare("SELECT id AS rowid, distance FROM vector_quantize_scan('documents', 'embedding', ?)")
    .all(vectorBuffer(queryVector))
    .filter((row) => rowsById.has(row.rowid) && !bodyless.has(row.rowid))
    .map((row) => ({ rowid: row.rowid, score: 1 - row.distance }))
    .sort(best);
  const head = scored.slice(0, RESCORE_DEPTH).map((item) => item.rowid);
  const exact = db.prepare(`SELECT rowid, embedding FROM documents WHERE rowid IN (${head.map(() => '?').join(', ')})`)
    .all(...head)
    .map((row) => ({ rowid: row.rowid, score: cosine(queryVector, bufferVector(row.embedding)) }))
    .sort(best);
  return [...exact, ...scored.slice(RESCORE_DEPTH)];
}

function jsScores(db, queryVector, filter) {
  return db.prepare(`SELECT rowid, text, embedding FROM documents d WHERE 1 = 1${filter.sql}`).all(...filter.params)
    .filter((row) => String(row.text || '').trim())
    .map((row) => ({ rowid: Number(row.rowid), score: cosine(queryVector, bufferVector(row.embedding)) }))
    .filter((item) => item.score !== null)
    .sort((left, right) => right.score - left.score);
}

export {
  INSTALLER,
  bufferVector,
  cosine,
  jsScores,
  openVector,
  probeVector,
  quantizeIndex,
  vectorBuffer,
  vectorScores,
  vectorSummary,
};
