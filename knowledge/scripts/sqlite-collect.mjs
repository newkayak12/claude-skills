// Reads the canonical artifacts of a store into the documents an index holds.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { ARTIFACT_PATHS, INDEXED_ARTIFACT_KINDS, inside } from './knowledge-paths.mjs';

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

  return {
    documents,
    nodes,
    edges,
    fingerprint: fingerprint.digest('hex'),
    artifacts: Object.fromEntries(
      INDEXED_ARTIFACT_KINDS.map((kind) => [kind, existsSync(artifactPath(root, kind))]),
    ),
  };
}

export {
  DEFAULT_HOLDOUT_RATIO,
  RELATION_PARTICIPANT_FLOOR,
  artifactPath,
  asStrings,
  collectKnowledge,
  readJsonl,
};
