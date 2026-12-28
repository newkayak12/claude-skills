---
name: sqlite-index-builder
description: >-
  Use when building, refreshing or checking the local SQLite knowledge index. Triggers on: "SQLite index rebuild해줘",
  "knowledge.sqlite로 sync해줘", "refresh the index". Not for querying (query), notes (base-builder) or repairing
  misses (workflow).
scenarios:
  - "MD와 JSONL graph를 SQLite로 sync해줘"
  - "이 knowledge vault의 SQLite index를 rebuild해줘"
  - "catalog, RAG chunks, nodes, edges를 knowledge.sqlite로 변환해줘"
  - "Build a local SQLite index from this Markdown vault and graph JSONL"
  - "Refresh the local knowledge index after these note edits"
compatibility:
  recommended:
    - mcp__knowledge-local__knowledge_index
    - mcp__knowledge-local__knowledge_status
  optional:
    - mcp__knowledge-local__knowledge_search
    - mcp__knowledge-local__knowledge_neighbors
---

# SQLite Index Builder

Build or refresh `.knowledge/knowledge.sqlite` from portable knowledge artifacts. Markdown and JSONL remain canonical; SQLite is derived local state for FTS5, embeddings, and graph traversal.

## Input Contract

Discover the knowledge root from the user-provided path, the current directory, or the conventional `knowledge-system/`, `knowledge-base/`, and `knowledge-artifacts/` directories. The indexer consumes these files when present:

```text
_knowledge/catalog.jsonl
_rag/chunks.jsonl              # or rag/chunks.jsonl
_graph/nodes.jsonl             # or graph/nodes.jsonl
_graph/edges.jsonl             # or graph/edges.jsonl
```

Markdown is indexed through each catalog record's `path`; the indexer does not crawl arbitrary `*.md` files. If Markdown exists without `_knowledge/catalog.jsonl`, use `knowledge:base-builder` to create the catalog before indexing. If graph or RAG JSONL must be produced or repaired, use `knowledge:graph-builder` or `knowledge:rag-corpus-builder` first.

## Process

### Build

1. Inspect the discovered inputs and state which artifact types are present or missing.
2. Choose the embedding provider:
   - `hash` is the dependency-free default. It provides deterministic lexical feature vectors, not semantic-model embeddings, and search ranks full-text matches ahead of its vector similarity. Report this when the user expects semantic recall; the build result carries `embedding_quality: lexical-baseline` and a matching notice.
   - `ollama` provides semantic embeddings when a local Ollama endpoint and model already exist. Do not silently install Ollama or pull a model. The build itself does install the pinned sqlite-vector extension when it is missing (`KNOWLEDGE_SQLITE_VECTOR=off` skips it; a failure is one warning and the JavaScript path, retried on the next build).

   The provider is the largest single retrieval lever, and it is usually the wrong one to leave
   for last. Measured on a 94-question vault with the engine and corpus held fixed, swapping
   `hash` for `embeddinggemma` moved hits 43 → 62, recall@10 0.631 → 0.803, and MRR 0.558 → 0.791
   — more than the previous six engine versions combined. Paraphrased and operator-phrased
   questions are the ones `hash` cannot reach at all, so when eval misses cluster there, raise
   the provider before proposing vocabulary edits.

   Report `embedding_prompt` from the build result. `embeddinggemma` is trained for asymmetric
   retrieval and the indexer applies its query and document instructions; an index that reports
   `none` under that model predates the prompts and must be rebuilt to get them.

   Report `documents_windowed` as well. It counts notes too long for the model's context window,
   which are embedded in overlapping windows and pooled rather than truncated. A high count is
   not a failure, but it means the corpus is chunked more coarsely than the model can read in one
   pass; `knowledge:rag-corpus-builder` is where that is fixed, not `--embed-chars`.
3. When the `knowledge-local` MCP server is available, call `knowledge_status` and compare its reported root with the desired knowledge root. If they resolve to the same path, call `knowledge_index` with the selected provider and model; the MCP tool does not accept a per-call root. If the server is unavailable or points at a different root, run the bundled CLI with an explicit `--root` relative to the plugin root:

```bash
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/sqlite-knowledge.mjs" index \
  --root /path/to/vault \
  --provider hash
```

For an existing local Ollama model:

```bash
node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/sqlite-knowledge.mjs" index \
  --root /path/to/vault \
  --provider ollama \
  --model embeddinggemma
```

