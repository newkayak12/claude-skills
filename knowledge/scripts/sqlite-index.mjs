// Reads a store's canonical artifacts into the documents an index holds, and
// builds the index from them, reusing unchanged embeddings.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { calibrationEntry, loadEmbedConfig, resolveSettings } from './knowledge-config.mjs';
import { ARTIFACT_PATHS, INDEXED_ARTIFACT_KINDS, findKnowledgeRoot, inside } from './knowledge-paths.mjs';
import { ensureVector } from './knowledge-vector.mjs';
import { SCHEMA_VERSION, createSchema, openSqlite, resolveDbPath } from './sqlite-db.mjs';
import { dedupBuild, dedupSetting } from './sqlite-dedup.mjs';
import {
  DEFAULT_DIMENSIONS,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_OLLAMA_URL,
  EMBED_PROVIDERS,
  embedTexts,
  embeddingContextChars,
  embeddingPrompt,
  embeddingQuality,
  poolVectors,
  textWindows,
} from './sqlite-embed.mjs';
import { calibrateEvidence } from './sqlite-evidence.mjs';
import { filterValues } from './sqlite-filter.mjs';
import { readOntology } from './sqlite-ontology.mjs';
import { INSTALLER, bufferVector, quantizeIndex, vectorBuffer } from './sqlite-vector.mjs';

// A relation note is about two or more other notes. One matched participant is
// evidence about that participant, not about the relation, so promotion needs a
// second one before it counts as a signal at all.
const RELATION_PARTICIPANT_FLOOR = 2;
const DEFAULT_HOLDOUT_RATIO = 0.35;

function readJsonl(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      try {
        return JSON.parse(line);
      } catch (error) {
        throw new Error(`${path}:${index + 1}: ${error.message}`);
      }
    });
}

function artifactPath(root, kind) {
  const relativePath = ARTIFACT_PATHS[kind].find((path) => existsSync(join(root, path)));
  return join(root, relativePath || ARTIFACT_PATHS[kind][0]);
}

function asStrings(value) {
  if (value === undefined || value === null) return [];
  return (Array.isArray(value) ? value : [value])
    .filter((item) => item !== undefined && item !== null)
    .map((item) => (typeof item === 'string' ? item : JSON.stringify(item)));
}

function safeRead(root, path) {
  if (!path) return null;
  const absolute = resolve(root, path);
  if (!inside(root, absolute) || !existsSync(absolute)) return null;
  try {
    return readFileSync(absolute, 'utf8');
  } catch {
    return null;
  }
}

function normalizeDocument(record) {
  return {
    kind: record.kind,
    id: String(record.id),
    noteId: record.noteId ? String(record.noteId) : null,
    path: record.path || null,
    title: record.title || null,
    section: record.section || null,
    text: String(record.text || '').trim(),
    terms: String(record.terms || '').trim(),
    body: String(record.body || '').trim(),
    sourceRef: record.sourceRef || null,
    domain: record.domain || null,
    relation: record.relation || null,
    metadata: record.metadata || {},
    filters: filterValues(record.kind, record.metadata || {}, record.path, record.parent),
  };
}

// A relation note's participants are the stable note IDs it relates. They live
// only inside the catalog record, so lift them out here: query time needs them
// as rows, not as JSON to re-parse. Under two participants there is nothing to
// relate, and the answerability contract requires at least two.
function relationOf(record) {
  if (String(record.type || '').trim() !== 'relation') return null;
  const participants = [...new Set(asStrings(record.participants).map((id) => id.trim()).filter(Boolean))];
  if (participants.length < RELATION_PARTICIPANT_FLOOR) return null;
  return {
    relationType: String(record.relation_type || '').trim() || 'relation',
    participants,
  };
}

// The curated lookup vocabulary of a catalog or chunk record: what a person or
// a program calls the thing, as opposed to what its body says.
function vocabularyOf(record) {
  return [
    record.summary,
    ...asStrings(record.tags),
    ...asStrings(record.aliases),
    ...asStrings(record.user_terms),
    ...asStrings(record.source_symbols),
    ...asStrings(record.entities),
  ].filter(Boolean);
}

