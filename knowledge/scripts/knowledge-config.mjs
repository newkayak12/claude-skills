// Per-store configuration: <store>/_knowledge/config.json. One engine serves
// every store (a general project, a personal graph); what differs between them
// lives here, never in engine code. A missing file means the defaults.
import { ARTIFACT_PATHS, readStoreConfig } from './knowledge-paths.mjs';
import { DEDUP_DEFAULT } from './sqlite-dedup.mjs';
import { embeddingContextChars } from './sqlite-embed.mjs';

export const STORE_CONFIG_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'knowledge store config',
  type: 'object',
  additionalProperties: true,
  properties: {
    root: { type: 'string', description: 'Move the store: a path, relative to this store, read once and never chained.' },
    notes_dir: { type: 'string', default: 'notes', description: 'Where knowledge_capture writes new notes, relative to the store.' },
    ontology: { type: ['string', 'boolean', 'null'], default: null, description: 'Search with the ontology synonyms: true reads _ontology/ontology.yml, a path reads that file (inside the store), false or unset is off; env KNOWLEDGE_ONTOLOGY (a path, or off) overrides it.' },
    embed: {
      type: 'object',
      additionalProperties: false,
      properties: {
        provider: { type: 'string', enum: ['hash', 'ollama', 'openai'], description: 'Embedding provider; env KNOWLEDGE_EMBED_PROVIDER overrides it.' },
        url: { type: 'string', description: 'Base URL of an OpenAI-compatible endpoint (POST <url>/v1/embeddings); env KNOWLEDGE_EMBED_URL overrides it.' },
        api_key: { type: 'string', description: 'Bearer key for that endpoint; env KNOWLEDGE_EMBED_API_KEY overrides it. Never written to the index.' },
        model: { type: 'string', description: 'Embedding model name; env KNOWLEDGE_EMBED_MODEL overrides it.' },
      },
    },
    search: {
      type: 'object',
      additionalProperties: false,
      properties: {
        recency: { type: 'boolean', default: false, description: 'Order same-topic results newest first and superseded notes below their replacement; env KNOWLEDGE_RECENCY overrides it.' },
        graph_expand: { type: ['string', 'number', 'boolean', 'object'], description: "Graph expansion of search results: 'off', 'on', a weight, '<weight>:<hops>[:pagerank]' or {weight, hops, rank}; env KNOWLEDGE_GRAPH_EXPAND overrides it." },
      },
    },
    link: {
      type: 'object',
      additionalProperties: false,
      properties: {
        min_term_length: { type: 'integer', minimum: 1, default: 2, description: 'Shortest title or alias that may become a link.' },
        max_links: { type: 'integer', minimum: 0, default: 12, description: 'Most links one captured note gets; the rest are reported as skipped.' },
        moc: { type: ['string', 'null'], default: null, description: 'A map-of-content note that lists every capture.' },
        fallback_moc: { type: 'string', default: 'mocs/captures.md', description: 'Where a capture that links to nothing is listed, so it is never an orphan.' },
        search_candidates: { type: 'integer', minimum: 0, maximum: 50, default: 8, description: 'Index hits read for candidates the text does not name (reported, never linked).' },
      },
    },
    dedup: { type: 'boolean', default: DEDUP_DEFAULT, description: 'Group duplicate bodies when indexing; env KNOWLEDGE_DEDUP (on|off) overrides it.' },
    calibration: {
      type: 'object',
      description: 'Search settings per embedding model, keyed "<provider>/<model>" (":latest" dropped). An option or env var overrides an entry; a missing value means the default.',
      additionalProperties: {
        type: 'object',
        additionalProperties: true,
        properties: {
          embed_chars: { type: 'integer', minimum: 0, maximum: 32768, description: 'Embedding window in characters (0: none, else 128 or more). Search uses the entry only on an index built with it.' },
          lexical_weight: { type: 'number', minimum: 0, maximum: 1 },
          trigram_share: { type: 'number', minimum: 0, maximum: 1, description: 'Trigram part of the lexical ranking; the word part is the rest.' },
          span: {
            type: 'object',
            properties: {
              chars: { type: 'integer', minimum: 0, maximum: 4000, description: '0: off, else 100 or more.' },
              neighbors: { type: 'integer', minimum: 0, maximum: 10 },
              weight: { type: 'number', minimum: 0, maximum: 1 },
              candidates: { type: 'integer', minimum: 1, maximum: 200 },
            },
          },
          graph_expand: { type: ['string', 'number', 'boolean', 'object'], description: "Graph expansion measured for this model, same forms as search.graph_expand. A search.graph_expand setting beats it." },
          measured: { type: 'object', description: 'How the values were chosen.' },
          dedup_cos: { type: 'number', exclusiveMinimum: 0, maximum: 1, description: 'Cosine at or above which dedup also groups near duplicates; absent: exact only.' },
        },
      },
    },
    files: {
      type: 'object',
      additionalProperties: false,
      properties: {
        index: { type: 'string', default: 'index.md', description: "The store's entry-point note, relative to the store; knowledge_get {file:'index'} reads it." },
        rules: { type: 'string', default: 'vault-plan.md', description: "The store's rules file, relative to the store; knowledge_get {file:'rules'} reads it." },
      },
    },
  },
};

