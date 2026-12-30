// Graph expansion: spreading activation from the best results over the stored
// graph, a vector judge for what it reaches, and places at the end of the result
// window. Opt-in (see graphExpandSetting); nothing here runs when off.

import { openGraph } from './knowledge-graphqlite.mjs';
import { hasGraphColumns } from './sqlite-db.mjs';
import { occursIn, words } from './sqlite-ontology.mjs';
import { bufferVector, cosine } from './sqlite-vector.mjs';

const GRAPH_SEEDS = 5;
const TYPED_SEEDS = 5;
const GRAPH_CANDIDATES = 50;
const GRAPH_KEEP = 2;
// Results 1 to PROTECTED never move.
const PROTECTED = 5;
const RESTART = 0.5;
const NO_COLUMNS = 'index has no graph columns: run knowledge_index again (embeddings are reused)';

// The note a document belongs to; a graph-node document belongs to none.
function noteIdOf(row) {
  if (!row || row.kind === 'node') return null;
  return row.note_id || (row.kind === 'note' ? row.document_id : null);
}

// --- the graph ---------------------------------------------------------------

// `edges` are the walked ones only, both directions.
function buildGraph(nodeRows, edges) {
  const beside = new Map();
  for (const { source, target } of edges) {
    if (source === target) continue;
    for (const [node, other] of [[source, target], [target, source]]) {
      if (!beside.has(node)) beside.set(node, new Set());
      beside.get(node).add(other);
    }
  }
  return { nodes: new Map(nodeRows.map((row) => [row.node_id, row])), beside, edges };
}

function readGraph(db) {
  return buildGraph(
    db.prepare('SELECT node_id, canonical_name, label, aliases_json, note_id, specificity FROM graph_nodes').all(),
    db.prepare("SELECT source_node_id AS source, target_node_id AS target FROM graph_edges WHERE kind != 'structural'").all(),
  );
}

// An edge end without a node row has no stored specificity and no note.
const specificity = (graph, id) => graph.nodes.get(id)?.specificity ?? 1 / Math.max(1, graph.beside.get(id)?.size ?? 0);
const noteOf = (graph, id) => graph.nodes.get(id)?.note_id ?? null;

// Neighbour sets, from GraphQLite when KNOWLEDGE_GRAPHQLITE names a library that
// works, else from the edges in memory.
function neighbourReader(graph, env) {
  const js = (id) => [...(graph.beside.get(id) ?? [])];
  const named = env.KNOWLEDGE_GRAPHQLITE;
  const plain = { engine: 'js', of: js, close() {} };
  if (!named || named === 'off') return plain;
  const opened = openGraph(graph.edges, env);
  if (!opened.ok) return { ...plain, fallback: opened.reason };
  const reader = {
    engine: 'graphqlite',
    close: () => opened.close(),
    of(id) {
      if (reader.engine === 'graphqlite') {
        try {
          return opened.levels(id, 1)[0].filter((other) => other !== id);
        } catch (error) {
          reader.engine = 'js';
          reader.fallback = `graphqlite failed: ${error.message}`;
        }
      }
      return js(id);
    },
  };
  return reader;
}

// Non-note nodes whose name or an alias occurs in the query, most specific first.
function matchedNodes(graph, query) {
  const asked = words(query);
  const named = (name) => {
    const term = words(String(name ?? '')).join(' ');
    return Boolean(term) && occursIn(asked, term);
  };
  return [...graph.nodes.values()]
    .filter((node) => String(node.label).toLowerCase() !== 'note' && (node.note_id || graph.beside.has(node.node_id))
      && [node.canonical_name, ...JSON.parse(node.aliases_json)].some(named))
    .sort((left, right) => (right.specificity - left.specificity) || (left.node_id < right.node_id ? -1 : 1));
}

