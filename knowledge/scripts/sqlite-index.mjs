// Builds the index from the collected documents, reusing unchanged embeddings.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { loadEmbedConfig } from './knowledge-config.mjs';
import { findKnowledgeRoot } from './knowledge-paths.mjs';
import { ensureVector } from './knowledge-vector.mjs';
import { asStrings, collectKnowledge } from './sqlite-collect.mjs';
import { SCHEMA_VERSION, createSchema, openSqlite, resolveDbPath } from './sqlite-db.mjs';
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
import { INSTALLER, bufferVector, quantizeIndex, vectorBuffer } from './sqlite-vector.mjs';

function edgeIdentity(record) {
  return createHash('sha256').update(JSON.stringify({
    source: record.source_node_id ?? record.source_id ?? record.from ?? record.source,
    target: record.target_node_id ?? record.target_id ?? record.to ?? record.target,
    type: record.relationship_type ?? record.type ?? record.relation ?? record.label,
    evidence: record.evidence ?? null,
  })).digest('hex');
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
  const data = collectKnowledge(root);
  if (!data.documents.length && !data.edges.length) {
    throw new Error(`No knowledge artifacts found under ${root}`);
  }
  const prompt = embeddingPrompt(provider, model);
  const contextChars = embeddingContextChars(provider, model, options.embedChars ?? null);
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
  const db = openSqlite(dbPath, { allowExtension: true });
  const bodyless = [];
  let vector;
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
    };
    for (const [key, value] of Object.entries(metadata)) insertMeta.run(key, value);

    const insertDocument = db.prepare(`
      INSERT INTO documents(
        kind, document_id, note_id, path, title, section, text, terms, body,
        source_ref, domain, metadata_json, text_hash, embedding
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertFts = db.prepare('INSERT INTO documents_fts(rowid, title, terms, body) VALUES (?, ?, ?, ?)');
    const insertTrgm = db.prepare('INSERT INTO documents_trgm(rowid, title, terms, body) VALUES (?, ?, ?, ?)');
    const insertRelation = db.prepare(`
      INSERT INTO document_relations(document_rowid, relation_type, participant_note_id)
      VALUES (?, ?, ?)
    `);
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
      );
      if (!document.text) bodyless.push(Number(result.lastInsertRowid));
      insertFts.run(result.lastInsertRowid, document.title || '', document.terms, document.body);
      insertTrgm.run(result.lastInsertRowid, document.title || '', document.terms, document.body);
      for (const participant of document.relation?.participants || []) {
        insertRelation.run(result.lastInsertRowid, document.relation.relationType, participant);
      }
    });

    const insertNode = db.prepare(`
      INSERT INTO graph_nodes(node_id, canonical_name, label, aliases_json, properties_json)
      VALUES (?, ?, ?, ?, ?)
    `);
    data.nodes.forEach((record, index) => {
      const name = record.canonical_name ?? record.name ?? record.title ?? null;
      const id = String(record.id || record.node_id || name || '').trim();
      if (!id) throw new Error(`nodes.jsonl:${index + 1}: missing id or canonical_name`);
      insertNode.run(
        id,
        name,
        record.label ?? record.type ?? record.class ?? 'Entity',
        JSON.stringify(asStrings(record.aliases)),
        JSON.stringify(record),
      );
    });

    const insertEdge = db.prepare(`
      INSERT INTO graph_edges(
        edge_id, source_node_id, target_node_id, relationship_type,
        evidence, source_refs_json, properties_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    data.edges.forEach((record, index) => {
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
  };
}

export { sqliteBuildIndex };