const LINK_DEFAULTS = Object.fromEntries(
  Object.entries(STORE_CONFIG_SCHEMA.properties.link.properties).map(([key, spec]) => [key, spec.default]),
);

const FILES_DEFAULTS = Object.fromEntries(
  Object.entries(STORE_CONFIG_SCHEMA.properties.files.properties).map(([key, spec]) => [key, spec.default]),
);

// Embedding settings, highest first: an explicit option, KNOWLEDGE_EMBED_{PROVIDER,
// URL,API_KEY,MODEL}, the store file's `embed.*`, then the hash default. A null
// model or url means the provider's own default applies.
export function loadEmbedConfig(root, options = {}, env = process.env) {
  const file = readStoreConfig(root).embed;
  const embed = file && typeof file === 'object' ? file : {};
  return {
    provider: options.provider || env.KNOWLEDGE_EMBED_PROVIDER || embed.provider || 'hash',
    model: options.model || env.KNOWLEDGE_EMBED_MODEL || embed.model || null,
    url: options.embedUrl || env.KNOWLEDGE_EMBED_URL || embed.url || null,
    apiKey: options.embedApiKey || env.KNOWLEDGE_EMBED_API_KEY || embed.api_key || null,
  };
}

// Which ontology file index, status and search use, or null when the feature is
// off. `explicit` marks a configured path, whose absence is reported; a missing
// file at the default location is not. An unreadable config file means unset.
export function loadOntologyConfig(root, env = process.env) {
  let value = env.KNOWLEDGE_ONTOLOGY;
  if (!value) {
    try {
      value = readStoreConfig(root).ontology;
    } catch {
      return null;
    }
  }
  if (value === true) return { path: ARTIFACT_PATHS.ontology[0], explicit: false };
  return typeof value === 'string' && value && value !== 'off' ? { path: value, explicit: true } : null;
}

// Search and window settings. `min` is the lowest value that is on; `zero` also
// allows 0, which turns the thing off.
const SETTINGS = {
  embed_chars: { option: 'embedChars', env: 'KNOWLEDGE_EMBED_CHARS', flag: '--embed-chars', min: 128, max: 32768, integer: true, zero: true },
  lexical_weight: { option: 'lexicalWeight', env: 'KNOWLEDGE_LEXICAL_WEIGHT', flag: '--lexical-weight', min: 0, max: 1 },
  trigram_share: { option: 'trigramShare', env: 'KNOWLEDGE_TRIGRAM_SHARE', flag: '--trigram-share', min: 0, max: 1 },
};
const SPAN_SETTINGS = {
  chars: { option: 'spanChars', env: 'KNOWLEDGE_SPAN_CHARS', flag: '--span-chars', min: 100, max: 4000, integer: true, zero: true, fallback: 300 },
  neighbors: { option: 'spanNeighbors', env: 'KNOWLEDGE_SPAN_NEIGHBORS', flag: '--span-neighbors', min: 0, max: 10, integer: true, fallback: 1 },
  weight: { option: 'spanWeight', env: 'KNOWLEDGE_SPAN_WEIGHT', flag: '--span-weight', min: 0, max: 1, fallback: 0 },
  candidates: { option: 'spanCandidates', env: 'KNOWLEDGE_SPAN_CANDIDATES', flag: '--span-candidates', min: 1, max: 200, integer: true, fallback: 20 },
};
const TUNABLES = ['embed_chars', 'lexical_weight', 'trigram_share', 'span', 'graph_expand'];