// The start of the walk: the nodes of the first GRAPH_SEEDS window notes and up
// to TYPED_SEEDS matched typed nodes, weighted by specificity, summing to 1. A
// typed node that is a note outside the window is also a candidate (`matched`).
function seedNodes(graph, query, windowNotes, present) {
  const notes = new Set(windowNotes.slice(0, GRAPH_SEEDS));
  const from = new Map();
  for (const node of graph.nodes.values()) {
    if (notes.has(node.note_id)) from.set(node.node_id, specificity(graph, node.node_id));
  }
  const typed = matchedNodes(graph, query).filter((node) => !from.has(node.node_id)).slice(0, TYPED_SEEDS);
  for (const node of typed) from.set(node.node_id, specificity(graph, node.node_id));
  const total = [...from.values()].reduce((sum, value) => sum + value, 0);
  for (const [id, weight] of from) from.set(id, weight / total);
  const matched = new Map();
  for (const { node_id: id, note_id: note } of typed) {
    if (!note || present.has(note)) continue;
    const entry = matched.get(note) ?? { mass: 0, nodes: new Map() };
    entry.mass += from.get(id);
    entry.nodes.set(id, from.get(id));
    matched.set(note, entry);
  }
  return { from, typed: typed.map((node) => node.node_id), matched };
}

// --- the walk ----------------------------------------------------------------

// One hop of personalised PageRank from `from` (node -> mass). Weighting by
// specificity makes a hub weaker both as sender and as receiver. A node without
// a note is a bridge: walked through once, at no hop cost. Returns the notes
// reached, note -> {mass, nodes}; `visited` gains every node reached.
function spread(graph, from, neighbours, visited) {
  const reached = new Map();
  const pass = (node, mass) => {
    const beside = neighbours(node);
    const total = beside.reduce((sum, id) => sum + specificity(graph, id), 0);
    for (const other of beside) {
      if (visited.has(other)) continue;
      reached.set(other, (reached.get(other) ?? 0) + (RESTART * mass * specificity(graph, other)) / total);
    }
  };
  for (const [node, mass] of from) pass(node, mass);
  const bridges = [...reached].filter(([id]) => !noteOf(graph, id));
  for (const [id] of bridges) visited.add(id);
  for (const [id, mass] of bridges) pass(id, mass);
  const notes = new Map();
  for (const [id, mass] of reached) {
    visited.add(id);
    const note = noteOf(graph, id);
    if (!note) continue;
    const entry = notes.get(note) ?? { mass: 0, nodes: new Map() };
    entry.mass += mass;
    entry.nodes.set(id, mass);
    notes.set(note, entry);
  }
  return notes;
}

// Walks `hops` hops and judges what each reaches: `evidence(note)` gives
// {cos, rank, ...} or {reason}. A hop starts from the previous hop's survivors.
// Every note reached outside `present` ends in `survivors` or `dropped`.
function walkAndJudge({
  graph, from, matched = new Map(), present, hops, minCos, evidence, byRank, env = process.env,
}) {
  // hash cosines are noise, so there the first-pass rank orders.
  const best = (left, right) => (byRank ? left.rank - right.rank : 0)
    || (right.cos - left.cos) || (left.id < right.id ? -1 : 1);
  const seen = new Set(present);
  const visited = new Set(from.keys());
  const passed = [];
  const dropped = [];
  const trail = [];
  const drop = (id, reason) => dropped.push({ id, reason });
  const reader = neighbourReader(graph, env);
  try {
    let frontier = from;
    for (let hop = 1; hop <= hops; hop += 1) {
      const notes = spread(graph, frontier, (id) => reader.of(id), visited);
      for (const [id, { mass, nodes }] of hop === 1 ? matched : []) {
        const entry = notes.get(id) ?? { mass: 0, nodes: new Map() };
        notes.set(id, { mass: entry.mass + mass, nodes: new Map([...entry.nodes, ...nodes]) });
      }
      const fresh = [...notes]
        .filter(([id]) => !seen.has(id))
        .sort(([a, left], [b, right]) => (right.mass - left.mass) || (a < b ? -1 : 1));
      const passing = [];
      fresh.forEach(([id, { nodes }], position) => {
        seen.add(id);
        if (position >= GRAPH_CANDIDATES) return drop(id, 'activation_cut');
        const found = evidence(id);
        if (found.reason) return drop(id, found.reason);
        if (found.cos < minCos) return drop(id, 'min_cos');
        return passing.push({ ...found, id, hop, nodes });
      });
      passing.sort(best);
      const kept = passing.slice(0, GRAPH_KEEP);
      for (const { id } of passing.slice(GRAPH_KEEP)) drop(id, 'top_k');
      trail.push({ candidates: fresh.length, kept: kept.length });
      passed.push(...kept);
      if (!kept.length) break;
      frontier = new Map(kept.flatMap((item) => [...item.nodes]));
    }
  } finally {
    reader.close();
  }
  passed.sort(best);
  for (const { id } of passed.slice(GRAPH_KEEP)) drop(id, 'top_k');
  return {
    survivors: passed.slice(0, GRAPH_KEEP),
    hops: trail,
    dropped,
    engine: reader.engine,
    ...(reader.fallback ? { fallback: reader.fallback } : {}),
  };
}