function collectKnowledge(root) {
  const documents = [];
  const catalogPath = artifactPath(root, 'catalog');
  const chunksPath = artifactPath(root, 'chunks');
  const nodesPath = artifactPath(root, 'nodes');
  const edgesPath = artifactPath(root, 'edges');
  const catalog = readJsonl(catalogPath);
  const chunks = readJsonl(chunksPath);
  const nodes = readJsonl(nodesPath);
  const edges = readJsonl(edgesPath);

  const catalogById = new Map();
  catalog.forEach((record, index) => {
    const id = String(record.id || '').trim();
    if (!id) throw new Error(`${catalogPath}:${index + 1}: missing id`);
    catalogById.set(id, record);
    const notePath = String(record.path || '').trim();
    const body = safeRead(root, notePath);
    const metadataText = vocabularyOf(record).join('\n');
    documents.push(normalizeDocument({
      kind: 'note',
      id,
      noteId: id,
      path: notePath,
      title: record.title || id,
      text: [metadataText, body].filter(Boolean).join('\n\n'),
      terms: metadataText,
      body,
      sourceRef: notePath || asStrings(record.source_refs ?? record.sources)[0] || null,
      domain: record.domain,
      relation: relationOf(record),
      metadata: record,
    }));
  });

  chunks.forEach((record, index) => {
    const id = String(record.id || record.chunk_id || '').trim();
    const text = record.text ?? record.content;
    if (!id) throw new Error(`${chunksPath}:${index + 1}: missing id`);
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error(`${chunksPath}:${index + 1}: missing text`);
    }
    const metadata = record.metadata && typeof record.metadata === 'object' ? record.metadata : {};
    // A chunk is a passage cut out of a note, and the words that name the note —
    // its title, screen label, job symbol — are rarely repeated inside it.
    // Contextual retrieval puts that context back before indexing. The catalog
    // already holds it, so the chunk inherits its parent's vocabulary into the
    // curated-terms column, keeps its own, and an authored `context` sentence
    // (see rag-corpus-builder) is prepended to the text that is matched and
    // embedded. The parent title names the chunk when it has none of its own.
    const noteId = record.note_id ?? metadata.note_id;
    const parent = noteId ? catalogById.get(String(noteId)) : null;
    const context = String(record.context ?? metadata.context ?? '').trim();
    const passage = [context, text].filter(Boolean).join('\n\n');
    const terms = [...new Set([
      ...vocabularyOf({ ...metadata, ...record }),
      ...(parent ? [parent.title, ...vocabularyOf(parent)] : []),
    ].filter(Boolean))].join('\n');
    documents.push(normalizeDocument({
      kind: 'chunk',
      id,
      noteId,
      path: record.path ?? metadata.path ?? parent?.path,
      title: record.title || parent?.title,
      section: record.section ?? metadata.section,
      text: passage,
      terms,
      body: passage,
      sourceRef: record.source_ref ?? metadata.source_ref,
      domain: record.domain ?? metadata.domain,
      metadata: record,
      parent,
    }));
  });

  nodes.forEach((record, index) => {
    const name = record.canonical_name ?? record.name ?? record.title;
    const id = String(record.id || record.node_id || name || '').trim();
    if (!id) throw new Error(`${nodesPath}:${index + 1}: missing id or canonical_name`);
    documents.push(normalizeDocument({
      kind: 'node',
      id,
      title: name || id,
      text: [
        name,
        record.description,
        ...asStrings(record.aliases),
        ...asStrings(record.user_terms),
        ...asStrings(record.source_symbols),
      ].filter(Boolean).join('\n'),
      terms: [
        ...asStrings(record.aliases),
        ...asStrings(record.user_terms),
        ...asStrings(record.source_symbols),
      ].filter(Boolean).join('\n'),
      body: record.description,
      sourceRef: asStrings(record.source_refs ?? record.sources)[0] || null,
      domain: record.domain,
      metadata: record,
    }));
  });

  const fingerprint = createHash('sha256');
  for (const kind of INDEXED_ARTIFACT_KINDS) {
    const absolute = artifactPath(root, kind);
    if (existsSync(absolute)) {
      fingerprint.update(relative(root, absolute)).update('\0').update(readFileSync(absolute));
    }
  }
  for (const document of documents.filter((item) => item.kind === 'note')) {
    fingerprint.update(document.path || '').update('\0').update(document.text);
  }
  const ontology = readOntology(root);
  if (ontology?.bytes) fingerprint.update(ontology.path).update('\0').update(ontology.bytes);

  return {
    ontology,
    documents,
    nodes,
    edges,
    fingerprint: fingerprint.digest('hex'),
    artifacts: Object.fromEntries(
      INDEXED_ARTIFACT_KINDS.map((kind) => [kind, existsSync(artifactPath(root, kind))]),
    ),
  };
}