function resolveSetting(spec, options, env, stored, storedName) {
  let name = `${spec.option} (${spec.flag}, ${spec.env})`;
  let given = options[spec.option] ?? (env[spec.env] === '' ? undefined : env[spec.env]);
  if (given === undefined) {
    given = stored ?? undefined;
    name = storedName;
  }
  if (given === undefined) return null;
  const value = String(given).trim() === '' ? NaN : Number(given);
  const inRange = (value >= spec.min && value <= spec.max) || (spec.zero && value === 0);
  if (!inRange || (spec.integer && !Number.isInteger(value))) {
    throw new Error(`${name} must be ${spec.integer ? 'an integer' : 'a number'} from ${spec.min} to ${spec.max}${spec.zero ? ', or 0' : ''}`);
  }
  return value;
}

// Highest first: option, env, calibration entry, default. null means nothing set
// it, so the engine's own default applies. `span` is null unless some span value
// is set and its chunk size is not 0.
export function resolveSettings(options = {}, env = process.env, entry = null) {
  const settings = Object.fromEntries(Object.entries(SETTINGS).map(([key, spec]) => (
    [key, resolveSetting(spec, options, env, entry?.[key], `calibration ${key}`)])));
  const span = Object.entries(SPAN_SETTINGS).map(([key, spec]) => (
    [key, spec, resolveSetting(spec, options, env, entry?.span?.[key], `calibration span.${key}`)]));
  const set = span.some(([, , value]) => value !== null);
  const values = set ? Object.fromEntries(span.map(([key, spec, value]) => [key, value ?? spec.fallback])) : null;
  return { ...settings, span: values?.chars ? values : null };
}

export function calibrationKey(provider, model) {
  return `${provider}/${String(model).replace(/:latest$/, '')}`;
}

// The stored entry for this model, or null when it holds no value.
export function calibrationEntry(root, provider, model) {
  const entry = readStoreConfig(root).calibration?.[calibrationKey(provider, model)];
  return entry && TUNABLES.some((key) => entry[key] !== undefined) ? entry : null;
}

// Settings for a search on an index with this metadata. An entry was measured
// under one embedding window, so it applies only to an index built with it.
// `options.calibration: false` ignores the entry.
export function searchSettings(root, metadata, options = {}, env = process.env) {
  const { embedding_provider: provider, embedding_model: model, embedding_context_chars: built } = metadata;
  const entry = options.calibration === false ? null : calibrationEntry(root, provider, model);
  if (!entry) return { ...resolveSettings(options, env), calibration: null };
  // Resolved as index resolves it, so both read the entry's window alike.
  const window = embeddingContextChars(provider, model, resolveSettings({}, {}, entry).embed_chars);
  const applied = built === (window ? String(window) : 'unbounded');
  return {
    ...resolveSettings(options, env, applied ? entry : null),
    calibration: { key: calibrationKey(provider, model), applied },
  };
}

// Weight of 'on', and the value used when nothing sets graph_expand (null: off).
export const GRAPH_RRF_WEIGHT = 0.2;
export const GRAPH_EXPAND_FALLBACK = null;