// --- the judge's evidence ----------------------------------------------------

// note id -> its best row by float cosine among the note and chunk rows inside
// the filter (`rowsById`), with its best first-pass rank and the result item.
// Rows that already carry their vector are not read again.
function noteEvidence({ db, rowsById, ranked, queryVector }) {
  let byNote;
  const positions = new Map();
  const hits = new Map(ranked.map((item) => [item.rowid, item]));
  ranked.forEach((item, position) => {
    const id = noteIdOf(item.row);
    if (id && !positions.has(id)) positions.set(id, position);
  });
  const found = new Map();
  const judge = (noteId) => {
    if (!byNote) {
      byNote = new Map();
      for (const [rowid, row] of rowsById) {
        const id = noteIdOf(row);
        if (!id) continue;
        if (!byNote.has(id)) byNote.set(id, []);
        byNote.get(id).push(rowid);
      }
    }
    const rowids = byNote.get(noteId);
    if (!rowids) return { reason: 'filter' };
    const rows = rowsById.get(rowids[0]).embedding !== undefined
      ? rowids.map((rowid) => ({ ...rowsById.get(rowid), rowid }))
      : db.prepare('SELECT rowid, text, embedding FROM documents WHERE rowid IN (SELECT value FROM json_each(?))')
        .all(JSON.stringify(rowids));
    let best = null;
    for (const row of rows) {
      if (!row.embedding || !String(row.text || '').trim()) continue;
      const cos = cosine(queryVector, bufferVector(row.embedding));
      if (cos !== null && (!best || cos > best.cos)) best = { rowid: Number(row.rowid), cos };
    }
    if (!best) return { reason: 'no_vector' };
    const hit = hits.get(best.rowid);
    return {
      ...best,
      rank: positions.get(noteId) ?? Infinity,
      item: {
        rowid: best.rowid,
        row: rowsById.get(best.rowid),
        semantic: best.cos,
        lexicalRank: hit?.lexicalRank,
        promotion: undefined,
        score: hit?.score ?? 0,
      },
    };
  };
  return (noteId) => {
    if (!found.has(noteId)) found.set(noteId, judge(noteId));
    return found.get(noteId);
  };
}

// --- the search step ---------------------------------------------------------

// auto opens when the two best notes of the window are close by cosine.
function gateOpen(cosines, setting) {
  const [first, second] = [...cosines].sort((left, right) => right - left);
  const gap = second === undefined ? null : Number((first - second).toFixed(6));
  if (setting.mode === 'on') return { open: true, gap, reason: 'mode on' };
  if (gap === null) return { open: false, gap, reason: 'fewer than two notes in the window' };
  const open = gap < setting.gap;
  return { open, gap, reason: `the top cosine gap is ${open ? '' : 'not '}below ${setting.gap}` };
}

