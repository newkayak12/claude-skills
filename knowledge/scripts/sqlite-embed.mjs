// Embedding providers, their windows and prompts, for documents and queries.
import { createHash } from 'node:crypto';
import { tokenize } from './sqlite-lexical.mjs';

const DEFAULT_DIMENSIONS = 384;
const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
const DEFAULT_OLLAMA_MODEL = 'embeddinggemma';
const EMBED_PROVIDERS = ['hash', 'ollama', 'openai'];

function hashEmbedding(text, dimensions = DEFAULT_DIMENSIONS) {
  const vector = new Float32Array(dimensions);
  for (const token of tokenize(text)) {
    const digest = createHash('sha256').update(token).digest();
    const first = digest.readUInt32LE(0) % dimensions;
    const second = digest.readUInt32LE(4) % dimensions;
    const weight = token.startsWith('~') ? 0.35 : 1;
    vector[first] += (digest[8] & 1 ? 1 : -1) * weight;
    vector[second] += (digest[9] & 1 ? 1 : -1) * weight * 0.5;
  }
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm);
  if (norm) for (let index = 0; index < vector.length; index += 1) vector[index] /= norm;
  return vector;
}

function normalizeVector(values) {
  const vector = Float32Array.from(values);
  let norm = 0;
  for (const value of vector) {
    if (!Number.isFinite(value)) throw new Error('Embedding contains a non-finite value');
    norm += value * value;
  }
  norm = Math.sqrt(norm);
  if (norm) for (let index = 0; index < vector.length; index += 1) vector[index] /= norm;
  return vector;
}

// An embedding model silently drops whatever runs past its context window, so a
// long note is indexed by its opening and the rest is invisible to semantic
// search while full-text still matches it — a note that only lexical can find.
// The budget is in characters, not tokens, because the tokenizer is not
// available here; for CJK text one token per character is the conservative
// direction to be wrong in. Only models with a known window get one.
const EMBEDDING_CONTEXT_CHARS = {
  embeddinggemma: 1800,
  // E5 takes 512 tokens and a server such as TEI refuses longer input outright.
  e5: 460,
};

function embeddingContextChars(provider, model, override = null) {
  if (override !== null && Number.isFinite(override)) return override > 0 ? override : null;
  if (provider === 'openai') {
    return /e5/i.test(String(model || '').split('/').pop()) ? EMBEDDING_CONTEXT_CHARS.e5 : null;
  }
  if (provider !== 'ollama') return null;
  const family = String(model || '').split(':')[0].trim().toLowerCase();
  return EMBEDDING_CONTEXT_CHARS[family] ?? null;
}

// Token windows of families whose endpoint does not report one.
const CONTEXT_TOKENS = { e5: 512 };

// The model's context window in tokens, or null when it cannot be known. ollama
// reports the trained length and may load the model with less (`num_ctx`).
async function modelContextTokens(provider, model, options = {}) {
  if (provider === 'openai') {
    return /e5/i.test(String(model || '').split('/').pop()) ? CONTEXT_TOKENS.e5 : null;
  }
  if (provider !== 'ollama') return null;
  try {
    const response = await fetch(new URL('/api/show', options.ollamaUrl || DEFAULT_OLLAMA_URL), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) return null;
    const payload = await response.json();
    const loaded = Number(/^num_ctx\s+(\d+)/m.exec(payload.parameters || '')?.[1]);
    const trained = Number(Object.entries(payload.model_info || {})
      .find(([key]) => key.endsWith('.context_length'))?.[1]);
    const known = [loaded, trained].filter((value) => value > 0);
    return known.length ? Math.min(...known) : null;
  } catch {
    return null;
  }
}

// Windows overlap so a passage straddling a boundary is whole in one of them.
function textWindows(text, budget) {
  const value = String(text ?? '');
  if (!budget || value.length <= budget) return [value];
  const stride = Math.max(1, Math.floor(budget * 0.85));
  const windows = [];
  for (let start = 0; start < value.length; start += stride) {
    windows.push(value.slice(start, start + budget));
    if (start + budget >= value.length) break;
  }
  return windows;
}

// Mean-pooling the windows keeps one vector per document, so the rest of the
// engine — grouping, fusion, promotion — is untouched by how long a note is.
function poolVectors(vectors) {
  if (vectors.length === 1) return vectors[0];
  const pooled = new Float32Array(vectors[0].length);
  for (const vector of vectors) {
    for (let index = 0; index < pooled.length; index += 1) pooled[index] += vector[index];
  }
  return normalizeVector(pooled);
}

// EmbeddingGemma is trained with an instruction glued to the front of the text,
// and it encodes a question and a stored passage differently: a query carries
// `task: search result | query: …`, a document carries `title: … | text: …`.
// Ollama's /api/embed does not add them — raw text goes in, so without this an
// index embeds every question as if it were a passage, which is the exact case
// the asymmetric training was for. Prompts are model-specific, so an unknown
// model gets none rather than a guess; the id is recorded in the index metadata
// so a query is only ever prefixed the way its documents were.
const EMBEDDING_PROMPTS = {
  embeddinggemma: {
    id: 'embeddinggemma-v1',
    document: (title, text) => `title: ${String(title || '').trim() || 'none'} | text: ${text}`,
    query: (text) => `task: search result | query: ${text}`,
  },
  // The E5 family is trained with `query: ` and `passage: ` glued to the text.
  e5: {
    id: 'e5-v1',
    document: (title, text) => `passage: ${[String(title || '').trim(), text].filter(Boolean).join('\n')}`,
    query: (text) => `query: ${text}`,
  },
};