function edgeIdentity(record) {
  return createHash('sha256').update(JSON.stringify({
    source: record.source_node_id ?? record.source_id ?? record.from ?? record.source,
    target: record.target_node_id ?? record.target_id ?? record.to ?? record.target,
    type: record.relationship_type ?? record.type ?? record.relation ?? record.label,
    evidence: record.evidence ?? null,
  })).digest('hex');
}

// Edges that describe how a vault is filed, not what a note means: never walked.
const STRUCTURAL_EDGES = new Set(['parent', 'child', 'moc', 'index', 'tag']);
const LINK_EDGES = new Set(['link', 'links']);

function edgeKind(type) {
  const name = String(type).trim().toLowerCase();
  if (STRUCTURAL_EDGES.has(name)) return 'structural';
  return LINK_EDGES.has(name) ? 'link' : 'semantic';
}

// Per node over walked edges: degree = distinct other nodes, specificity = its
// inverse (the fan effect). A node with no walked edge is not in the map.
function graphStats(edges) {
  const beside = new Map();
  for (const { source, target, kind } of edges) {
    if (kind === 'structural' || source === target) continue;
    for (const [node, other] of [[source, target], [target, source]]) {
      if (!beside.has(node)) beside.set(node, new Set());
      beside.get(node).add(other);
    }
  }
  return new Map([...beside].map(([node, others]) => [node, { degree: others.size, specificity: 1 / others.size }]));
}

// Re-embedding a corpus that barely changed is the whole cost of a rebuild: with
// a real provider the SQL is seconds and the embeddings are minutes. Reusing a
// vector keyed by the exact text that produced it gives incremental cost with
// full-rebuild correctness — the index is still built from scratch every time,
// so a deleted or renamed note cannot leave a stale row behind, which is the
// failure mode a partial reindex has and this does not.
function loadEmbeddingCache(dbPath, config, promptId) {
  if (!existsSync(dbPath)) return new Map();
  let db;
  try {
    db = openSqlite(dbPath, { readOnly: true });
    const metadata = Object.fromEntries(
      db.prepare('SELECT key, value FROM metadata').all().map((row) => [row.key, row.value]),
    );
    // A vector is only reusable under the exact conditions that produced it.
    const reusable = metadata.schema_version === SCHEMA_VERSION
      && metadata.embedding_provider === config.provider
      // The hash provider encodes its dimensions in the model name, so model
      // equality already covers them; an Ollama model's dimensions come from the
      // model itself and are not a separate degree of freedom.
      && metadata.embedding_model === config.model
      && (metadata.embedding_prompt || 'none') === promptId;
    if (!reusable) return new Map();
    const cache = new Map();
    for (const row of db.prepare('SELECT text_hash, embedding FROM documents WHERE text_hash != \'\'').all()) {
      if (!cache.has(row.text_hash)) cache.set(row.text_hash, row.embedding);
    }
    return cache;
  } catch {
    // A cache that cannot be read is not an error; it just means everything is
    // embedded again.
    return new Map();
  } finally {
    db?.close();
  }
}

