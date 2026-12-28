// Store access: plain reads over a built index (one document, graph neighbours,
// listings, status), and dispatch of the public calls to a store's backend.
import { existsSync, statSync } from 'node:fs';
import { backendFor, registerBackend, sizeAdvice } from './knowledge-backend.mjs';
import { findKnowledgeRoot, hasArtifacts, readStoreConfig } from './knowledge-paths.mjs';
import { openIndex, openSqlite, readMetadata, resolveDbPath } from './sqlite-db.mjs';
import { dedupFolded, dedupStale } from './sqlite-dedup.mjs';
import { activeFilters, hasFilterColumns, requireFilterColumns } from './sqlite-filter.mjs';
import { collectKnowledge, sqliteBuildIndex } from './sqlite-index.mjs';
import { FILTERABLE_METADATA, documentFilter } from './sqlite-lexical.mjs';
import { sqliteSearch } from './sqlite-search.mjs';
import { probeVector, vectorSummary } from './sqlite-vector.mjs';

function sqliteGet(inputRoot, id, options = {}) {
  if (!String(id || '').trim()) throw new Error('id is required');
  const { root, database, db } = openIndex(inputRoot, options.db);
  try {
    const rows = db.prepare(`
      SELECT kind, document_id AS id, note_id, path, title, section, text,
             source_ref, domain, metadata_json
      FROM documents
      WHERE document_id = ? ${options.kind ? 'AND kind = ?' : ''}
      ORDER BY CASE kind WHEN 'chunk' THEN 0 WHEN 'note' THEN 1 ELSE 2 END
    `).all(id, ...(options.kind ? [options.kind] : []));
    return {
      root,
      database,
      results: rows.map((row) => ({ ...row, metadata: JSON.parse(row.metadata_json), metadata_json: undefined })),
    };
  } finally {
    db.close();
  }
}

function sqliteNeighbors(inputRoot, query, options = {}) {
  if (!String(query || '').trim()) throw new Error('node query is required');
  const limit = Math.min(100, Math.max(1, Number(options.limit) || 25));
  const direction = options.direction || 'both';
  if (!['in', 'out', 'both'].includes(direction)) throw new Error('direction must be in, out, or both');
  const { root, database, db } = openIndex(inputRoot, options.db);
  try {
    const exact = db.prepare(`
      SELECT * FROM graph_nodes
      WHERE node_id = ? OR lower(canonical_name) = lower(?)
      LIMIT 1
    `).get(query, query);
    const node = exact || db.prepare(`
      SELECT * FROM graph_nodes
      WHERE lower(canonical_name) LIKE lower(?) OR lower(aliases_json) LIKE lower(?)
      ORDER BY canonical_name
      LIMIT 1
    `).get(`%${query}%`, `%${query}%`);
    if (!node) return { root, database, query, node: null, edges: [] };

    const clauses = [];
    const params = [];
    if (direction === 'out' || direction === 'both') {
      clauses.push('source_node_id = ?');
      params.push(node.node_id);
    }
    if (direction === 'in' || direction === 'both') {
      clauses.push('target_node_id = ?');
      params.push(node.node_id);
    }
    let sql = `SELECT * FROM graph_edges WHERE (${clauses.join(' OR ')})`;
    if (options.relationship) {
      sql += ' AND relationship_type = ?';
      params.push(options.relationship);
    }
    sql += ' ORDER BY relationship_type, source_node_id, target_node_id LIMIT ?';
    params.push(limit);
    const edges = db.prepare(sql).all(...params);
    const nodeIds = [...new Set(edges.flatMap((edge) => [edge.source_node_id, edge.target_node_id]))];
    const related = new Map();
    const getNode = db.prepare('SELECT * FROM graph_nodes WHERE node_id = ?');
    for (const nodeId of nodeIds) {
      const found = getNode.get(nodeId);
      if (found) related.set(nodeId, found);
    }
    const shapeNode = (value) => value ? ({
      id: value.node_id,
      canonical_name: value.canonical_name,
      label: value.label,
      aliases: JSON.parse(value.aliases_json),
    }) : null;
    return {
      root,
      database,
      query,
      node: shapeNode(node),
      edges: edges.map((edge) => ({
        id: edge.edge_id,
        source: shapeNode(related.get(edge.source_node_id)) || { id: edge.source_node_id },
        target: shapeNode(related.get(edge.target_node_id)) || { id: edge.target_node_id },
        relationship_type: edge.relationship_type,
        evidence: edge.evidence,
        source_refs: JSON.parse(edge.source_refs_json),
      })),
    };
  } finally {
    db.close();
  }
}