function embeddingPrompt(provider, model) {
  if (provider === 'openai') {
    // The model is named by the endpoint (e.g. intfloat/multilingual-e5-base).
    const base = String(model || '').split('/').pop();
    return /e5/i.test(base) ? EMBEDDING_PROMPTS.e5 : null;
  }
  if (provider !== 'ollama') return null;
  const family = String(model || '').split(':')[0].trim().toLowerCase();
  return EMBEDDING_PROMPTS[family] ?? null;
}

function promptById(id) {
  if (!id || id === 'none') return null;
  return Object.values(EMBEDDING_PROMPTS).find((prompt) => prompt.id === id) ?? null;
}

async function ollamaEmbeddings(texts, options) {
  const endpoint = new URL('/api/embed', options.ollamaUrl).toString();
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: options.model, input: texts }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error(`Ollama embedding failed (${response.status}): ${detail}`);
  }
  const payload = await response.json();
  if (!Array.isArray(payload.embeddings) || payload.embeddings.length !== texts.length) {
    throw new Error('Ollama returned an invalid embeddings response');
  }
  return payload.embeddings.map(normalizeVector);
}

// OpenAI-compatible `POST <url>/v1/embeddings` (OpenAI, TEI, vLLM, …). A url that
// already ends in `/v1` is accepted; the key is sent only when one is set.
async function openaiEmbeddings(texts, options) {
  if (!options.embedUrl) throw new Error('openai embedding provider needs KNOWLEDGE_EMBED_URL or embed.url');
  const base = String(options.embedUrl).replace(/\/+$/, '').replace(/\/v1$/, '');
  const headers = { 'content-type': 'application/json' };
  if (options.embedApiKey) headers.authorization = `Bearer ${options.embedApiKey}`;
  const response = await fetch(`${base}/v1/embeddings`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model: options.model, input: texts }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error(`OpenAI-compatible embedding failed (${response.status}): ${detail}`);
  }
  const payload = await response.json();
  const data = Array.isArray(payload.data) ? [...payload.data] : [];
  if (data.length !== texts.length || data.some((item) => !Array.isArray(item?.embedding))) {
    throw new Error('OpenAI-compatible endpoint returned an invalid embeddings response');
  }
  data.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  return data.map((item) => normalizeVector(item.embedding));
}

async function embedTexts(texts, options) {
  if (options.provider === 'hash') {
    return texts.map((text) => hashEmbedding(text, options.dimensions));
  }
  const embed = options.provider === 'openai' ? openaiEmbeddings : ollamaEmbeddings;
  const embeddings = [];
  for (let index = 0; index < texts.length; index += 32) {
    embeddings.push(...await embed(texts.slice(index, index + 32), options));
  }
  return embeddings;
}

// What a query vector depends on: an index rebuilt under another model needs another one.
function embeddingKey(metadata) {
  return ['embedding_provider', 'embedding_model', 'embedding_dimensions', 'embedding_prompt']
    .map((key) => metadata[key]).join('\u0000');
}

async function queryEmbedding(text, metadata, options = {}) {
  const provider = metadata.embedding_provider;
  const dimensions = Number(metadata.embedding_dimensions);
  if (provider === 'hash') return hashEmbedding(text, dimensions);
  if (provider === 'ollama') {
    // An index built before prompts existed carries no `embedding_prompt`, and
    // prefixing a query its documents never saw would shift it away from them.
    const prompt = promptById(metadata.embedding_prompt);
    return (await ollamaEmbeddings([prompt ? prompt.query(text) : text], {
      model: metadata.embedding_model,
      ollamaUrl: options.ollamaUrl || process.env.OLLAMA_HOST || DEFAULT_OLLAMA_URL,
    }))[0];
  }
  if (provider === 'openai') {
    const prompt = promptById(metadata.embedding_prompt);
    return (await openaiEmbeddings([prompt ? prompt.query(text) : text], {
      model: metadata.embedding_model,
      embedUrl: options.embedUrl,
      embedApiKey: options.embedApiKey,
    }))[0];
  }
  throw new Error(`Unsupported index embedding provider: ${provider}`);
}

function embeddingQuality(provider) {
  return provider === 'hash' ? 'lexical-baseline' : 'semantic';
}

export {
  DEFAULT_DIMENSIONS,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_OLLAMA_URL,
  EMBED_PROVIDERS,
  embedTexts,
  embeddingContextChars,
  embeddingKey,
  embeddingPrompt,
  embeddingQuality,
  hashEmbedding,
  modelContextTokens,
  poolVectors,
  promptById,
  queryEmbedding,
  textWindows,
};
