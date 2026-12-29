// Graph expansion: the notes beside the best-ranked notes in graph_edges join the
// candidate list. Opt-in (see graphExpandSetting); nothing here runs when off.

import { GRAPH_RRF_WEIGHT } from './knowledge-config.mjs';
import { openGraph } from './knowledge-graphqlite.mjs';
import { RRF_K } from './sqlite-lexical.mjs';

const GRAPH_SEEDS = 5;
const GRAPH_PER_SEED = 8;

// graph node id -> the note it stands for, and the reverse. A node is a note when
// a note document carries its id, else when its note_path / path is that note's
// path. Entity and concept nodes map to no note.
function noteMaps(db) {
  const byId = new Map();
  const byPath = new Map();
  for (const row of db.prepare("SELECT rowid, document_id, path FROM documents WHERE kind = 'note'").all()) {
    const note = { rowid: Number(row.rowid), id: row.document_id, path: row.path };
    byId.set(note.id, note);
    if (note.path) byPath.set(note.path, note);
  }
  const nodeNote = new Map();
  const noteNodes = new Map();
  for (const row of db.prepare('SELECT node_id, properties_json FROM graph_nodes').all()) {
    let note = byId.get(row.node_id);
    if (!note) {
      let properties = {};
      try { properties = JSON.parse(row.properties_json) || {}; } catch { /* a node without usable properties */ }
      const path = properties.note_path ?? properties.path;
      note = typeof path === 'string' ? byPath.get(path) : undefined;
    }
    if (!note) continue;
    nodeNote.set(row.node_id, note);
    if (!noteNodes.has(note.id)) noteNodes.set(note.id, []);
    noteNodes.get(note.id).push(row.node_id);
  }
  return { nodeNote, noteNodes };
}

// Both directions, any relationship type.
function neighbours(db, nodeId) {
  return db.prepare(`SELECT target_node_id AS node FROM graph_edges WHERE source_node_id = ?
    UNION ALL SELECT source_node_id AS node FROM graph_edges WHERE target_node_id = ?`)
    .all(nodeId, nodeId).map((row) => row.node);
}

function degree(db, nodeIds) {
  const count = db.prepare(`SELECT (SELECT count(*) FROM graph_edges WHERE source_node_id = ?)
    + (SELECT count(*) FROM graph_edges WHERE target_node_id = ?) AS count`);
  return nodeIds.reduce((sum, id) => sum + Number(count.get(id, id).count), 0);
}

// Up to GRAPH_PER_SEED notes within `hops` of one seed note, nearest first, then
// higher degree, then id. Hops 1 reads note neighbours only; hops 2 also walks
// through the nodes found at hop 1 (an entity or concept included).
// With `engine` (GraphQLite) the levels come from its Cypher and the order from its
// PageRank instead of the degree.
function seedNeighbours(db, maps, seed, hops, engine) {
  const own = new Set(maps.noteNodes.get(seed) ?? []);
  const level = [];
  if (engine) {
    const seen = new Set(own);
    const per = [...own].map((node) => engine.graph.levels(node, hops));
    for (let hop = 0; hop < hops; hop += 1) {
      const next = [];
      for (const levels of per) {
        for (const other of levels[hop] ?? []) {
          if (seen.has(other)) continue;
          seen.add(other);
          next.push(other);
        }
      }
      level.push(next);
    }
  } else {
    let frontier = [...own];
    const seen = new Set(own);
    for (let hop = 1; hop <= hops; hop += 1) {
      const next = [];
      for (const node of frontier) {
        for (const other of neighbours(db, node)) {
          if (seen.has(other)) continue;
          seen.add(other);
          next.push(other);
        }
      }
      level.push(next);
      frontier = next;
    }
  }
  const found = new Map();
  level.forEach((nodes, index) => {
    for (const node of nodes) {
      const note = maps.nodeNote.get(node);
      if (!note || note.id === seed) continue;
      const entry = found.get(note.id) ?? { note, hop: index + 1, nodes: new Set() };
      entry.nodes.add(node);
      found.set(note.id, entry);
    }
  });
  return [...found.values()]
    .map((entry) => ({
      ...entry,
      degree: engine?.ranks
        ? Math.max(...maps.noteNodes.get(entry.note.id).map((node) => engine.ranks.get(node) ?? 0))
        : degree(db, [...maps.noteNodes.get(entry.note.id)]),
    }))
    .sort((left, right) => (left.hop - right.hop) || (right.degree - left.degree)
      || (left.note.id < right.note.id ? -1 : left.note.id > right.note.id ? 1 : 0))
    .slice(0, GRAPH_PER_SEED);
}