// Gate, seeds, walk and judge over the finished result window. `aliasNotes` are
// notes folded into a result as duplicates; `columns` says the index has the
// graph columns; `loadGraph` is called only behind an open gate.
function expandGraph({
  results, limit, setting, query, queryVector, columns, loadGraph, evidence, aliasNotes = [], byRank = false,
  env = process.env,
}) {
  const diagnostics = {
    mode: setting.mode,
    gate: { open: false, gap: null, reason: null },
    engine: 'js',
    seeds: [],
    hops: [],
    min_cos: setting.min_cos,
    merge: setting.merge,
    kept_ids: [],
    dropped: [],
    placed_ids: [],
    evicted_ids: [],
  };
  const closed = (reason) => {
    diagnostics.gate.reason = reason;
    return { survivors: [], diagnostics };
  };
  if (!queryVector) return closed('no query vector');
  if (!columns) return closed(NO_COLUMNS);
  if (limit <= PROTECTED) return closed(`a limit of ${PROTECTED} or less adds nothing: results 1-${PROTECTED} never move`);

  const windowNotes = [...new Set(results.map((item) => noteIdOf(item.row)).filter(Boolean))];
  const cosines = windowNotes.map((id) => evidence(id).cos).filter(Number.isFinite);
  diagnostics.gate = gateOpen(cosines, setting);
  if (!diagnostics.gate.open) return { survivors: [], diagnostics };

  const graph = loadGraph();
  const present = new Set([...windowNotes, ...aliasNotes.filter(Boolean)]);
  const { from, typed, matched } = seedNodes(graph, query, windowNotes, present);
  const minCos = setting.min_cos ?? (cosines.length ? Math.min(...cosines) : -1);
  const { survivors, ...walked } = walkAndJudge({
    graph, from, matched, present, hops: setting.hops, minCos, evidence, byRank, env,
  });
  Object.assign(diagnostics, walked, {
    seeds: [...windowNotes.slice(0, GRAPH_SEEDS), ...typed],
    min_cos: Number(minCos.toFixed(6)),
    kept_ids: survivors.map((item) => item.id),
  });
  return { survivors, diagnostics };
}

// The same walk and judge started at one node, for an explicit neighbour request,
// so there is no gate and no window to merge into. The node's own note is never a
// result. `windowNotes` are the notes of the question's plain search: when the
// setting names no min_cos, their lowest cosine is the floor, as in a search.
function expandFrom({ db, nodeId, setting, queryVector, windowNotes, env = process.env }) {
  const diagnostics = {
    gate: { open: false, reason: null }, engine: 'js', hops: [], min_cos: setting.min_cos, kept_ids: [], dropped: [],
  };
  const closed = (reason) => {
    diagnostics.gate.reason = reason;
    return { survivors: [], diagnostics };
  };
  if (!queryVector) return closed('no query vector');
  if (!hasGraphColumns(db)) return closed(NO_COLUMNS);

  const rowsById = new Map(db.prepare('SELECT rowid, kind, document_id, note_id FROM documents').all()
    .map((row) => [Number(row.rowid), row]));
  const evidence = noteEvidence({ db, rowsById, ranked: [], queryVector });
  const cosines = windowNotes.map((id) => evidence(id).cos).filter(Number.isFinite);
  const minCos = setting.min_cos ?? (cosines.length ? Math.min(...cosines) : -1);
  const graph = readGraph(db);
  const { survivors, ...walked } = walkAndJudge({
    graph,
    from: new Map([[nodeId, 1]]),
    present: new Set([noteOf(graph, nodeId)].filter(Boolean)),
    hops: setting.hops,
    minCos,
    evidence,
    byRank: false,
    env,
  });
  Object.assign(diagnostics, walked, {
    gate: { open: true, reason: 'explicit request' },
    min_cos: Number(minCos.toFixed(6)),
    kept_ids: survivors.map((item) => item.id),
  });
  return { survivors, diagnostics };
}

