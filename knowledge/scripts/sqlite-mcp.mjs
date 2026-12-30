// The MCP tools of the store and the stdio JSON-RPC loop that serves them.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { CAPTURE_TOOL, REPLACE_TOOL, captureNote, replaceNote } from './knowledge-capture.mjs';
import { findKnowledgeRoot } from './knowledge-paths.mjs';
import { buildIndex, getDocument, graphNeighbors, indexStatus, searchIndex } from './sqlite-backend.mjs';
import { openSqlite, readMetadata, resolveDbPath } from './sqlite-db.mjs';
import { DEFAULT_DIMENSIONS, DEFAULT_OLLAMA_URL } from './sqlite-embed.mjs';

const MCP_TOOLS = [
  {
    name: 'knowledge_index',
    description: 'Build or refresh the local SQLite retrieval index from canonical Markdown and JSONL knowledge artifacts. If _knowledge/config.json has no calibration entry for the model, it calibrates first, which can take minutes (env KNOWLEDGE_CALIBRATE=off skips that).',
    inputSchema: {
      type: 'object',
      properties: {
        provider: { type: 'string', enum: ['hash', 'ollama', 'openai'], description: 'hash is dependency-free; ollama and openai (an OpenAI-compatible endpoint set by KNOWLEDGE_EMBED_URL) provide semantic embeddings. Unset: env, then _knowledge/config.json embed.provider, then hash.' },
        model: { type: 'string', description: 'Embedding model when provider is ollama or openai.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'knowledge_calibrate',
    description: "Pick search settings for one embedding model from the store's own notes (never the question set) and save those that beat the defaults in _knowledge/config.json. It writes config.json, can take minutes, and blocks other calls on this server until it ends. If the result says reindex_needed, rebuild the index.",
    inputSchema: {
      type: 'object',
      properties: {
        provider: { type: 'string', enum: ['hash', 'ollama', 'openai'], description: 'Unset: env, then _knowledge/config.json embed.provider, then hash.' },
        model: { type: 'string', description: 'Embedding model when provider is ollama or openai.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'knowledge_search',
    description: 'Search the SQLite knowledge index with hybrid full-text and vector retrieval, returning source references for grounded answers.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 8 },
        kind: { type: 'string', enum: ['note', 'chunk', 'node'] },
        domain: { type: 'string' },
        docType: { type: 'string', description: 'Matches metadata doc_type.' },
        section: { type: 'string', description: 'Matches metadata section.' },
        pathPrefix: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' }, description: 'A document must carry all of these tags.' },
        type: { type: 'string', enum: ['source', 'note', 'decision', 'runbook'], description: 'Document type class.' },
        date_from: { type: 'string', description: 'First day, YYYY-MM-DD (UTC, inclusive). Undated documents are excluded and counted in filter.undated; if it is above 0, search again without dates before concluding there is no evidence.' },
        date_to: { type: 'string', description: 'Last day, YYYY-MM-DD (UTC, inclusive). Undated documents are excluded and counted in filter.undated; if it is above 0, search again without dates before concluding there is no evidence.' },
        source_kind: { type: 'string', description: 'Origin of the document: url, mcp, file, or an explicit source_kind value.' },
        group: { type: 'string', enum: ['note', 'none'], default: 'note', description: 'note keeps one best result per note so chunks do not crowd out sibling notes.' },
        mmr: { type: ['number', 'string'], description: "Diversify the final list: 'off' or a lambda from 0 to 1 (lower spreads results more). Numeric strings such as '0.7' are accepted. Omitted leaves the KNOWLEDGE_MMR env or default in charge." },
        graph_expand: { type: ['string', 'object'], description: "Add up to two linked notes at the end of the results (ranks 1-5 never change): 'off', 'auto' (only when the top scores are close), 'on' (always; for a decomposed sub-query) or {mode, gap, min_cos, merge, hops}. Omitted leaves KNOWLEDGE_GRAPH_EXPAND, the store config or the calibration in charge." },
        recency: { type: 'boolean', description: 'Order same-topic results newest first and superseded notes below their replacement, from catalog metadata. Off unless set here, by env or by the store config.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'knowledge_get',
    description: 'Fetch indexed content and metadata by stable note, chunk, or node ID, or read the store index or rules file. Give exactly one of id or file. offset and max_chars page the text by characters.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        kind: { type: 'string', enum: ['note', 'chunk', 'node'] },
        file: { type: 'string', enum: ['index', 'rules'], description: 'Store index or rules file (config files.index / files.rules); works without a built index.' },
        offset: { type: 'integer', minimum: 0, description: 'First character to return.' },
        max_chars: { type: 'integer', minimum: 1, description: 'Maximum characters to return.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'knowledge_source_list',
    description: "List the files under the store's sources/ folder (read-only). Confined to sources/: '..', absolute paths and symlinks that resolve outside it are refused.",
    inputSchema: {
      type: 'object',
      properties: {
        prefix: { type: 'string', description: 'Only paths under this prefix, relative to sources/.' },
        limit: { type: 'integer', minimum: 1, maximum: 1000, description: 'Maximum files to return (default 200).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'knowledge_source',
    description: "Read one file from the store's sources/ folder (read-only). Confined to sources/: '..', absolute paths and symlinks that resolve outside it are refused. offset and max_chars page the text by characters.",
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string', description: 'File path relative to sources/.' },
        offset: { type: 'integer', minimum: 0, description: 'First character to return.' },
        max_chars: { type: 'integer', minimum: 1, description: 'Maximum characters to return.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'knowledge_neighbors',
    description: 'Traverse direct incoming or outgoing relationships for a graph node stored in SQLite. With question it also returns notes: up to two linked notes that fit the question.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Node ID, canonical name, or alias fragment.' },
        direction: { type: 'string', enum: ['in', 'out', 'both'], default: 'both' },
        relationship: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
        question: { type: 'string', description: 'The question being answered. Walks the graph from this node (parent, child, moc, index and tag links excluded; direction, relationship and limit do not apply to the walk), judges what it reaches against the question and returns the kept notes in notes, with graph_expand diagnostics.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'knowledge_status',
    description: 'Report index location, source freshness, counts, and embedding configuration.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  CAPTURE_TOOL,
  REPLACE_TOOL,
];

// Re-index with the settings the existing index was built with, so a replace
// never changes provider, model, dimensions or window size. No index: nothing built.
async function reindexLikeExisting(root, dbPath) {
  const database = resolveDbPath(root, dbPath);
  if (!existsSync(database)) return null;
  const db = openSqlite(database, { readOnly: true });
  let metadata;
  try {
    metadata = readMetadata(db);
  } finally {
    db.close();
  }
  if (!metadata.embedding_provider) return null;
  const chars = metadata.embedding_context_chars;
  return buildIndex(root, {
    db: dbPath,
    ollamaUrl: process.env.OLLAMA_HOST || DEFAULT_OLLAMA_URL,
    provider: metadata.embedding_provider,
    model: metadata.embedding_model,
    dimensions: Number(metadata.embedding_dimensions),
    embedChars: chars === undefined ? null : (chars === 'unbounded' ? 0 : Number(chars)),
  });
}

async function callMcpTool(root, dbPath, name, args = {}) {
  if (name === 'knowledge_index') {
    const { calibrateAndIndex } = await import('./sqlite-calibrate.mjs');
    return calibrateAndIndex(root, {
      db: dbPath,
      provider: args.provider,
      model: args.model,
      ollamaUrl: process.env.OLLAMA_HOST || DEFAULT_OLLAMA_URL,
      dimensions: DEFAULT_DIMENSIONS,
    });
  }
  if (name === 'knowledge_calibrate') {
    const { provider, model } = args;
    // A small store returns before any embedding, so a wrong name has to fail here.
    if (provider !== undefined && !['hash', 'ollama', 'openai'].includes(provider)) {
      throw new Error(`provider must be hash, ollama or openai, not "${provider}"`);
    }
    const { calibrate } = await import('./sqlite-calibrate.mjs');
    return calibrate(root, { db: dbPath, provider, model, ollamaUrl: process.env.OLLAMA_HOST || DEFAULT_OLLAMA_URL });
  }
  if (name === 'knowledge_search') {
    // Nothing else enforces the schema, and a misspelled filter must not widen the search.
    const { properties } = MCP_TOOLS.find((tool) => tool.name === name).inputSchema;
    const unknown = Object.keys(args).find((key) => !Object.hasOwn(properties, key));
    if (unknown !== undefined) throw new Error(`knowledge_search does not accept the argument ${unknown}`);
    const { date_from: dateFrom, date_to: dateTo, source_kind: sourceKind, graph_expand: graphExpand, ...rest } = args;
    return searchIndex(root, args.query, { ...rest, dateFrom, dateTo, sourceKind, graphExpand, db: dbPath });
  }
  if (name === 'knowledge_get') {
    const hasId = args.id !== undefined;
    const hasFile = args.file !== undefined;
    if (hasId === hasFile) throw new Error('knowledge_get needs exactly one of id or file');
    if (hasFile) return (await import('./knowledge-files.mjs')).readStoreFile(findKnowledgeRoot(root), args.file, args);
    const found = getDocument(root, args.id, { ...args, db: dbPath });
    if (args.offset === undefined && args.max_chars === undefined) return found;
    const { pageText } = await import('./knowledge-files.mjs');
    return {
      ...found,
      results: found.results.map((item) => {
        const { text, ...page } = pageText(item.text ?? '', args);
        return { ...item, text, page };
      }),
    };
  }
  if (name === 'knowledge_source_list') return (await import('./knowledge-files.mjs')).listSources(findKnowledgeRoot(root), args);
  if (name === 'knowledge_source') return (await import('./knowledge-files.mjs')).readSource(findKnowledgeRoot(root), args.path, args);
  if (name === 'knowledge_neighbors') return graphNeighbors(root, args.query, { ...args, db: dbPath });
  if (name === 'knowledge_status') return indexStatus(root, { db: dbPath });
  if (name === 'knowledge_capture') {
    return captureNote(root, args, {
      search: (storeRoot, query, options) => searchIndex(storeRoot, query, { ...options, db: dbPath }),
    });
  }
  if (name === 'knowledge_note_replace') {
    return replaceNote(root, args, { index: (storeRoot) => reindexLikeExisting(storeRoot, dbPath) });
  }
  throw new Error(`Unknown tool: ${name}`);
}

function writeMessage(message, output = process.stdout) {
  output.write(`${JSON.stringify(message)}\n`);
}

// Codex starts a plugin MCP server in the plugin's own folder and sends the session's
// folder only per call, in _meta (no roots, no env).
function codexWorkspace(meta) {
  const workspaces = meta?.['x-codex-turn-metadata']?.workspaces;
  const first = workspaces && typeof workspaces === 'object' ? Object.keys(workspaces)[0] : null;
  return first ? resolve(first) : null;
}

async function handleMcpMessage(message, context) {
  if (!message || message.jsonrpc !== '2.0') return null;
  if (message.method === 'notifications/initialized' || message.method?.startsWith('notifications/')) return null;
  if (message.id === undefined) return null;
  if (message.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: message.params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'knowledge-local', version: '1.0.0' },
      },
    };
  }
  if (message.method === 'ping') return { jsonrpc: '2.0', id: message.id, result: {} };
  if (message.method === 'tools/list') {
    return { jsonrpc: '2.0', id: message.id, result: { tools: MCP_TOOLS } };
  }
  if (message.method === 'tools/call') {
    try {
      const result = await callMcpTool(
        (!context.rootFixed && codexWorkspace(message.params?._meta)) || context.root,
        context.db,
        message.params?.name,
        message.params?.arguments || {},
      );
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          structuredContent: result,
        },
      };
    } catch (error) {
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [{ type: 'text', text: error.message }],
          isError: true,
        },
      };
    }
  }
  return {
    jsonrpc: '2.0',
    id: message.id,
    error: { code: -32601, message: `Method not found: ${message.method}` },
  };
}

async function serveMcp(context, input = process.stdin, output = process.stdout) {
  input.setEncoding('utf8');
  let buffer = '';
  for await (const chunk of input) {
    buffer += chunk;
    while (buffer.includes('\n')) {
      const newline = buffer.indexOf('\n');
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, output);
        continue;
      }
      const response = await handleMcpMessage(message, context);
      if (response) writeMessage(response, output);
    }
  }
}

export { MCP_TOOLS, callMcpTool, handleMcpMessage, serveMcp };