function parseGraphExpand(value, source) {
  const bad = () => new Error(`${source} must be off, on, a weight above 0 up to 1, <weight>:<hops> or <weight>:<hops>:pagerank (hops 1 or 2), or {weight, hops, rank}`);
  let weight = GRAPH_RRF_WEIGHT;
  let hops = 1;
  let rank = 'degree';
  if (value === false || value === 'off') return null;
  if (value === true || value === 'on') return { weight, hops, rank };
  if (typeof value === 'number') {
    weight = value;
  } else if (typeof value === 'string') {
    const parts = value.trim().split(':');
    if (parts.length > 3 || parts.some((part) => part.trim() === '')) throw bad();
    weight = Number(parts[0]);
    if (parts.length > 1) hops = Number(parts[1]);
    if (parts.length > 2) {
      if (parts[2] !== 'pagerank') throw bad();
      rank = 'pagerank';
    }
  } else if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (Object.keys(value).some((key) => !['weight', 'hops', 'rank'].includes(key))) throw bad();
    weight = value.weight ?? weight;
    hops = value.hops ?? hops;
    rank = value.rank ?? rank;
    if (typeof weight !== 'number' || typeof hops !== 'number' || !['degree', 'pagerank'].includes(rank)) throw bad();
  } else {
    throw bad();
  }
  if (!Number.isFinite(weight) || weight <= 0 || weight > 1 || (hops !== 1 && hops !== 2)) throw bad();
  return { weight, hops, rank };
}

// Highest first: option, KNOWLEDGE_GRAPH_EXPAND, `search.graph_expand`, the
// model's calibration entry, then GRAPH_EXPAND_FALLBACK. An 'off' at a higher
// level beats any lower one. Returns {weight, hops, rank}, or null for off/unset.
export function graphExpandSetting(root, metadata = {}, options = {}, env = process.env) {
  const given = (value) => value !== undefined && value !== null && value !== '';
  if (given(options.graphExpand)) return parseGraphExpand(options.graphExpand, 'option graphExpand (--graph-expand)');
  if (given(env.KNOWLEDGE_GRAPH_EXPAND)) return parseGraphExpand(env.KNOWLEDGE_GRAPH_EXPAND, 'env KNOWLEDGE_GRAPH_EXPAND');
  const stored = readStoreConfig(root).search?.graph_expand;
  if (given(stored)) return parseGraphExpand(stored, 'config search.graph_expand');
  const entry = options.calibration === false ? null
    : calibrationEntry(root, metadata?.embedding_provider, metadata?.embedding_model);
  if (given(entry?.graph_expand)) return parseGraphExpand(entry.graph_expand, 'calibration graph_expand');
  return GRAPH_EXPAND_FALLBACK === null ? null : parseGraphExpand(GRAPH_EXPAND_FALLBACK, 'fallback graph_expand');
}

// Highest first: a boolean option, KNOWLEDGE_RECENCY=on|off, the store file's
// `search.recency`, then off.
export function recencyEnabled(root, options = {}, env = process.env) {
  if (typeof options.recency === 'boolean') return options.recency;
  if (env.KNOWLEDGE_RECENCY === 'on') return true;
  if (env.KNOWLEDGE_RECENCY === 'off') return false;
  return readStoreConfig(root).search?.recency === true;
}

// Env overrides the file: KNOWLEDGE_NOTES_DIR, KNOWLEDGE_LINK_MOC, KNOWLEDGE_LINK_MAX.
export function loadStoreConfig(root, env = process.env) {
  const file = readStoreConfig(root);
  const link = { ...LINK_DEFAULTS, ...(file.link && typeof file.link === 'object' ? file.link : {}) };
  const files = { ...FILES_DEFAULTS, ...(file.files && typeof file.files === 'object' ? file.files : {}) };
  if (env.KNOWLEDGE_LINK_MOC) link.moc = env.KNOWLEDGE_LINK_MOC;
  if (env.KNOWLEDGE_LINK_MAX && Number.isInteger(Number(env.KNOWLEDGE_LINK_MAX))) link.max_links = Number(env.KNOWLEDGE_LINK_MAX);
  return {
    ...file,
    notes_dir: env.KNOWLEDGE_NOTES_DIR || file.notes_dir || STORE_CONFIG_SCHEMA.properties.notes_dir.default,
    ontology: file.ontology ?? null,
    link,
    files,
  };
}
