// The SQLite runtime, the index schema and the connections that read it.
import { existsSync, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { findKnowledgeRoot } from './knowledge-paths.mjs';
import { vectorLibraryPath } from './knowledge-vector.mjs';

let DatabaseSync = null;
let sqliteLoadError = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch (error) {
  sqliteLoadError = error;
}

const RUNTIME_HINT = 'Requires Node 24+, or Node 22.5-23 with --experimental-sqlite and an FTS5-enabled SQLite build. '
  + 'The bundled Docker image (knowledge/compose.yaml) provides a working runtime.';

function openSqlite(path, options = undefined) {
  if (!DatabaseSync) {
    throw new Error(`node:sqlite is unavailable (${sqliteLoadError?.message || 'unknown error'}). ${RUNTIME_HINT}`);
  }
  const db = options ? new DatabaseSync(path, options) : new DatabaseSync(path);
  // Wait out another process's rebuild. The `timeout` option needs Node 22.16; the pragma does not.
  db.exec('PRAGMA busy_timeout = 5000');
  return db;
}

const DEFAULT_DB = '.knowledge/knowledge.sqlite';
const SCHEMA_VERSION = '5';

function resolveDbPath(root, dbPath = null) {
  const configured = dbPath || process.env.KNOWLEDGE_DB_PATH || DEFAULT_DB;
  return isAbsolute(configured) ? resolve(configured) : resolve(root, configured);
}

function createSchema(db) {
  try {
    createSchemaTables(db);
  } catch (error) {
    if (/fts5/i.test(error.message)) {
      throw new Error(`This runtime's bundled SQLite has no FTS5 module, so the full-text index cannot be created (${error.message}). ${RUNTIME_HINT}`);
    }
    throw error;
  }
}

function createSchemaTables(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    -- The caller commits after the content: a reader sees the old index or the new one.
    BEGIN IMMEDIATE;
    DROP TABLE IF EXISTS metadata;
    DROP TABLE IF EXISTS documents;
    DROP TABLE IF EXISTS graph_nodes;
    DROP TABLE IF EXISTS graph_edges;
    DROP TABLE IF EXISTS documents_fts;
    DROP TABLE IF EXISTS documents_trgm;
    DROP TABLE IF EXISTS document_relations;
    DROP TABLE IF EXISTS vector0_documents_embedding;
    DROP TABLE IF EXISTS _sqliteai_vector;
    DROP TABLE IF EXISTS vocab;

    CREATE TABLE metadata (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE documents (
      rowid INTEGER PRIMARY KEY,
      kind TEXT NOT NULL,
      document_id TEXT NOT NULL,
      note_id TEXT,
      path TEXT,
      title TEXT,
      section TEXT,
      text TEXT NOT NULL,
      terms TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      source_ref TEXT,
      domain TEXT,
      metadata_json TEXT NOT NULL,
      text_hash TEXT NOT NULL DEFAULT '',
      embedding BLOB NOT NULL,
      -- What the metadata filters read (sqlite-filter.mjs); the last two are JSON arrays.
      filter_type TEXT,
      filter_date TEXT,
      filter_tags TEXT,
      filter_source_kinds TEXT,
      UNIQUE(kind, document_id)
    );
    CREATE VIRTUAL TABLE documents_fts USING fts5(
      title,
      terms,
      body,
      content='documents',
      content_rowid='rowid',
      tokenize='unicode61 remove_diacritics 2'
    );
    CREATE VIRTUAL TABLE documents_trgm USING fts5(
      title,
      terms,
      body,
      content='documents',
      content_rowid='rowid',
      tokenize='trigram'
    );
    CREATE TABLE document_relations (
      document_rowid INTEGER NOT NULL,
      relation_type TEXT NOT NULL,
      participant_note_id TEXT NOT NULL,
      PRIMARY KEY (document_rowid, participant_note_id)
    );
    CREATE TABLE graph_nodes (
      node_id TEXT PRIMARY KEY,
      canonical_name TEXT,
      label TEXT,
      aliases_json TEXT NOT NULL,
      properties_json TEXT NOT NULL,
      -- Derived at index time for graph expansion (sqlite-index.mjs).
      note_id TEXT,
      degree INTEGER NOT NULL,
      specificity REAL NOT NULL
    );
    CREATE TABLE graph_edges (
      edge_id TEXT PRIMARY KEY,
      source_node_id TEXT NOT NULL,
      target_node_id TEXT NOT NULL,
      relationship_type TEXT NOT NULL,
      evidence TEXT,
      source_refs_json TEXT NOT NULL,
      properties_json TEXT NOT NULL,
      kind TEXT NOT NULL
    );
    CREATE INDEX graph_edges_source_idx ON graph_edges(source_node_id);
    CREATE INDEX graph_edges_target_idx ON graph_edges(target_node_id);
    CREATE INDEX documents_kind_idx ON documents(kind);
    CREATE INDEX document_relations_participant_idx ON document_relations(participant_note_id);
  `);
}

// An index built before graph kind and specificity were stored has the same schema
// version but not the columns.
function hasGraphColumns(db) {
  return db.prepare('PRAGMA table_info(graph_edges)').all().some((column) => column.name === 'kind');
}

function readMetadata(db) {
  return Object.fromEntries(db.prepare('SELECT key, value FROM metadata').all().map((row) => [row.key, row.value]));
}

function openIndex(inputRoot, dbPath = null, extra = {}) {
  const root = findKnowledgeRoot(inputRoot);
  const database = resolveDbPath(root, dbPath);
  if (!existsSync(database)) {
    throw new Error(`SQLite knowledge index not found: ${database}. Run knowledge_index first.`);
  }
  const db = openSqlite(database, { readOnly: true, ...extra });
  const version = readMetadata(db).schema_version;
  if (version !== SCHEMA_VERSION) {
    db.close();
    throw new Error(`SQLite knowledge index at ${database} uses schema ${version || 'unknown'}, but this build requires ${SCHEMA_VERSION}. Run knowledge_index to rebuild.`);
  }
  return { root, database, db };
}

// One search connection per database and process, so the extension is set up once.
const heldIndexes = new Map();

// Changes when another connection, in any process, commits.
function dataVersion(db) {
  return db.prepare('PRAGMA data_version').get().data_version;
}

function heldIndex(inputRoot, dbPath = null) {
  const root = findKnowledgeRoot(inputRoot);
  const database = resolveDbPath(root, dbPath);
  const file = statSync(database, { throwIfNoEntry: false });
  const stamp = `${file?.dev}:${file?.ino}:${file?.birthtimeMs}:${file?.mtimeMs}:${vectorLibraryPath()}`;
  let entry = heldIndexes.get(database);
  if (entry && (entry.stamp !== stamp || dataVersion(entry.db) !== entry.version)) {
    entry.db.close();
    heldIndexes.delete(database);
    entry = undefined;
  }
  if (!entry) {
    const { db } = openIndex(root, database, { allowExtension: true });
    const version = dataVersion(db);
    entry = { db, stamp, version, metadata: readMetadata(db), vector: null };
    heldIndexes.set(database, entry);
  }
  return { root, database, entry };
}

// Closes the held connection of a database that is about to be removed.
function releaseIndex(database) {
  heldIndexes.get(database)?.db.close();
  heldIndexes.delete(database);
}

// A read transaction whose snapshot is the one the held connection was set up on.
function beginRead(inputRoot, dbPath) {
  for (;;) {
    const { entry } = heldIndex(inputRoot, dbPath);
    entry.db.exec('BEGIN');
    if (dataVersion(entry.db) === entry.version) return entry;
    entry.db.exec('COMMIT');
  }
}

export {
  SCHEMA_VERSION,
  beginRead,
  createSchema,
  hasGraphColumns,
  heldIndex,
  openIndex,
  openSqlite,
  readMetadata,
  releaseIndex,
  resolveDbPath,
};