async function sqliteBuildIndex(inputRoot, options = {}) {
  const root = findKnowledgeRoot(inputRoot);
  const dbPath = resolveDbPath(root, options.db);
  const embed = loadEmbedConfig(root, options);
  const provider = embed.provider;
  if (!EMBED_PROVIDERS.includes(provider)) throw new Error(`Unsupported embedding provider: ${provider}`);
  const dimensions = options.dimensions || DEFAULT_DIMENSIONS;
  if (provider === 'openai' && !embed.model) {
    throw new Error('openai embedding provider needs a model (KNOWLEDGE_EMBED_MODEL or embed.model)');
  }
  const model = provider === 'hash' ? `local-hash-v1:${dimensions}` : (embed.model || DEFAULT_OLLAMA_MODEL);
  const config = {
    provider,
    dimensions,
    model,
    ollamaUrl: options.ollamaUrl || DEFAULT_OLLAMA_URL,
    // Used to call the endpoint only; never recorded in the index metadata.
    embedUrl: embed.url,
    embedApiKey: embed.apiKey,
  };
  // Read before anything is embedded, so a bad setting fails at once.
  const dedupConfig = dedupSetting(root, provider, model);
  const data = collectKnowledge(root);
  if (!data.documents.length && !data.edges.length) {
    throw new Error(`No knowledge artifacts found under ${root}`);
  }
  const prompt = embeddingPrompt(provider, model);
  const entry = options.calibration === false ? null : calibrationEntry(root, provider, model);
  const contextChars = embeddingContextChars(provider, model, resolveSettings(options, process.env, entry).embed_chars);
  // With a prompt, the body is windowed first and every window is wrapped:
  // the model expects `title: … | text: …` on each input, and a window sent as
  // bare text would be encoded as something else and pooled with the rest.
  const windows = data.documents.map((document) => {
    if (!prompt) {
      return textWindows([document.title, document.section, document.text].filter(Boolean).join('\n'), contextChars);
    }
    const body = [document.section, document.text].filter(Boolean).join('\n');
    // Measured around a one-character body: a wrapper may add a separator only
    // when there is text to separate (e5 joins title and window with a newline).
    const wrapperChars = prompt.document(document.title, 'x').length - 1;
    const budget = contextChars ? Math.max(1, contextChars - wrapperChars) : contextChars;
    return textWindows(body, budget).map((window) => prompt.document(document.title, window));
  });
  // The hash covers the exact text that was embedded, prompt prefix included, so
  // a document whose title, section, or body changed misses the cache and is
  // re-embedded; one that did not is reused byte for byte.
  const textHashes = windows.map((group) => createHash('sha256').update(group.join('\u0000')).digest('hex'));
  const cache = options.reuseEmbeddings === false
    ? new Map()
    : loadEmbeddingCache(dbPath, config, prompt ? prompt.id : 'none');
  const pending = [];
  windows.forEach((group, index) => {
    if (!cache.has(textHashes[index])) pending.push({ index, group });
  });
  const computed = await embedTexts(pending.flatMap((item) => item.group), config);
  const byIndex = new Map();
  let cursor = 0;
  for (const item of pending) {
    byIndex.set(item.index, poolVectors(computed.slice(cursor, cursor + item.group.length)));
    cursor += item.group.length;
  }
  const embeddings = windows.map((group, index) => byIndex.get(index)
    ?? bufferVector(cache.get(textHashes[index])));
  const embeddingsReused = windows.length - pending.length;

  // Before the write connection opens, so no write transaction waits on a download.
  // Only an index installs the library; search, status and MCP reads never do.
  const ensured = await ensureVector();
  if (ensured.action === 'failed') {
    const reason = String(ensured.error).replace(/\s+/g, ' ');
    process.stderr.write(`knowledge: sqlite-vector auto-install failed (${reason}); searching on the JavaScript path. Retry: ${ensured.install || `node "${INSTALLER}" install`}\n`);
  }

  mkdirSync(dirname(dbPath), { recursive: true });
  // Asks the model, so it runs before the write transaction opens.
  const evidenceFloor = await calibrateEvidence(dbPath, embeddings.filter((_, index) => data.documents[index].text), {
    embedding_provider: provider,
    embedding_model: model,
    embedding_dimensions: String(embeddings[0]?.length || dimensions),
    embedding_prompt: prompt ? prompt.id : 'none',
  }, config);
  const db = openSqlite(dbPath, { allowExtension: true });
  const bodyless = [];
  let vector;
  let dedup;
  try {
    createSchema(db);
    const insertMeta = db.prepare('INSERT INTO metadata(key, value) VALUES (?, ?)');
    const metadata = {
      schema_version: SCHEMA_VERSION,
      knowledge_root: root,
      source_fingerprint: data.fingerprint,
      indexed_at: new Date().toISOString(),
      embedding_provider: provider,
      embedding_model: model,
      embedding_dimensions: String(embeddings[0]?.length || dimensions),
      embedding_prompt: prompt ? prompt.id : 'none',
      embedding_context_chars: contextChars ? String(contextChars) : 'unbounded',
      ...(evidenceFloor ? { evidence_floor: JSON.stringify(evidenceFloor) } : {}),
    };
    for (const [key, value] of Object.entries(metadata)) insertMeta.run(key, value);
    if (data.ontology?.rows?.length) {
      const { path, concepts, terms, conflicts, longest, rows } = data.ontology;
      db.exec('CREATE TABLE vocab(term TEXT NOT NULL, concept TEXT NOT NULL, label TEXT NOT NULL, PRIMARY KEY (term, concept, label))');
      const insertTerm = db.prepare('INSERT INTO vocab(term, concept, label) VALUES (?, ?, ?)');
      for (const row of rows) insertTerm.run(row.term, row.concept, row.label);
      insertMeta.run('ontology', JSON.stringify({ path, concepts, terms, conflicts, longest }));
    }

    const insertDocument = db.prepare(`
      INSERT INTO documents(
        kind, document_id, note_id, path, title, section, text, terms, body,
        source_ref, domain, metadata_json, text_hash, embedding,
        filter_type, filter_date, filter_tags, filter_source_kinds
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertFts = db.prepare('INSERT INTO documents_fts(rowid, title, terms, body) VALUES (?, ?, ?, ?)');
    const insertTrgm = db.prepare('INSERT INTO documents_trgm(rowid, title, terms, body) VALUES (?, ?, ?, ?)');
    const insertRelation = db.prepare(`
      INSERT INTO document_relations(document_rowid, relation_type, participant_note_id)
      VALUES (?, ?, ?)
    `);
    const rowids = [];
    data.documents.forEach((document, index) => {
      const result = insertDocument.run(
        document.kind,
        document.id,
        document.noteId,
        document.path,
        document.title,
        document.section,
        document.text,
        document.terms,
        document.body,
        document.sourceRef,
        document.domain,
        JSON.stringify(document.metadata),
        textHashes[index],
        vectorBuffer(embeddings[index]),
        document.filters.type,
        document.filters.date,
        JSON.stringify(document.filters.tags),
        JSON.stringify(document.filters.sourceKinds),
      );
      rowids.push(Number(result.lastInsertRowid));
      if (!document.text) bodyless.push(Number(result.lastInsertRowid));
      insertFts.run(result.lastInsertRowid, document.title || '', document.terms, document.body);
      insertTrgm.run(result.lastInsertRowid, document.title || '', document.terms, document.body);
      for (const participant of document.relation?.participants || []) {
        insertRelation.run(result.lastInsertRowid, document.relation.relationType, participant);
      }
    });
    dedup = dedupBuild(dedupConfig, data.documents, embeddings, rowids);
    for (const [key, value] of Object.entries(dedup.metadata)) insertMeta.run(key, value);

    const insertEdge = db.prepare(`
      INSERT INTO graph_edges(
        edge_id, source_node_id, target_node_id, relationship_type,
        evidence, source_refs_json, properties_json, kind
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const walked = data.edges.map((record, index) => {
      const source = String(record.source_node_id ?? record.source_id ?? record.from ?? record.source ?? '').trim();
      const target = String(record.target_node_id ?? record.target_id ?? record.to ?? record.target ?? '').trim();
      const type = String(record.relationship_type ?? record.type ?? record.relation ?? record.label ?? '').trim();
      if (!source || !target || !type) {
        throw new Error(`edges.jsonl:${index + 1}: missing source, target, or relationship type`);
      }
      insertEdge.run(
        String(record.id || record.edge_id || edgeIdentity(record)),
        source,
        target,
        type,
        record.evidence ?? null,
        JSON.stringify(asStrings(record.source_refs ?? record.sources)),
        JSON.stringify(record),
        edgeKind(type),
      );
      return { source, target, kind: edgeKind(type) };
    });

    // Nodes go in after the edges are read, because their degree comes from them.
    const stats = graphStats(walked);
    const notes = data.documents.filter((item) => item.kind === 'note');
    const noteIds = new Set(notes.map((note) => note.id));
    const noteByPath = new Map(notes.filter((note) => note.path).map((note) => [note.path, note.id]));
    const insertNode = db.prepare(`
      INSERT INTO graph_nodes(node_id, canonical_name, label, aliases_json, properties_json, note_id, degree, specificity)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    data.nodes.forEach((record, index) => {
      const name = record.canonical_name ?? record.name ?? record.title ?? null;
      const id = String(record.id || record.node_id || name || '').trim();
      if (!id) throw new Error(`nodes.jsonl:${index + 1}: missing id or canonical_name`);
      const { degree, specificity } = stats.get(id) ?? { degree: 0, specificity: 1 };
      insertNode.run(
        id,
        name,
        record.label ?? record.type ?? record.class ?? 'Entity',
        JSON.stringify(asStrings(record.aliases)),
        JSON.stringify(record),
        noteIds.has(id) ? id : noteByPath.get(record.note_path ?? record.path) ?? null,
        degree,
        specificity,
      );
    });
    db.exec('COMMIT');
    vector = quantizeIndex(db, embeddings[0]?.length || dimensions, bodyless);
    if (ensured.action === 'failed' && vector.state === 'js') {
      vector = {
        state: 'js',
        reason: `sqlite-vector auto-install failed: ${String(ensured.error).replace(/\s+/g, ' ')}`,
        install: ensured.install || `node "${INSTALLER}" install`,
      };
    } else if (ensured.action === 'installed' && vector.state === 'sqlite-vector') {
      vector = { ...vector, installed: ensured.path };
    }
    // A search connection held open elsewhere would otherwise leave the whole rebuild in the WAL.
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  } finally {
    db.close();
  }

  const { ontology } = data;
  if (ontology?.error) {
    process.stderr.write(`knowledge: ontology not used (${ontology.error.replace(/\s+/g, ' ')})\n`);
  }

  return {
    root,
    database: dbPath,
    documents: data.documents.length,
    notes: data.documents.filter((item) => item.kind === 'note').length,
    chunks: data.documents.filter((item) => item.kind === 'chunk').length,
    nodes: data.nodes.length,
    edges: data.edges.length,
    relations: data.documents.filter((item) => item.relation).length,
    embedding_provider: provider,
    embedding_model: model,
    embedding_dimensions: embeddings[0]?.length || dimensions,
    embedding_quality: embeddingQuality(provider),
    embedding_prompt: prompt ? prompt.id : 'none',
    embedding_context_chars: contextChars,
    documents_windowed: windows.filter((group) => group.length > 1).length,
    embeddings_reused: embeddingsReused,
    embeddings_computed: pending.length,
    notice: provider === 'hash'
      ? 'hash is a dependency-free lexical feature baseline, not a semantic embedding. Search ranks full-text matches first; use --provider ollama for semantic retrieval.'
      : null,
    source_fingerprint: data.fingerprint,
    vector,
    ...(ontology ? {
      ontology: ontology.error
        ? { error: ontology.error }
        : { concepts: ontology.concepts, terms: ontology.terms, conflicts: ontology.conflicts },
    } : {}),
    ...(dedup.folded ? { dedup: dedup.folded } : {}),
  };
}

export {
  DEFAULT_HOLDOUT_RATIO,
  RELATION_PARTICIPANT_FLOOR,
  artifactPath,
  asStrings,
  collectKnowledge,
  edgeKind,
  graphStats,
  readJsonl,
  sqliteBuildIndex,
};