function listDocuments(inputRoot, options = {}) {
  const limit = Math.min(500, Math.max(1, Number(options.limit) || 50));
  const applied = activeFilters(options);
  const filter = documentFilter(options);
  if (!filter.params.length) throw new Error('list requires at least one filter: --kind, --domain, --doc-type, --section, --path-prefix, --tags, --type, --date-from, --date-to, or --source-kind');
  const { root, database, db } = openIndex(inputRoot, options.db);
  try {
    requireFilterColumns(db, applied);
    const rows = db.prepare(`
      SELECT kind, document_id AS id, note_id, path, title, section, domain, metadata_json
      FROM documents d WHERE 1 = 1${filter.sql}
      ORDER BY path, rowid
      LIMIT ?
    `).all(...filter.params, limit);
    return {
      root,
      database,
      filters: applied,
      total: rows.length,
      results: rows.map(({ metadata_json: metadataJson, ...row }) => {
        const metadata = JSON.parse(metadataJson);
        return { ...row, doc_type: metadata.doc_type ?? metadata.metadata?.doc_type ?? null };
      }),
    };
  } finally {
    db.close();
  }
}

function sqliteStatus(inputRoot, options = {}) {
  const root = findKnowledgeRoot(inputRoot);
  const database = resolveDbPath(root, options.db);
  const vectorStatus = (built) => vectorSummary(probeVector(), built);
  if (!existsSync(database)) {
    return { root, database, exists: false, stale: hasArtifacts(root), backend: 'sqlite', vector: vectorStatus(false) };
  }
  const db = openSqlite(database, { readOnly: true });
  try {
    // The bodyless rowids and duplicate groups are the engine's own bookkeeping.
    const { vector_bodyless: _bodyless, dedup_groups: dedupGroups, ...metadata } = readMetadata(db);
    const counts = Object.fromEntries(
      db.prepare('SELECT kind, count(*) AS count FROM documents GROUP BY kind').all()
        .map((row) => [row.kind, Number(row.count)]),
    );
    const graph = {
      nodes: Number(db.prepare('SELECT count(*) AS count FROM graph_nodes').get().count),
      edges: Number(db.prepare('SELECT count(*) AS count FROM graph_edges').get().count),
    };
    let currentFingerprint = null;
    try { currentFingerprint = collectKnowledge(root).fingerprint; } catch {}
    return {
      root,
      database,
      exists: true,
      stale: (currentFingerprint !== null && currentFingerprint !== metadata.source_fingerprint)
        || dedupStale(root, metadata),
      metadata,
      counts,
      ...(dedupGroups ? { dedup_folded: dedupFolded({ dedup_groups: dedupGroups }) } : {}),
      graph,
      filters: {
        column: ['kind', 'domain', 'path-prefix',
          ...(hasFilterColumns(db) ? ['tags', 'type', 'date-from', 'date-to', 'source-kind'] : [])],
        metadata: Object.values(FILTERABLE_METADATA),
        metadata_keys_seen: db.prepare(`
          SELECT DISTINCT j.key FROM documents, json_each(documents.metadata_json) j
          WHERE j.type NOT IN ('object', 'array') ORDER BY j.key
        `).all().map((row) => row.key),
      },
      bytes: statSync(database).size,
      backend: 'sqlite',
      vector: vectorStatus(metadata.vector_index === 'int8'),
      size: sizeAdvice(
        Object.values(counts).reduce((sum, count) => sum + count, 0),
        [database, `${database}-wal`].filter(existsSync).reduce((sum, path) => sum + statSync(path).size, 0),
        readStoreConfigSafe(root),
      ),
    };
  } finally {
    db.close();
  }
}

function readStoreConfigSafe(root) {
  try {
    return readStoreConfig(root);
  } catch {
    return {};
  }
}

registerBackend('sqlite', {
  index: sqliteBuildIndex,
  search: sqliteSearch,
  get: sqliteGet,
  neighbors: sqliteNeighbors,
  status: sqliteStatus,
});

// The public entry points keep their names and return shapes; each asks the
// store which backend it uses.
const backendOf = (inputRoot, options) => backendFor(findKnowledgeRoot(inputRoot), options);
function buildIndex(inputRoot, options = {}) {
  return backendOf(inputRoot, options).index(inputRoot, options);
}
function searchIndex(inputRoot, query, options = {}) {
  return backendOf(inputRoot, options).search(inputRoot, query, options);
}
function getDocument(inputRoot, id, options = {}) {
  return backendOf(inputRoot, options).get(inputRoot, id, options);
}
function graphNeighbors(inputRoot, query, options = {}) {
  return backendOf(inputRoot, options).neighbors(inputRoot, query, options);
}
function indexStatus(inputRoot, options = {}) {
  return backendOf(inputRoot, options).status(inputRoot, options);
}

export { buildIndex, getDocument, graphNeighbors, indexStatus, listDocuments, searchIndex };
