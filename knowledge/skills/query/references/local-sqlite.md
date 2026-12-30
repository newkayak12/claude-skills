# Local SQLite Retrieval

Read this reference when a query should use the `knowledge-local` MCP server or when the user asks to build, refresh, inspect, or run the local SQLite index.

## Data Ownership

The linked Markdown vault and portable JSONL artifacts are canonical and suitable for Git:

```text
notes/**/*.md
_knowledge/catalog.jsonl
_rag/chunks.jsonl
_graph/nodes.jsonl
_graph/edges.jsonl
```

`.knowledge/knowledge.sqlite` is a derived local index. Do not treat it as the source of truth or commit it merely to synchronize knowledge. Rebuild it after pulling source changes. Ollama model volumes are also local runtime state, not repository data.

## MCP Query Path

Use the fully qualified tools from the `knowledge-local` MCP server when available:

1. Call `mcp__knowledge-local__knowledge_status`.
2. If the index is absent or `stale: true`, call `mcp__knowledge-local__knowledge_index`.
3. Call `mcp__knowledge-local__knowledge_search` for lookup and synthesis questions.
4. Call `mcp__knowledge-local__knowledge_get` when a top result needs its complete text or metadata.
5. Call `mcp__knowledge-local__knowledge_neighbors` for dependency, ownership, lineage, or impact questions; pass `question` for questions with sides ([graph expansion](#graph-expansion-optional-off-until-set-or-calibrated)).
6. Answer from returned `source_ref`, `path`, IDs, and evidence. Do not cite the SQLite file itself as the original source.

Some hosts add a plugin namespace to MCP tool names. If the exact prefix differs, select the connected `knowledge-local` tool whose final tool name is `knowledge_status`, `knowledge_index`, `knowledge_search`, `knowledge_get`, or `knowledge_neighbors`.

`knowledge_search` runs hybrid SQLite FTS5 and vector retrieval. Search results are evidence candidates, not automatically true claims. Fetch the underlying record when the snippet does not contain enough context.

## Reading Retrieval Diagnostics

Every search result carries the fields needed to judge whether retrieval actually worked:

| Field | Meaning |
|---|---|
| `retrieval` | `fts`, `hybrid-fts-vector`, `vector`, or `empty` for the returned set |
| `lexical_candidates` | Documents the full-text query matched before fusion |
| `lexical_word_matches` / `lexical_trigram_matches` | Exact-token and substring match counts |
| `lexical_matches_returned` | How many returned results were lexical matches |
| `embedding_quality` | `lexical-baseline` for `hash`, `semantic` for `ollama` |
| `fusion_weights` | The semantic/lexical weighting applied for this provider |
| `group` / `distinct_notes` | `note` keeps one best result per note; `distinct_notes` counts notes in the returned set |
| `candidates_before_grouping` | Ranked candidates before per-note grouping and the limit |
| `embedding_prompt` | Prompt template the index was built with (`embeddinggemma-v1`, or `none`) |
| `reranked` / `rerank_model` / `rerank_depth` | Whether a cross-encoder reordered the shortlist, and with what |
| `rerank_error` | Set when an attached reranker failed; the returned order is the fused fallback |
| `relation_participant_evicted_ids` | Notes that left the window to make room for promoted participants |
| `evidence` | `weak`, `reason`, `top_cos`, `lexical_hit`, `rare_terms`, `thresholds`: whether the search found evidence at all; it never changes ranking |

`evidence` thresholds can be overridden (flag, then env, then default; MCP takes the env):

| CLI flag | Env | Default |
|---|---|---|
| `--evidence-min-cos` | `KNOWLEDGE_EVIDENCE_MIN_COS` | floor calibrated at index time |
| `--evidence-lexical-share` | `KNOWLEDGE_EVIDENCE_LEXICAL_SHARE` | 0.5 |
| `--evidence-rare-share` | `KNOWLEDGE_EVIDENCE_RARE_SHARE` | 0.1 |

Under a trained embedding, `thresholds.top_cos: null` beside a numeric `top_cos` means no floor was
calibrated: `weak: false` is then not a judgement, and the index must be rebuilt.
`KNOWLEDGE_EVIDENCE_MIN_COS=0` turns the cosine rule off, for example for a general-knowledge vault.

Under `hash` evidence is not judged: `weak` is false unless nothing was returned, `reason` says
`not judged: hash embedding (lexical-baseline)`, and the thresholds have no effect on `weak`. `reason`
is set for hash only; a no-floor trained index still shows as `thresholds.top_cos: null`. Hash no
longer flags off-topic questions: before the change it judged 22/686 answerable questions weak on
the second vault, and it flagged 6/35 and 3/35 off-topic questions that now pass unflagged.

## Grouping and Filters

Results are grouped **one per note** by default: a heavily chunked note would otherwise fill the
top slots with its own chunks and leave no room for the sibling notes a multi-note question needs.
Pass `--group none` (MCP: `group: "none"`) to see every chunk.

Scoped lookups use the metadata the indexer already stores, so no raw SQL is needed:

```bash
sqlite-knowledge search "상품" --domain goods --doc-type 정책 --section 주장 --path-prefix wms/goods
sqlite-knowledge list --domain goods --doc-type 정책          # no query, filters only
sqlite-knowledge status                                       # lists filterable metadata keys
```

`--doc-type` and `--section` match `doc_type` / `section` at the record's top level or under
`metadata`. `list` requires at least one filter and orders by path.

Further filters, for `search`, `list` and `eval`:

| CLI flag | MCP argument | Matches |
|---|---|---|
| `--tags a,b` | `tags: ["a","b"]` | documents carrying **all** the tags (NFKC, trimmed, lowercased) |
| `--type decision` | `type` | one class: `source`, `note`, `decision`, `runbook` |
| `--date-from 2026-01-01` | `date_from` | document day on or after, inclusive |
| `--date-to 2026-03-31` | `date_to` | document day on or before, inclusive |
| `--source-kind url` | `source_kind` | `url`, `mcp`, `file`, or an explicit value |

```bash
sqlite-knowledge search "환불" --type decision --tags billing --date-from 2026-01-01
sqlite-knowledge list --source-kind url
```

All filters combine with AND and are applied to vector and full-text candidates before any limit;
relation promotion and evidence see the same scope. Over MCP an empty value is no filter; a CLI flag
needs a value, and an empty one is an error. An unknown type, an impossible or malformed date,
`date_from` later than `date_to`, non-string tags, or an argument `knowledge_search` does not list is
also an error.

Values are read at index time from the `catalog.jsonl` row or chunk record (top level or under
`metadata`), not from Markdown frontmatter. A chunk takes each value it does not state from its
parent note; its own value wins.

| Filter | Stored from |
|---|---|
| tags | `tags` (strings) |
| type | note: `type`, else `doc_type`; chunk: `doc_type`, else `type`, else the parent's. Checked in this order: `decision` → decision; `runbook` or `workflow` → runbook; `source`, `api`, `code`, `ticket`, or a path under `sources/` → source; anything else → note. Graph nodes have no type |
| date | the first of `updated`, `date`, `last_updated`, `captured_at` that is `YYYY-MM-DD`, optionally with `T` or a space, a time and `Z` or `±hh:mm` (no zone = UTC), taken as the UTC day. Other forms (`2026-1-5`, a number) are skipped |
| source_kind | `source_kind` if given; else from `source_refs` or `sources`: starts with `mcp:` → mcp, contains `://` → url, other strings → file (any match counts). A chunk with none, and none on its parent, uses its own `source_ref` |

A chunk's own `doc_type` wins over its parent's (a `doc_type: note` chunk under a decision note is
`note`), but a path under `sources/` still makes it `source`. The path is the chunk's own, else its
parent's, so under a note that is a source only because of its path, a chunk with its own path outside
`sources/` and no type is `note`; under a note with `type: source` it inherits `source`.
`--domain` also returns chunks with no domain whose parent note matches.

With any filter a search result (CLI `search`, MCP `knowledge_search`) carries `filter`: the applied
values (`dateFrom`, `dateTo`, `sourceKind` by those names), `documents` (how many are in scope) and,
with a date filter only, `undated`. Without filters the key is absent. `list` echoes the applied
values under `filters`, with no `documents` or `undated` count. `eval` applies the filters but does
not report them.

**Undated documents** are excluded by a date filter. In a search result, `filter.undated` counts the
notes and chunks that match every other filter but have no date. Above 0 it means their dates are
unknown: search again without the date filter instead of concluding the vault has no evidence. An
empty `list` or a low `eval` recall under a date filter does not show undated documents: run `search`
with the same filters and read `filter.undated`, or repeat without the date filter. The documented
`catalog.jsonl` shape has no date field, so a vault without dates can match nothing.

**Rebuild:** an index built before these filters rejects `tags`, `type`, `date_from`, `date_to` and
`source_kind` until `knowledge_index` runs again (stored embeddings are reused); other searches keep
working.

`lexical_candidates` above `lexical_matches_returned`, or `retrieval: vector` on a query using
vault vocabulary, means the terms exist in the corpus but did not survive ranking. Re-query with the
exact note title, alias, or source symbol before grading coverage or concluding the vault cannot
answer.

Ranking fuses two ordered lists over their union: a lexical list (exact tokens plus a trigram
substring index, so inflected Korean forms still match) and a semantic list. Documents with no
indexed body, such as bare graph-node records, are excluded from semantic candidates so they cannot
displace real notes; they remain reachable by title, `knowledge_get`, and `knowledge_neighbors`.
Each FTS table is ranked per column (`title`, `terms`, `body`) and those rank lists are fused too,
so a title or curated-alias match outranks a passing body mention regardless of note length.
Under `hash` the vector signal carries no weight at all: lexical evidence decides the order whenever
any term matches, and the vectors only order the fallback when nothing matches lexically (`retrieval:
vector`, every `score` zero, results sorted by `semantic_score`).

## Embedding Modes

| Provider | Use when | Behavior |
|---|---|---|
| `hash` | No local model service is installed | Dependency-free lexical feature hashing; useful as a portable baseline, but not a semantic model |
| `ollama` | Local Ollama and an embedding model are available | Semantic embeddings from Ollama `/api/embed`; the same model is used for documents and queries |

Prefer `ollama` when semantic recall materially matters and the user has it available. Do not silently download a model. The default Ollama model is `embeddinggemma`; set `KNOWLEDGE_EMBED_MODEL` or pass `model` to `knowledge_index` to change it.

Measured on a 94-question vault with the engine and corpus held fixed, the provider is the largest single retrieval lever: `hash` → `embeddinggemma` moved hits 43 → 62, recall@10 0.631 → 0.803, MRR 0.558 → 0.791. When a user reports that paraphrased or spoken-style questions miss, name the provider before proposing vocabulary work.

`embeddinggemma` is trained for asymmetric retrieval, so the indexer prefixes documents with `title: … | text: …` and queries with `task: search result | query: …`, and records the template id in the index. An index reporting `embedding_prompt: none` under that model predates the prompts; rebuild it. Documents longer than the model's context (1800 characters for `embeddinggemma`) are embedded in overlapping windows and mean-pooled rather than truncated — `documents_windowed` counts them at build time.

## Reranker (optional, user-attached)

A cross-encoder reads the query and one candidate together and can settle what bi-encoder similarity cannot. It is attached the same way Ollama is: **nothing is installed, nothing is required, and an absent endpoint is not an error.**

```bash
node --no-warnings knowledge/scripts/sqlite-knowledge.mjs search "출고 취소 처리" \
  --root /path/to/vault \
  --reranker-url http://127.0.0.1:8080 \
  --reranker-model bge-reranker-v2-m3
```

- The wire format is the Cohere/Jina `/v1/rerank` shape that llama.cpp's server and text-embeddings-inference both speak. A llama.cpp reranker needs `--embedding --pooling rank`.
- `--rerank-depth` (default 50) bounds the shortlist; the tail keeps its fused order.
- Reranking runs **before** the result window is built, so relation-participant promotion still decides retrievability on the order a reader sees.
- A failing endpoint falls back to fused order and sets `rerank_error`. Search keeps working, but a run scored with a reranker is not comparable to one without — `eval` records the reranker in its output for that reason.

**Before attaching one, measure its ceiling.** A reranker can only reorder what retrieval already returned, so its maximum possible gain is `recall@50 − recall@10` — except for relation participants, which a reranker can pull in from any depth by lifting their relation note into the top eight. Run `eval --k 10` and `eval --k 50` on the same index: if the required notes missing at k=10 are also missing at k=50, a reranker cannot recover them and the gap is a retrieval or catalog problem, not a ranking one.

## Graph expansion (optional, off until set or calibrated)

A search can add up to two notes linked to its best results, over the `_graph/edges.jsonl` edges, at
the end of the result window. Results 1-5 never move, so a limit of 5 or less adds nothing. It runs
when a setting or a saved calibration says so; otherwise the search is unchanged.

**Setting.** First one set wins: CLI `--graph-expand` / MCP `graph_expand`, env
`KNOWLEDGE_GRAPH_EXPAND`, `_knowledge/config.json` `search.graph_expand`, the model's calibration
entry, then off. An `off` at a higher level beats a lower one. Forms:

| Value | Means |
|---|---|
| `off` | never |
| `auto` | run only when the gate opens |
| `on` | always; for a decomposed sub-query |
| `{mode, gap, min_cos, merge, hops}` | object (MCP or config): `mode` off/auto/on (default auto), `gap` 0-2, `min_cos` -1 to 1, `merge` `slots`/`beat`, `hops` 1/2 |

What a value leaves unsaid comes from the calibration entry, then the defaults: `gap` 0.05, `hops` 1,
`merge` `slots` under `hash` and `beat` otherwise, `min_cos` the lowest cosine among the window's
notes. The replaced `weight[:hops[:pagerank]]` form is an error from an option, env or
`search.graph_expand`, and is ignored inside a calibration entry.

- **Stored at index time.** Edge kind (`parent`, `child`, `moc`, `index`, `tag` are structure and are
  never walked), node degree and specificity (1 / degree).
- **Gate.** `auto` opens when the cosine gap between the two best notes of the window is below `gap`.
  No query vector, or an index without the graph columns, keeps it closed.
- **Walk.** Seeds are the first 5 notes of the window and up to 5 non-note graph nodes whose name or
  alias occurs in the query, weighted by specificity. Personalized PageRank, 1 or 2 hops, edges in
  both directions; a hub passes and receives less. A node without a note is only a bridge.
- **Judge.** A reached note not already in the window is scored by its stored vectors inside the
  active filter, dropped below `min_cos`, and at most 2 are kept (ordered by cosine; by first-pass
  rank under `hash`). Hop 2 starts from the hop 1 survivors and does not run without any. An attached
  reranker can only remove survivors.
- **Merge.** A short window is filled first. Otherwise a survivor replaces a result from position 6
  down (graph-node results first, then notes from the bottom; relation-promoted ones stay).
  `slots` always takes the place; `beat` only with better evidence than the note it replaces.
  With recency on, a superseded note is placed only below the note that replaces it.
- **Reply.** `graph_expand` (absent when off): `mode`, `gate {open, gap, reason}`, `engine`, `seeds`,
  `hops`, `min_cos`, `merge`, `kept_ids`, `dropped [{id, reason}]`, `placed_ids`, `evicted_ids`.
  A placed result carries `graph_expanded {hop}`.
- **From one node.** `knowledge_neighbors` (CLI `neighbors <node> --question "..."`) with `question`
  walks from that node with no gate and returns the kept notes in `notes` (the edge listing is
  unchanged). The walk and the `min_cos` cut are those of search, but the notes are ordered by cosine
  and no reranker runs. `min_cos` and `hops` come from the calibration entry; without a `min_cos`
  the floor is the lowest cosine among the notes of the question's plain search.
  `direction`, `relationship` and `limit` apply to the edge listing only.
- **Calibration.** The `graph_expand` stage of `calibrate` builds two-answer queries from linked note
  pairs (at least 20, at most 400), and saves a setting for the model only when it finds more of both
  answers (cross-fitted t of 1.645) and no single-answer query loses MRR@8, found@5, found@8 or title
  found@8. Otherwise nothing is saved and expansion stays off. `calibrate --stages graph_expand` runs
  this stage alone. A `--stages` run of other stages that changes their values removes the stored
  `graph_expand`, which was measured on the old first pass. On the repo's synthetic associative
  fixture it saves nothing for `hash`.
- **Older indexes** have no graph columns: run `knowledge_index` once (stored embeddings are reused).
  Search works without it, and `graph_expand.gate.reason` says so.
- **Optional GraphQLite.** The walk runs in JavaScript. With `KNOWLEDGE_GRAPHQLITE` set to a library
  path, GraphQLite reads the neighbours from the same stored edges; if it fails, JavaScript runs and
  the reply carries `fallback`. `index` does not download it
  (`node knowledge/scripts/knowledge-graphqlite.mjs install` does).
- **Optional Redka cache.** `KNOWLEDGE_CACHE=redka` keeps the query-embedding and search-result
  cache in a local Redka server instead of the sqlite cache; `KNOWLEDGE_REDKA` is the binary path or
  `off`. Unset and `off` behave as before.

History, the replaced path (every query added `weight × rrf` to the neighbours of the top 5 notes;
none of these numbers describe the gated step, which has not been measured on a real vault):

- **Measured (own-baseline deltas, `query-eval`).** Real vault copy, 212 questions, embeddinggemma,
  hub-heavy graph (4392 nodes, 14388 edges): baseline found@5 .953, recall@8 .861, MRR@8 .815. Every
  arm lost or tied: `0.1:1` MRR -.019; `0.2:1` found@5 -.033, MRR -.224; `0.35:1` found@5 -.292,
  MRR -.449; `0.2:2` found@5 -.033, MRR -.245. The `neighbors` arm of `query-eval` (appends graph
  neighbours after the window; `--neighbors-gate always|sides`) scored found@5 -.033 (`always`) and
  -.005 (`sides`). Multi-note questions on the real vault were the only place a small gain showed
  (`0.1:1` recall@8 .712 → .735, `neighbors-sides` .712 → .720); single-note questions lost.
  The fixture graph has no note-to-note edge, so there every arm equals baseline and says nothing.
  `calibrate` chose `off` on all four settings.
- **PageRank cost.** `pagerank` rebuilds the in-memory graph on every search and is CPU bound: on the
  4392-node vault the 212-question run was stopped after 62 minutes and a 5-question probe after 15
  minutes without finishing, so that arm has no measured quality number.
- **Redka cache effect.** Rank order was identical with the cache off, sqlite and redka. In a
  persistent-index probe a second process made 0 embed calls under sqlite and under redka versus 100
  with the cache off. The real-vault Redka run used `--limit 50` questions.

Before relying on the gated step, compare `query-eval --weights store --graph-expand off` and `auto`
on your own vault.

## CLI

The MCP server uses the same implementation as the CLI:

```bash
node --no-warnings knowledge/scripts/sqlite-knowledge.mjs index --root /path/to/vault
node --no-warnings knowledge/scripts/sqlite-knowledge.mjs search "결제 실패 재시도" --root /path/to/vault
node --no-warnings knowledge/scripts/sqlite-knowledge.mjs neighbors PaymentService --root /path/to/vault
node --no-warnings knowledge/scripts/sqlite-knowledge.mjs status --root /path/to/vault
node --no-warnings knowledge/scripts/sqlite-knowledge.mjs eval --root /path/to/vault --k 10
node --no-warnings knowledge/scripts/sqlite-knowledge.mjs list --root /path/to/vault --domain wms --doc-type 정책
```

`eval` scores the index against the vault's own `_knowledge/questions.jsonl`: for each competency
question it reports the rank at which each `required_note_ids` entry was retrieved, plus aggregate
`recall_at_k` and `mrr`. Use it to prove a retrieval change helped instead of assuming it did.

For Ollama embeddings:

```bash
node --no-warnings knowledge/scripts/sqlite-knowledge.mjs index \
  --root /path/to/vault \
  --provider ollama \
  --model embeddinggemma
```

## Docker

`KNOWLEDGE_ROOT` is required (compose refuses to start without it; a relative default would mount
the plugin cache). Build or refresh the dependency-free index of the current project with:

```bash
KNOWLEDGE_ROOT=$PWD docker compose -f "${CLAUDE_PLUGIN_ROOT}/compose.yaml" run --rm knowledge-index
```

For semantic embeddings, start Ollama, pull the configured model once, and run the semantic profile:

```bash
export KNOWLEDGE_ROOT=$PWD
docker compose -f "${CLAUDE_PLUGIN_ROOT}/compose.yaml" --profile semantic up -d ollama
docker compose -f "${CLAUDE_PLUGIN_ROOT}/compose.yaml" exec ollama ollama pull embeddinggemma
docker compose -f "${CLAUDE_PLUGIN_ROOT}/compose.yaml" --profile semantic run --rm knowledge-index-ollama
```

The store under the mounted project receives `.knowledge/knowledge.sqlite` (by default
`knowledge-system/.knowledge/knowledge.sqlite`). The named `ollama-models` volume keeps model data outside Git. Claude Code normally uses the plugin's host-side stdio MCP server; Docker is an optional reproducible indexing/runtime path.

## Runtime Requirements

The indexer uses `node:sqlite` with FTS5 and the trigram tokenizer. Use Node 24+, where `node:sqlite`
is available without a flag. Node 22.5-23 needs `--experimental-sqlite`, and some 22.x builds ship a
bundled SQLite without FTS5, which fails at index time with `no such module: fts5`. The Docker path
above provides a known-good runtime.

## Failure Handling

- `ERR_UNKNOWN_BUILTIN_MODULE: No such built-in module: node:sqlite`: the runtime predates unflagged
  `node:sqlite`. Add `--experimental-sqlite` on Node 22.5-23, upgrade to Node 24+, or use Docker.
- `no such module: fts5`: this Node build's bundled SQLite lacks FTS5. Upgrade Node or use Docker.
- Schema mismatch on query (`uses schema ... requires ...`): the database predates the current index
  layout. Rebuild with `knowledge_index`.
- Missing index: build it once, then retry the query.
- Stale index: rebuild before making freshness-sensitive claims.
- Ollama unavailable or model missing: report the concrete error; use `hash` only if semantic quality is not a requirement.
- No useful hits: say the indexed corpus cannot support the answer and identify the missing source or term.
- Conflicting hits: preserve both citations and label the conflict.