If `CLAUDE_PLUGIN_ROOT` is unavailable, resolve `../../scripts/sqlite-knowledge.mjs` from this `SKILL.md`.

The indexer requires Node 24+, or Node 22.5-23 with `--experimental-sqlite` and an FTS5-enabled SQLite build. On `No such built-in module: node:sqlite` or `no such module: fts5`, switch to the Docker path in the local SQLite reference instead of reporting the vault as unindexable.

The `index` operation rebuilds the SQLite schema and contents from the current source artifacts; it is not a live file sync. It is, however, **incremental where it costs**: a document whose embedded text is unchanged reuses its stored vector, so a rebuild after editing three notes embeds three documents, not the corpus. Everything else is rebuilt from scratch, so a deleted or renamed note cannot leave a stale row behind — the failure mode a partial reindex has and this does not.

Report `embeddings_reused` and `embeddings_computed`. A rebuild that recomputes everything when little changed means the cache was rejected: the provider, model, or prompt template differs from the existing index, or the schema version moved. That is correct behavior, not a fault — but say which it was rather than reporting a slow build as normal. Pass `--no-reuse-embeddings` to force a cold rebuild when a measurement needs one.

### Embedding model changed

`index` calibrates first when `_knowledge/config.json` has no entry for the provider and model (`KNOWLEDGE_CALIBRATE=off` skips it), so say it can take minutes and writes that file. To recalibrate by hand:

Run `knowledge_calibrate` (CLI: `sqlite-knowledge.mjs calibrate --root <vault> --provider <p> --model <m>`), reindex if it reports `reindex_needed`, then `eval`. It takes minutes and writes `_knowledge/config.json`, so say so first.

### Verify

After indexing:

1. Run `knowledge_status`, or the CLI `status --root /path/to/vault`.
2. Require the database to exist and report `stale: false`.
3. Compare the returned note, chunk, node, and edge counts with the discovered inputs. Explain legitimately absent artifact types instead of treating every zero as success.
4. When notes exist, run one bounded search smoke test using a term that appears verbatim in a known note title or alias, and confirm that note is returned with `lexical_match: true`. A smoke test whose results are all `lexical_match: false` indicates a ranking or tokenization problem, not a passing build. When graph nodes and edges exist, run one neighbor lookup for a known node.
5. Report `size` from status: documents, bytes, and `pgvector_advised` with its reason. When it is true, say so and offer `migrate` (README, "Backends and pgvector"); do not switch `storage.backend` — only sqlite is wired.
6. When `_knowledge/questions.jsonl` exists, run `eval --root /path/to/vault --k 10` and report `mrr`, `recall_at_k`, and `mean_distinct_notes`. A `mean_distinct_notes` well below k means chunks of one note are crowding the top slots; results are grouped per note by default, so this should only happen with `--group none`. Any competency question whose required notes are missing from the top k is a retrieval defect: name each missed question rather than reporting the build as clean, and hand off to `knowledge:workflow` for measured repair instead of accepting the score. This skill runs one eval; it does not repair.
7. Report as in Output Template below.

Do not cite the SQLite file as source evidence and do not commit it merely to share knowledge. Commit or synchronize the canonical Markdown and JSONL instead. Do not modify source artifacts during an index-only request.

Read [the local SQLite reference](../query/references/local-sqlite.md) when Docker operation, MCP routing, Ollama configuration, or failure recovery is needed.

## Output Template

Report the database path, source root, indexed counts, embedding provider/model/dimensions, fingerprint, and freshness.

Build result fields to carry: `embedding_quality`, `embedding_prompt`, `documents_windowed`, `embeddings_reused`, `embeddings_computed`.

## What Claude Does / What You Do

| Claude | You |
|--------|-----|
| Builds or refreshes the SQLite index from Markdown plus catalog, RAG, and graph JSONL and verifies it | Confirms the canonical inputs and when to rebuild |
| Runs one eval, names missed questions, hands repair to `knowledge:workflow` | Decides whether to run repair rounds |

## Related Skills

- `knowledge:base-builder` - create the Markdown catalog that controls note inclusion.
- `knowledge:graph-builder` - create or repair graph node and edge JSONL.
- `knowledge:rag-corpus-builder` - create or repair retrieval chunk JSONL.
- `knowledge:query` - query and cite evidence from an existing index after the build.
- `knowledge:workflow` - measured multi-round repair when eval misses questions.