// A reranker can only make the judge stricter: a survivor stays when it scores
// at least as high as `anchor`, the last result of the window. On failure the
// vector verdict stands.
async function rerankSurvivors({ survivors, diagnostics }, anchor, rerank) {
  let scored;
  try {
    scored = await rerank([anchor, ...survivors.map((survivor) => survivor.item)]);
  } catch (error) {
    diagnostics.rerank_error = error.message;
    return { survivors, diagnostics };
  }
  const scores = new Map(scored.map((item) => [item.rowid, item.rerank_score]));
  const kept = [];
  for (const survivor of survivors) {
    const score = scores.get(survivor.item.rowid);
    if (score >= scores.get(anchor.rowid)) kept.push({ ...survivor, item: { ...survivor.item, rerank_score: score } });
    else diagnostics.dropped.push({ id: survivor.id, reason: 'reranker' });
  }
  diagnostics.kept_ids = kept.map((item) => item.id);
  return { survivors: kept, diagnostics };
}

// For each of `ids` that is superseded: the notes that replace it, directly or
// through a chain, anywhere in the index.
function replacersOf(db, ids) {
  const direct = new Map();
  for (const row of db.prepare(`SELECT document_id, metadata_json FROM documents
    WHERE kind = 'note' AND metadata_json LIKE '%"supersedes"%'`).all()) {
    for (const old of [JSON.parse(row.metadata_json).supersedes].flat()) {
      if (typeof old !== 'string') continue;
      if (!direct.has(old.trim())) direct.set(old.trim(), []);
      direct.get(old.trim()).push(row.document_id);
    }
  }
  return new Map(ids.flatMap((id) => {
    const found = new Set(direct.get(id));
    for (const note of found) direct.get(note)?.forEach((next) => found.add(next));
    found.delete(id);
    return found.size ? [[id, found]] : [];
  }));
}

// Survivors go to the end of the window; a short window is filled first. The
// result that gives way is picked by first-pass position alone, never one of the
// first PROTECTED or a relation-promoted one: graph-node results first, then
// notes from the last one up. `beat` takes a note's place only with better
// evidence than that note's.
// With recency on (`replacers`), a superseded survivor is placed only below a
// note that replaces it, which then cannot give way. The reverse case, a newer
// survivor below an old note in results 1-PROTECTED, is left: those never move.
function placeSurvivors(results, survivors, { limit, merge, byRank, evidence, replacers }) {
  const isNode = (entry) => Number(entry.item.row.kind === 'node');
  const open = results.map((item, index) => ({ item, index }))
    .filter(({ item, index }) => index >= PROTECTED && !item.promotion)
    .sort((left, right) => (isNode(right) - isNode(left)) || (right.index - left.index));
  const outranks = (survivor, victim) => {
    const held = evidence(noteIdOf(victim.row));
    return Boolean(held.reason) || (byRank ? survivor.rank < held.rank : survivor.cos > held.cos);
  };
  const placed = [];
  const evicted = new Set();
  for (const survivor of survivors) {
    const newer = replacers?.get(survivor.id);
    const above = newer && [...results.filter((item) => !evicted.has(item)), ...placed.map((entry) => entry.item)]
      .find((item) => newer.has(noteIdOf(item.row)));
    if (newer && !above) continue;
    if (results.length - evicted.size + placed.length >= limit) {
      const at = open.findIndex(({ item }) => item !== above);
      const victim = open[at];
      if (!victim || (merge === 'beat' && !isNode(victim) && !outranks(survivor, victim.item))) continue;
      open.splice(at, 1);
      evicted.add(victim.item);
    }
    const pinned = open.findIndex(({ item }) => item === above);
    if (pinned >= 0) open.splice(pinned, 1);
    placed.push(survivor);
  }
  return {
    results: [
      ...results.filter((item) => !evicted.has(item)),
      ...placed.map((survivor) => ({ ...survivor.item, graphExpanded: { hop: survivor.hop } })),
    ],
    placed,
    evicted: [...evicted],
  };
}

export {
  GRAPH_CANDIDATES,
  GRAPH_KEEP,
  GRAPH_SEEDS,
  buildGraph,
  expandFrom,
  expandGraph,
  noteEvidence,
  noteIdOf,
  placeSurvivors,
  readGraph,
  replacersOf,
  rerankSurvivors,
  seedNodes,
  spread,
  walkAndJudge,
};
