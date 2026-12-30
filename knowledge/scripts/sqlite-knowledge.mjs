#!/usr/bin/env node
// Build and query a local SQLite index from portable knowledge artifacts.
//
// Markdown and JSONL remain canonical. The SQLite database is a disposable,
// locally rebuilt retrieval index for FTS, embeddings, and graph traversal.
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findKnowledgeRoot } from './knowledge-paths.mjs';
import {
  buildIndex,
  getDocument,
  graphNeighbors,
  indexStatus,
  listDocuments,
  searchIndex,
} from './sqlite-backend.mjs';
import { openSqlite, resolveDbPath } from './sqlite-db.mjs';
import {
  DEFAULT_DIMENSIONS,
  DEFAULT_OLLAMA_URL,
  EMBED_PROVIDERS,
  embeddingPrompt,
  hashEmbedding,
  promptById,
  textWindows,
} from './sqlite-embed.mjs';
import { THRESHOLDS, thresholdValue } from './sqlite-evidence.mjs';
import { DEFAULT_HOLDOUT_RATIO, collectKnowledge } from './sqlite-index.mjs';
import { DEFAULT_RERANK_DEPTH, rerankCandidates } from './sqlite-search.mjs';

// A one-shot search never migrates. Everyone else loads the module up front, so
// migrateToPgvector stays synchronous.
const searchCommand = process.argv[2] === 'search' && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const { compareToBaseline, evalQuestions, sweepFusionWeights } = searchCommand ? {} : await import('./sqlite-eval.mjs');
const { MCP_TOOLS, callMcpTool, handleMcpMessage, serveMcp } = searchCommand ? {} : await import('./sqlite-mcp.mjs');
const migrate = searchCommand ? null : await import('./knowledge-migrate.mjs');