// Adds weight x rrf(position) to every row of each neighbour note, in place, and
// returns the new row items for notes that had none. `ranked` is sorted, so the
// seeds are its first GRAPH_SEEDS distinct notes with a positive score. Rows
// outside the filter are not in `rowsById` and are never added.
function expandGraph(db, ranked, rowsById, setting, env = process.env) {
  const diagnostics = {
    weight: setting.weight, hops: setting.hops, rank: setting.rank, engine: 'sql',
    seeds: [], added: 0, promoted_ids: [],
  };
  let engine = null;
  if (setting.hops === 2 || setting.rank === 'pagerank') {
    const edges = db.prepare('SELECT source_node_id AS source, target_node_id AS target FROM graph_edges').all();
    const graph = openGraph(edges, env);
    if (graph.ok) {
      engine = { graph, ranks: setting.rank === 'pagerank' ? graph.pageRank() : null };
      diagnostics.engine = 'graphqlite';
    } else {
      diagnostics.fallback = graph.reason;
    }
  }
  try {
    return expandWith(db, ranked, rowsById, setting, diagnostics, engine);
  } finally {
    engine?.graph.close();
  }
}

function expandWith(db, ranked, rowsById, setting, diagnostics, engine) {
  const maps = noteMaps(db);
  const seeds = [];
  for (const item of ranked) {
    if (seeds.length >= GRAPH_SEEDS || !(item.score > 0)) break;
    const row = item.row;
    if (!row || row.kind === 'node') continue;
    const id = row.kind === 'note' ? row.document_id : row.note_id;
    if (id && !seeds.includes(id)) seeds.push(id);
  }
  diagnostics.seeds = seeds;
  const seedSet = new Set(seeds);
  const touched = new Map();
  let position = 0;
  for (const seed of seeds) {
    for (const entry of seedNeighbours(db, maps, seed, setting.hops, engine)) {
      const gain = setting.weight / (RRF_K + position + 1);
      position += 1;
      if (seedSet.has(entry.note.id)) continue;
      const hit = touched.get(entry.note.id) ?? { note: entry.note, gain: 0, via: new Set() };
      hit.gain += gain;
      hit.via.add(seed);
      touched.set(entry.note.id, hit);
    }
  }
  const byNote = new Map();
  for (const item of ranked) {
    if (!item.row || item.row.kind === 'node') continue;
    const id = item.row.kind === 'note' ? item.row.document_id : item.row.note_id;
    if (!byNote.has(id)) byNote.set(id, []);
    byNote.get(id).push(item);
  }
  const created = [];
  for (const { note, gain, via } of touched.values()) {
    let rows = byNote.get(note.id);
    if (!rows) {
      const row = rowsById.get(note.rowid);
      if (!row) continue;
      rows = [{ rowid: note.rowid, row, semantic: null, lexicalRank: undefined, promotion: undefined, score: 0 }];
      created.push(rows[0]);
    }
    for (const item of rows) {
      item.score += gain;
      item.graphExpanded = { via: [...via], hops: setting.hops };
    }
    diagnostics.promoted_ids.push(note.id);
  }
  diagnostics.added = diagnostics.promoted_ids.length;
  return { created, diagnostics };
}

export { GRAPH_PER_SEED, GRAPH_RRF_WEIGHT, GRAPH_SEEDS, expandGraph };