function parseArgs(argv) {
  const args = [...argv];
  const command = args.shift() || 'status';
  const options = {
    root: process.cwd(),
    db: null,
    // Left unset here: env and _knowledge/config.json `embed.*` are resolved
    // against the store root by loadEmbedConfig when the index is built.
    provider: null,
    model: null,
    ollamaUrl: process.env.OLLAMA_HOST || DEFAULT_OLLAMA_URL,
    dimensions: DEFAULT_DIMENSIONS,
    limit: 8,
    k: 10,
    kind: null,
    domain: null,
    docType: null,
    section: null,
    pathPrefix: null,
    tags: null,
    type: null,
    dateFrom: null,
    dateTo: null,
    sourceKind: null,
    group: 'note',
    split: 'all',
    holdout: DEFAULT_HOLDOUT_RATIO,
    baseline: null,
    lexicalWeight: null,
    mmr: null,
    graphExpand: null,
    question: null,
    embedChars: null,
    // Unset here: resolveSettings applies env, calibration and default, and validates.
    trigramShare: null,
    spanChars: null,
    spanNeighbors: null,
    spanWeight: null,
    spanCandidates: null,
    sweep: null,
    stages: null,
    rerankerUrl: null,
    rerankerModel: null,
    rerankDepth: DEFAULT_RERANK_DEPTH,
    reuseEmbeddings: true,
    json: false,
    recency: null,
  };

  while (args.length) {
    const arg = args.shift();
    const value = () => {
      const next = args.shift();
      if (!next) throw new Error(`${arg} requires a value`);
      return next;
    };
    const threshold = THRESHOLDS.find((item) => item.flag === arg);
    if (threshold) {
      options[threshold.key] = thresholdValue(value(), threshold);
      if (options[threshold.key] === null) throw new Error(`${arg} must be a number from ${threshold.min} to 1`);
    } else if (arg === '--root') options.root = value();
    else if (arg === '--db') options.db = value();
    else if (arg === '--provider') options.provider = value();
    else if (arg === '--model') options.model = value();
    else if (arg === '--ollama-url') options.ollamaUrl = value();
    else if (arg === '--dimensions') options.dimensions = Number(value());
    else if (arg === '--limit') options.limit = Number(value());
    else if (arg === '--k') options.k = Number(value());
    else if (arg === '--kind') options.kind = value();
    else if (arg === '--domain') options.domain = value();
    else if (arg === '--doc-type') options.docType = value();
    else if (arg === '--section') options.section = value();
    else if (arg === '--path-prefix') options.pathPrefix = value();
    else if (arg === '--tags') options.tags = value();
    else if (arg === '--type') options.type = value();
    else if (arg === '--date-from') options.dateFrom = value();
    else if (arg === '--date-to') options.dateTo = value();
    else if (arg === '--source-kind') options.sourceKind = value();
    else if (arg === '--group') options.group = value();
    else if (arg === '--split') options.split = value();
    else if (arg === '--holdout') options.holdout = Number(value());
    else if (arg === '--baseline') options.baseline = value();
    else if (arg === '--lexical-weight') options.lexicalWeight = Number(value());
    else if (arg === '--mmr') options.mmr = value();
    else if (arg === '--graph-expand') options.graphExpand = value();
    else if (arg === '--question') options.question = value();
    else if (arg === '--embed-chars') options.embedChars = Number(value());
    else if (arg === '--trigram-share') options.trigramShare = Number(value());
    else if (arg === '--span-chars') options.spanChars = Number(value());
    else if (arg === '--span-neighbors') options.spanNeighbors = Number(value());
    else if (arg === '--span-weight') options.spanWeight = Number(value());
    else if (arg === '--span-candidates') options.spanCandidates = Number(value());
    else if (arg === '--no-reuse-embeddings') options.reuseEmbeddings = false;
    else if (arg === '--json') options.json = true;
    else if (arg === '--reranker-url') options.rerankerUrl = value();
    else if (arg === '--reranker-model') options.rerankerModel = value();
    else if (arg === '--rerank-depth') options.rerankDepth = Number(value());
    else if (arg === '--recency') {
      const setting = value();
      if (!['on', 'off'].includes(setting)) throw new Error('--recency must be on or off');
      options.recency = setting === 'on';
    }
    else if (arg === '--sweep') {
      options.sweep = value().split(',').map((part) => Number(part.trim()));
    }
    else if (arg === '--stages') options.stages = value();
    else if (arg === '--workspace') options.workspace = value();
    else if (arg === '--schema') options.schema = value();
    else if (arg === '--sql-out') options.sqlOut = value();
    else if (arg === '--psql') options.psql = value().split(' ').filter(Boolean);
    else if (!options.query && ['search', 'neighbors', 'get'].includes(command)) options.query = arg;
    else throw new Error(`Unknown argument: ${arg}`);
  }

  if (!['index', 'search', 'neighbors', 'get', 'status', 'serve', 'eval', 'list', 'migrate', 'calibrate', 'suggest-aliases'].includes(command)) {
    throw new Error(`Unknown command: ${command}`);
  }
  if (options.stages !== null && command !== 'calibrate') {
    throw new Error('--stages belongs to the calibrate command');
  }
  if (!['note', 'none'].includes(options.group)) {
    throw new Error('--group must be note or none');
  }
  if (options.provider !== null && !EMBED_PROVIDERS.includes(options.provider)) {
    throw new Error(`Unsupported embedding provider: ${options.provider}`);
  }
  if (!Number.isInteger(options.dimensions) || options.dimensions < 32 || options.dimensions > 4096) {
    throw new Error('--dimensions must be an integer from 32 to 4096');
  }
  if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 50) {
    throw new Error('--limit must be an integer from 1 to 50');
  }
  if (!Number.isInteger(options.k) || options.k < 1 || options.k > 50) {
    throw new Error('--k must be an integer from 1 to 50');
  }
  if (!['all', 'dev', 'holdout'].includes(options.split)) {
    throw new Error('--split must be all, dev, or holdout');
  }
  if (!Number.isFinite(options.holdout) || options.holdout < 0.1 || options.holdout > 0.5) {
    throw new Error('--holdout must be a ratio from 0.1 to 0.5');
  }
  if (options.lexicalWeight !== null
    && (!Number.isFinite(options.lexicalWeight) || options.lexicalWeight < 0 || options.lexicalWeight > 1)) {
    throw new Error('--lexical-weight must be a ratio from 0 to 1');
  }
  if (options.mmr !== null) {
    const ratio = Number(options.mmr);
    if (options.mmr === 'off') {
      // kept as 'off'
    } else if (options.mmr.trim() !== '' && Number.isFinite(ratio) && ratio >= 0 && ratio <= 1) {
      options.mmr = ratio;
    } else {
      throw new Error('--mmr must be off or a ratio from 0 to 1');
    }
  }
  if (options.embedChars !== null
    && (!Number.isInteger(options.embedChars) || options.embedChars < 128 || options.embedChars > 32768)) {
    throw new Error('--embed-chars must be an integer from 128 to 32768');
  }
  if (!Number.isInteger(options.rerankDepth) || options.rerankDepth < 1 || options.rerankDepth > 200) {
    throw new Error('--rerank-depth must be an integer from 1 to 200');
  }
  if (options.sweep !== null
    && (!options.sweep.length || options.sweep.length > 8
      || options.sweep.some((weight) => !Number.isFinite(weight) || weight < 0 || weight > 1))) {
    throw new Error('--sweep must be 1 to 8 comma-separated ratios from 0 to 1');
  }
  return { command, ...options };
}

// Copy the sqlite store into pgvector tables. --sql-out writes the script
// instead of running it; --psql "docker exec -i NAME psql -U postgres" runs it
// where no port is published. Either way the source counts are returned, and a
// run compares them with the counts PostgreSQL reports afterwards.
function migrateToPgvector(inputRoot, options = {}) {
  const root = findKnowledgeRoot(inputRoot);
  const database = resolveDbPath(root, options.db);
  if (!existsSync(database)) throw new Error(`SQLite knowledge index not found: ${database}. Run index first.`);
  const { countSql, countsOf, migrateSql, migrateTarget, readSqliteStore, runPsql } = migrate;
  const target = migrateTarget(root, options);
  const db = openSqlite(database, { readOnly: true });
  let store;
  try {
    store = readSqliteStore(db);
  } finally {
    db.close();
  }
  const source = countsOf(store);
  const { sql, vectorIndex } = migrateSql(store, target);
  const result = { root, database, workspace_id: target.workspaceId, schema: target.schema, source, vector_index: vectorIndex, sql_bytes: Buffer.byteLength(sql) };
  if (options.sqlOut) {
    writeFileSync(resolve(options.sqlOut), sql);
    return { ...result, sql_out: resolve(options.sqlOut), target: null, matches: null };
  }
  runPsql(sql, { psql: options.psql || ['psql'] });
  const reported = Object.fromEntries(runPsql(countSql(target), { psql: options.psql || ['psql'] })
    .trim().split('\n').filter(Boolean).map((line) => {
      const [name, count] = line.split('|');
      return [name, Number(count)];
    }));
  const matches = Object.keys(source).every((key) => source[key] === reported[key]);
  if (!matches) throw new Error(`migrate counts differ: sqlite ${JSON.stringify(source)} vs pgvector ${JSON.stringify(reported)}`);
  return { ...result, target: reported, matches };
}

async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  const root = resolve(options.root);
  let result;
  if (options.command === 'index') {
    const { calibrateAndIndex } = await import('./sqlite-calibrate.mjs');
    result = await calibrateAndIndex(root, { ...options, trapSignals: true });
  }
  else if (options.command === 'search') result = await searchIndex(root, options.query, options);
  else if (options.command === 'neighbors') result = await graphNeighbors(root, options.query, options);
  else if (options.command === 'get') result = getDocument(root, options.query, options);
  else if (options.command === 'status') result = indexStatus(root, options);
  else if (options.command === 'eval') {
    result = options.sweep ? await sweepFusionWeights(root, options) : await evalQuestions(root, options);
  }
  else if (options.command === 'list') result = listDocuments(root, options);
  else if (options.command === 'migrate') result = migrateToPgvector(root, options);
  else if (options.command === 'calibrate') {
    const { calibrate, formatTable } = await import('./sqlite-calibrate.mjs');
    result = await calibrate(root, { ...options, trapSignals: true });
    if (!options.json) {
      process.stdout.write(`${formatTable(result)}\n`);
      return;
    }
  }
  else if (options.command === 'suggest-aliases') {
    const { suggestAliases } = await import('./knowledge-suggest-aliases.mjs');
    result = suggestAliases(root, options);
  }
  else if (options.command === 'serve') {
    await serveMcp({ root, db: options.db });
    return;
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

export {
  MCP_TOOLS,
  buildIndex,
  migrateToPgvector,
  callMcpTool,
  collectKnowledge,
  compareToBaseline,
  embeddingPrompt,
  evalQuestions,
  findKnowledgeRoot,
  getDocument,
  graphNeighbors,
  handleMcpMessage,
  hashEmbedding,
  indexStatus,
  listDocuments,
  parseArgs,
  promptById,
  rerankCandidates,
  searchIndex,
  serveMcp,
  sweepFusionWeights,
  textWindows,
};
