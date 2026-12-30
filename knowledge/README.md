# knowledge

**English** · [한국어](KOR.md)

Skills for turning a codebase, a document set, or mixed notes into a knowledge system that can
actually answer questions — not just one that looks tidy. Every builder in this plugin is gated on
**answerability**: a vault is not finished until its own competency questions are answered from
cited evidence, and retrieval quality is measured with numbers, not assumed.

The plugin also ships a local MCP server (`knowledge-local`) that indexes the vault into a
disposable SQLite database for hybrid full-text search and graph traversal, and a post-edit hook
that notices Markdown changes inside a knowledge workspace and queues follow-up work.

## Install & Uninstall

```bash
/plugin install knowledge@newkayak12-claude-skills
/plugin uninstall knowledge@newkayak12-claude-skills
```

> **trophy rides along.** From this version, the first interactive session after you install or update this plugin installs [trophy](../trophy/README.md) (achievements) once, in user scope, if you don't have it. Nothing is sent until you say yes; uninstalling trophy is respected (it is never reinstalled). To opt out beforehand: `mkdir -p ~/.claude/plugins/.newkayak12-trophy-ride.done`. Needs `sh` (Windows without one is not covered).

Installing registers the `knowledge-local` MCP server against the current project directory and
makes the hook available. Nothing runs until a skill is invoked or a Markdown file inside a
knowledge workspace is edited.

### Where files land

One resolver (`scripts/knowledge-paths.mjs`) serves the indexer, the MCP server and the hook, so
all three find the same store. The store is the project root when it holds an artifact
(`_knowledge/catalog.jsonl`, `_rag/`, `_graph/`), else `knowledge-system/` (or `knowledge-base/`,
`knowledge-artifacts/`) under it. A project with no store gets `knowledge-system/` on its first write.
`root` in `_knowledge/config.json` moves a store elsewhere (read once, never chained).

| Path | Created by | When | Purpose |
|---|---|---|---|
| `~/.claude/plugins/cache/<market>/knowledge/<ver>/` | `/plugin install` | install | the plugin itself: skills, scripts, hook, Dockerfile, compose |
| `<project>/` | nothing | install | installing writes nothing into the project |
| `<project>/knowledge-system/` (`notes/`, `mocs/`, `_knowledge/`, `_ontology/`, `_graph/`, `_rag/`) | the skills, `knowledge_capture` | a build, or the first capture | the store: Markdown and JSONL, kept in Git |
| `<project>/knowledge-system/.knowledge/knowledge.sqlite` (+ `-wal`, `-shm`) | `index` / `knowledge_index` | each index | disposable search index |
| `<project>/knowledge-system/.knowledge/query-embeddings.sqlite` (+ `-journal`) | `search` / `knowledge_search` | a search that embeds a question | disposable cache of question vectors; cover `query-embeddings.sqlite*` in the vault's gitignore |
| `<project>/knowledge-system/_knowledge/{checks,reports,jobs}/` | the delta hook, `knowledge_capture` | after a `.md` edit in the store, or a capture | `checks/latest.json`, `reports/delta-checks.jsonl`, `jobs/*-queue.jsonl` |
| `knowledge-system/notes/<id>.md`, `_knowledge/catalog.jsonl` row, `mocs/captures.md` | `knowledge_capture` | each capture | the captured note, its catalog row, the list of captures that link to nothing |
| `knowledge-system/_knowledge/config.json` | you | optional | per-store settings: `root`, `notes_dir`, `link`, `graph`, `llm`, `storage`, `ontology` |
| `knowledge-system/_graph/{nodes,edges,rejected-edges,question-reachability}.jsonl` | `knowledge-graph.mjs build` | each LLM graph build | graph, refused edges with reasons, competency-question reachability |
| `knowledge-system/.knowledge/hardware-probe.json`, `.knowledge/graph-previous/` | `knowledge-graph.mjs` | each graph build | the model tier picked and why; the graph the last build replaced |
| `knowledge-system/.knowledge/postgres.json` | you | optional | `workspace_id`, `schema` for `migrate` and `postgres-sync` |

## Core concepts

Nine ideas carry the whole plugin. Each borrows from an established theory and bends it where
measurement said to; [docs/theory.md](docs/theory.md) has the sources and the exact departures.

**1. A vault is finished when it can answer, not when it looks tidy.**
Ontology engineering has long judged a model by *competency questions* — the questions it must be
able to answer (Grüninger & Fox, 1995). Here those questions are a build gate: every question in
`_knowledge/questions.jsonl` must be answered `complete` from cited notes, or the build is not
done. A 583-note vault with perfect links still failed this test, which is why the gate exists.

**2. The unit of knowledge is a claim, not a thing.**
"One note, one idea" (Zettelkasten, evergreen notes) is the starting point. But "A and B differ in
X" belongs to neither A nor B — split by entity, it disappears. So a *relation note* (contrast,
equivalence, sequence) is a first-class note, and it carries evidence for every side.

**3. Search people's words, not just the author's.**
An operator says "결제 승인 화면"; the code says `PaymentService.authorize`. Neither is an alias of
the other, so the catalog keeps them in separate fields — `user_terms`, `source_symbols` — and
search can walk from one layer to the other.

**4. Several rankings, merged by rank, not by score.**
Keyword search (BM25 over SQLite FTS5) finds exact labels; embedding search finds paraphrases.
Their scores are not comparable, so the plugin merges their *orders* with Reciprocal Rank Fusion
(Cormack et al., 2009): each list contributes `1 / (60 + rank)`. Korean needs one more step:
two-syllable nouns such as 재고 are matched as prefixes so particles (재고가, 재고를) do not hide them.

**5. A comparison needs every side in the results.**
Multi-hop QA research (HotpotQA) shows that some questions need facts from several documents at
once. When a contrast note ranks near the top, its declared participants are appended to the end
of the result window — enough to be *retrievable*, never enough to take the best slots. Only
declared membership counts; co-occurrence never does.

**6. Measure retrieval with numbers, against a set you did not tune on.**
`eval` reports MRR and recall@k (the TREC QA metrics) per question. Repairs are made against a
*dev* split and confirmed once on a *holdout* the loop never looked at — reusing a holdout while
tuning quietly turns it into training data (Dwork et al., 2015). A sweep winner has to pass a
paired sign test before it is called `decisive`.

**7. Never copy the exam into the answer key.**
Adding a question's own words to a note guarantees that question retrieves the note and proves
nothing — *leakage* in data-mining terms (Kaufman et al., 2012). Every added term must exist in
the source material: the UI, the code, or the operator's own words.

**8. "Complete" is a checklist, not a feeling.**
Models are over-confident (Guo et al., 2017): answers here declared `complete` 69–80 times out of
94 and were right 22–38 times. So an answer splits the question into parts, names the note it
*opened* for each part, and downgrades to `partial` the moment one part rests on a snippet or a
guess.

**9. Search small, read big — and tell each piece where it came from.**
Finer retrieval units retrieve better (Dense X Retrieval, 2024), but a passage cut out of a note
forgets what it is about: "revenue grew 3%" — whose, when? So chunks are cut on the structure the
source already has (embedding-based "semantic chunking" has not repaid its cost — Qu et al., 2025),
each chunk inherits its parent note's title and lookup vocabulary, and an authored `context`
sentence is prepended before both keyword and embedding indexing (Contextual Retrieval, Anthropic
2024: −49% retrieval failures). Search returns one result per note, and the answer opens the whole
note.

## Which skill do I want?

| I want to… | Skill |
|---|---|
| Build everything end to end from a corpus | `workflow` |
| Turn code/docs into a linked Markdown vault with a lookup catalog | `base-builder` |
| Agree on class names, relation meanings, and controlled vocabulary first | `ontology-builder` |
| Extract entities and relationships into graph-ready JSONL | `graph-builder` |
| See the graph as a clickable offline HTML page | `render-graph-view` |
| Prepare chunks, metadata, and eval queries for a vector store | `rag-corpus-builder` |
| Build or refresh the local SQLite index and score it | `sqlite-index-builder` |
| Ask a question and get a cited, coverage-graded answer | `query` |
| Fix answers that keep missing, with each change measured | `workflow` |

## Skills

### `workflow`

The entry point for a full build or a retrieval repair loop. It builds once, in order: vault
(`base-builder`) → graph (`graph-builder`, which calls on `ontology-builder` first only for
long-lived or cross-domain graphs) → RAG chunks (`rag-corpus-builder`) → index
(`sqlite-index-builder`), skipping a step the request does not need. Then it repairs retrieval in
measured rounds and hands off to `query`. Use it when the request is "knowledge-ify this" rather
than one specific artifact, or when answers keep missing.

```
Build a queryable knowledge system from this repo. The readers are new backend engineers;
optimise for onboarding and impact analysis.
```

Default output layout under `knowledge-system/`:

```text
knowledge-system/
  index.md  vault-plan.md  glossary.md  open-questions.md
  notes/  mocs/
  _knowledge/   catalog.jsonl  questions.jsonl  question-results.jsonl  coverage.md
  _ontology/    ontology.md  ontology.yml  mapping.md
  _graph/       schema.md  nodes.jsonl  edges.jsonl  question-reachability.jsonl
  _rag/         chunks.jsonl  sources.csv  eval-queries.jsonl
```

**Repair loop.** Only `workflow` runs multi-round repair. It needs competency questions in
`_knowledge/questions.jsonl` before it can start. Each round is measure → diagnose → change one
thing → measure against the saved run, and the holdout number is recorded before the first edit.
It stops on a declared condition: two rounds in a row with no dev improvement; every remaining
target is a missing note with no source material; the target recall is met; or the holdout has not
moved while dev keeps rising.

`repair_targets` ranks the unretrieved notes by how many questions they block and classifies each
gap as `missing-note` (an extraction job), `no-lookup-vocabulary` (no aliases, user terms, or
source symbols), or `ranking` (the vocabulary exists but something else outranks it). Two guards
keep the repair from grading itself: `--split dev|holdout` reserves 35% of the questions by default
(`--holdout`; on a small set the realised share drifts by several points) — the bucket is derived
from the question id, so it is stable across runs and cannot drift while vocabulary is being
edited — and `--baseline before.json` compares per question, so a run that lifts three questions
and sinks one reports `verdict: regressed` instead of a higher average. The comparison also counts
how many required notes each question retrieved, so a multi-note question losing one side is a
regression even while it still fails, and a baseline scored at a different `k`, split, or holdout
ratio yields `verdict: incomparable` instead of a verdict; provider, fusion, and reranker
differences are named in `differences`. A corpus or vocabulary edit that causes any regression is
reverted; an engine, provider, or reranker change is judged on net movement and the holdout.
`suggest-aliases` writes candidate aliases from missed non-holdout questions to
`_knowledge/alias-suggestions.jsonl`; nothing is applied automatically, and a person verifies each in
the source (the material in the note's `source_refs`) before adding it to the catalog.
Vocabulary must be grounded in the source material; a term copied out of the question set
guarantees its own retrieval and measures nothing.

### `base-builder`

Builds the linked Markdown vault. Each note is one durable **claim** — a concept, a code module,
a decision, a workflow, or a *relation* between things. The atomic unit is the claim, not the
entity, so "A and B differ in X" is a first-class note with evidence for every side, not
something split across A and B and lost.

```
Turn src/ and docs/ into an Obsidian-style vault. Operators will search by screen name;
engineers by mapper id. Both must land on the same notes.
```

What it produces beyond notes:

- `_knowledge/catalog.jsonl` — one record per note: id, path, title, `aliases`, `user_terms`
  (operator/UI language), `source_symbols` (code/statement/schema identifiers), `entities`.
- `_knowledge/questions.jsonl` — competency questions derived from real lookup jobs, each naming
  the note ids required to answer it.
- `_knowledge/question-results.jsonl` + `coverage.md` — every question graded `complete`,
  `partial`, or `unanswerable`. Any non-complete result leaves the build **incomplete**.

Completion gate:

```bash
node knowledge/scripts/validate-knowledge.mjs --root knowledge-system --require-answerability
```

The validator also reports **citation precision** beside answerability:

```text
Citations: recall 3/3; precision 3/4; off-key 1; full 1/1
```

Answerability alone counts whether required notes were cited, which rises for free whenever a
change makes answers cite more notes. Precision — how much of what an answer cited was evidence
it actually needed — is the other half, so a recall gain bought with noise is visible. Every
result is scored, `partial` ones included, so a failed answer still reports how close it came.
Precision is reported, never gated: off-key citations are usually legitimate supporting context,
and gating them would teach answers to cite less rather than better.

### `ontology-builder`

Defines the classes, relationship types, properties, constraints, and controlled vocabularies
that the vault, graph, and RAG layers share. Use it before `graph-builder` on any
long-lived or cross-domain corpus, so `Service DEPENDS_ON Database` means one thing everywhere.

```
Design an ontology for this WMS codebase before we extract the graph. We need
ownership, dependency, and screen-to-query traceability.
```

### `graph-builder`

Extracts source-grounded nodes and edges. Relationship names are specific and directional
(`CALLS`, `QUERIES`, `SUPERSEDES` — not `RELATED_TO`), every non-obvious edge carries a
`source_ref`, and inferred edges are marked as such. Shared anchors and co-occurrence may
*nominate* a relation but never establish one.

```
Build graph-ready nodes.jsonl and edges.jsonl from the vault. Mark comparison questions
with graph_check and prove each one is reachable within two hops.
```

Relationship-heavy competency questions get a `_graph/question-reachability.jsonl` record: an
unreachable question is a graph defect, ranked with orphans.

**LLM build in Docker (optional).** With any OpenAI-compatible chat endpoint, one command reads
every catalog note, keeps only edges that pass the rules above (evidence found word for word in the
cited note, a specific `UPPER_SNAKE` type, known endpoints, no reversed duplicate unless the ontology
says symmetric), writes refused edges to `_graph/rejected-edges.jsonl` with reasons, computes
reachability, and rebuilds the index. A hardware probe picks the model size: CPU-only under 16 GB is
`small`, 16 GB RAM or 8 GB VRAM `medium`, 16 GB VRAM `large` (`KNOWLEDGE_LLM_TIER` or
`KNOWLEDGE_LLM_MODEL` override it). With no endpoint it changes nothing and exits 2; the skill path
above is unchanged.

```bash
# bundled ollama, pulls the model the probe picked
KNOWLEDGE_ROOT=$PWD KNOWLEDGE_LLM_URL=http://ollama:11434 KNOWLEDGE_LLM_PULL=1 \
  docker compose -f "${CLAUDE_PLUGIN_ROOT}/compose.yaml" --profile llm up -d --wait ollama
KNOWLEDGE_ROOT=$PWD KNOWLEDGE_LLM_URL=http://ollama:11434 KNOWLEDGE_LLM_PULL=1 \
  docker compose -f "${CLAUDE_PLUGIN_ROOT}/compose.yaml" --profile graph --profile llm run --rm knowledge-graph
# or without Docker, against any endpoint
KNOWLEDGE_LLM_URL=http://127.0.0.1:11434 node "${CLAUDE_PLUGIN_ROOT}/scripts/knowledge-graph.mjs" build --root .
```

A rerun is incremental once `_graph/` exists: it reads `_knowledge/jobs/graph-update-queue.jsonl`
(the hook and `knowledge_capture` append to it) and sends only the queued notes to the model. Their
old edges and entity claims are replaced, a queued note that no longer exists loses its nodes and
edges with no model call, and everything else stays byte for byte. Queue entries leave only after
`_graph/` is written; a note whose extraction failed stays queued. An empty queue changes nothing
(`status: up-to-date`). `--full` re-extracts every note.

Node types, allowed relation types and symmetric types come from `graph` in
`_knowledge/config.json` (`relation_types`, `symmetric`, `weak_types`, `max_hops`, `max_name_chars`),
so one engine serves stores with different ontologies.

With no `graph.relation_types` (or an empty list) a default list of active-voice types applies:
`DEPENDS_ON`, `CALLS`, `READS`, `WRITES`, `STORES`, `RETURNS`, `PRODUCES`, `CONSUMES`, `IMPLEMENTS`,
`EXTENDS`, `CONFIGURES`, `CONTAINS`, `PART_OF`, `INSTANCE_OF`, `ALIAS_OF`, `OWNS`, `MEMBER_OF`,
`WORKS_ON`, `SUPERSEDES`, `REPLACES`, `CAUSES`, `PREFERS`. An edge whose type is outside the default
list is refused `unknown-type`; outside a list you configured, `not-in-ontology`.

Entity names are checked too (`graph.max_name_chars`, default 40). A name longer than that is
refused `name-too-long`; a clause is refused `name-is-sentence`: it ends in `!`, `?` or `。`, ends in `.` with more than three words (`Acme Inc.` passes), holds
`, ` or `; ` (so `Smith, John` counts as a sentence), runs past six words, or reads as a verb phrase.
A refused name makes no node, and an edge that uses it lands in `rejected-edges.jsonl` with the name
reason. A refused name no edge touches appears only as a count in `rejected_nodes_by_reason` of the
command output.

### `render-graph-view`

Renders `_graph/nodes.jsonl` + `edges.jsonl` into a single self-contained HTML file — canvas,
search, type filters, detail panel — that works offline with no CDN or server.

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/render-graph-view/scripts/render-graph-view.mjs" \
  --root knowledge-system --title "WMS knowledge graph"
```

Zooming out spreads nodes apart instead of collapsing them into a blob (semantic zoom): node
positions shrink more slowly than node dots, edges fade, and labels thin out to hubs only.

Edges whose endpoints do not exist are omitted **and reported**, never hidden.

### `rag-corpus-builder`

Turns the vault into retrieval-ready chunks with propagated metadata and citations, plus an
`eval-queries.jsonl` set. Semantic headings are the preferred chunk boundaries; `chunks.jsonl`
and `sources.csv` are the canonical corpus and any vector database is a downstream index.

```
Prepare _rag/ from the vault for pgvector. Keep note ids stable so citations survive re-indexing.
```

### `sqlite-index-builder`

Builds `<store>/.knowledge/knowledge.sqlite` (by default `<project>/knowledge-system/.knowledge/knowledge.sqlite`)
from the catalog-backed Markdown, RAG chunks, and graph JSONL. The database is disposable local
state — Markdown and JSONL stay in Git.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/sqlite-knowledge.mjs" index --root knowledge-system
node "${CLAUDE_PLUGIN_ROOT}/scripts/sqlite-knowledge.mjs" status --root knowledge-system
node "${CLAUDE_PLUGIN_ROOT}/scripts/sqlite-knowledge.mjs" eval --root knowledge-system --k 10
```

`eval` scores retrieval against the vault's own `_knowledge/questions.jsonl` and reports `mrr`
and `recall_at_k` per question. Run it after every index rebuild; a required note missing from
the top *k* is a retrieval defect, not a clean build.

This skill runs that one eval, names each missed question, and hands repair to `workflow`.

```json
{ "total": 5, "hits": 5, "recall_at_k": 1, "mrr": 1,
  "questions": [{ "question_id": "stock-table-differences", "first_rank": 1, "hit": true }] }
```

### `query`

Answers questions over any of the above — SQLite index, catalog, vault, graph, RAG — and always
begins with a coverage grade:

```markdown
Coverage: partial
Parts:
- ledger bucket axis -> notes/stock/stock-ledger.md
- change-report bucket axis -> notes/stock/stock-change.md
- outbound denominator contrast -> none

The ledger and change reports both decompose stock by bucket, but on different axes …

Evidence:
- notes/stock/stock-ledger.md -> src/mapper.xml#getStockGoodsListVer2
- notes/stock/stock-change.md -> src/mapper.xml#getStockChangeGridVer2

Missing knowledge:
- A relation note contrasting the two outbound denominators (rel_stats='CN' vs none).
```

`complete` means every material part is backed by direct evidence. `partial` and `unanswerable`
name exactly what is missing so the gap becomes the next extraction task instead of a silent,
plausible-sounding wrong answer.

Three rules decide whether that grade means anything. They come from a head-to-head run of 94
competency questions on one real vault, same index for both, only the answering model different:

- **Cite only what you opened.** A search snippet says a note matched, not what it claims.
  Answers that opened no note cited the required note 14% of the time; answers that opened four
  or more, 93%. A local model answered 29 of 94 questions without opening a single note.
- **One hop before answering a question with sides.** `knowledge_neighbors` was called 4 times
  in 188 answer runs. The notes both models missed most are exactly the ones a hop reaches — a
  shared status-flow note missed on 5 of the 6 questions requiring it, a contrast note missed on
  all 3. Single-note questions scored 0.94 for both models; multi-source questions, 0.28 and
  0.69. A question naming N things to compare, bridge, or order is answered from at least N
  notes, or it is `partial` and says which side is missing.
- **`complete` is a claim about parts, not confidence.** It was declared on 69 and 80 of 94
  answers and was actually complete on 22 and 38. Split the question into parts, name the opened
  note covering each on its own `Parts` line, and downgrade the moment one maps to nothing, a
  snippet, or inference.

## Local SQLite + MCP

The `knowledge-local` MCP server exposes:

| Tool | Purpose |
|---|---|
| `knowledge_status` | Index presence, freshness, counts, embedding config |
| `knowledge_index` | Rebuild the index from Markdown and JSONL |
| `knowledge_calibrate` | Pick search settings for an embedding model from the store's own notes and save them ([below](#calibrate-search-per-embedding-model)) |
| `knowledge_search` | Hybrid retrieval with source references and diagnostics |
| `knowledge_get` | Full record by stable id (`id`), or the store's index or rules file (`file`: `index` or `rules`); `offset` and `max_chars` page long text |
| `knowledge_neighbors` | Direct graph relationships of a node; with `question`, also up to two linked notes judged against it ([graph expansion](#graph-expansion)) |
| `knowledge_source_list` | List files under the store's `sources/` (`prefix`, `limit`), read-only |
| `knowledge_source` | Read one file under `sources/` by path, paged with `offset` and `max_chars`, read-only |
| `knowledge_capture` | Save content as a linked Markdown note in the store |
| `knowledge_note_replace` | Replace the whole Markdown of an existing note, by catalog `id` or store-relative `path` |

### Reading files

`knowledge_get` takes exactly one of `id` or `file`. With `file: "index"` or `"rules"` it returns the
store's index or rules file; the names come from `files.index` (default `index.md`) and `files.rules`
(default `vault-plan.md`) in `_knowledge/config.json`. A missing file is an error that names the
path and the key. `offset` and `max_chars` page the text; the reply carries `offset`,
`returned_chars`, `total_chars` and `next_offset`, so a long note is read in pieces. Without them an
`id` lookup answers as before.

`knowledge_source_list` and `knowledge_source` read the raw files beside the vault under
`sources/`. A path that leaves `sources/` (`..`, an absolute path, a symlink out) is refused, and so
is anything outside it such as `_knowledge/`. A binary file returns its size and no text; a
directory is an error.

### Replace a note

`knowledge_note_replace` overwrites the full file of a note that exists; it never creates one (use
`knowledge_capture`). Give exactly one of `id` or `path`, and `content`, the whole new file with its
frontmatter. It writes only a `.md` file that is in the catalog, or inside `notes_dir`; every path is
resolved to its real location, so a symlink or hard link out, `sources/`, `_knowledge/`, `_rag/`,
`_graph/`, the index and rules files are refused. A catalogued note keeps its frontmatter `id`.
The catalog row's title and summary are updated, delta jobs are queued, and the index is rebuilt
incrementally with the settings the existing index was built with (provider, model, dimensions,
embedding window), so the note is searchable at once. The catalog's other rows are left as they were.
Like capture it writes, so Codex asks before it runs (below).

### Capture

`knowledge_capture` turns what arrives over MCP into a note the vault can answer from. The engine
links, not the caller: a note is linked only when its title or an alias appears in the text (a
Korean term through a listed particle, `결제 승인을`, but not `결제 승인서`; never inside code or an
existing link; the same particle list strips query words in the index), and the
linked note gets a backlink in its `## Related`. Index hits the text does not name come back in
`skipped_candidates` with the reason, never as links. A title or alias the catalog already has
creates nothing and returns `merged_into`. A capture that names no note is listed in
`mocs/captures.md`, so no capture is an orphan. The reply names `linked_to`, `backlinked_from`,
`merged_into` and `skipped_candidates`; catalog, graph and embed jobs are queued, and the next
`knowledge_index` makes it searchable. `link` in `_knowledge/config.json` sets `min_term_length`,
`max_links`, `moc` and `fallback_moc`. `files` in the same file names two store files for
`knowledge_get`: `files.index` and `files.rules`.

**Codex.** `knowledge_capture` and `knowledge_note_replace` write, so Codex asks before they run. A non-interactive
`codex exec` (approval policy `never`) refuses it with `MCP tool call requires approval, but
approval policy is never`. Approve that one tool instead of bypassing approvals:

```toml
# ~/.codex/config.toml — the server name as Codex lists it
[mcp_servers.knowledge-local.tools.knowledge_capture]
approval_mode = "approve"
```

or per run: `codex exec -c 'mcp_servers.knowledge-local.tools.knowledge_capture.approval_mode="approve"' …`.
Checked on codex-cli 0.170.0 with the server registered by hand (`-c mcp_servers.<name>.…`): refused
without the setting, the note written with it. The read tools need no approval.

### Embeddings from an OpenAI-compatible endpoint

`--provider openai` (or `KNOWLEDGE_EMBED_PROVIDER=openai`, or `embed.provider` in
`_knowledge/config.json`) embeds through `POST <url>/v1/embeddings` — OpenAI, text-embeddings-inference,
vLLM. `KNOWLEDGE_EMBED_URL` / `embed.url`, `KNOWLEDGE_EMBED_MODEL` / `embed.model` and
`KNOWLEDGE_EMBED_API_KEY` / `embed.api_key` set it; env outranks the file, and neither the url nor the
key is written to the index. An E5 model (`intfloat/multilingual-e5-base`) gets its `query: ` /
`passage: ` prompts and 460-character windows, since its 512 tokens are a hard limit on such servers.
Queries are embedded through the same endpoint; when it is down, search answers lexical-only and says
so in `query_embedding: {applied: false, error}` with `fusion_weights` `0 / 1`.

### How ranking works

Retrieval is **rank-fused, lexical-first**:

1. Each FTS5 table is queried per column — `title`, `terms` (curated aliases, user terms,
   source symbols), `body` — and the three rank lists are fused, so a title or alias match beats a
   passing body mention regardless of note length.
2. An exact-token index (`unicode61`) and a trigram index handle Korean inflection
   ("재시도" finds "재시도한"). Two-syllable nouns — 재고, 출고, 결제 — are too short for trigrams,
   so Hangul query words match as prefixes ("재고" finds "재고가") and a trailing particle is
   stripped into a second prefix beside the word ("재고를" finds "재고").
3. Relation notes are promoted when the query matches two or more of their declared
   `participants` — declared participants only, never co-occurrence. The promotion bonus scales
   with the lexical weight, so under a semantic-heavy split it still cannot put a relation note
   that matched none of the query's words above notes that did. The reverse also holds:
   when a relation note ranks near the top and its declared participants would not be returned,
   those participants are added to the **end** of the result window. A comparison question is
   usually phrased in the language of the contrast, so without this the contrast note is the
   only thing retrieved and the per-side evidence the answer needs is missing. Three things make
   this hold up instead of trading one kind of question for another:
   - The nomination is read off the **fused** order. A contrast note often arrives at the top
     through its own participants rather than its keywords, so reading its lexical rank would
     disqualify exactly the notes that earned their place.
   - Promotion buys **retrievability, not rank**. The sides take the last slots, never the best
     ones, so the first correct answer to every other query keeps its position. Scoring them
     near the top was measured on a real vault: comparison answers rose, MRR fell, and five
     previously-answered questions broke.
   - The window boundary is **solved, not read once**. Appended sides move the cutoff, so a
     sibling at rank 9 of 10 stops being retrievable the moment two of its siblings are
     appended; it joins them rather than being evicted by them. Promotion is capped at half the
     window.

   A side that would have been returned on its own evidence is left where it is.
   `relation_promotion` names the direction on each result, and
   `relation_participant_promotions` counts the sides that could not come back on their own, and
   `relation_participant_evicted_ids` names the notes that left the window to make room — so
   "a sibling note dropped out" is a measurement rather than a guess.
4. Results are grouped one-per-note by default (`group: none` to see every chunk), so a heavily
   chunked note cannot crowd sibling notes out of the top *k*. `domain`, `docType`, `section`, and
   `pathPrefix` filters — and a query-less `list` command — cover scoped lookups without SQL.
   `tags` (all must match), `type` (`source`, `note`, `decision`, `runbook`), `date_from` /
   `date_to` and `source_kind` (`url`, `mcp`, `file` or an explicit value) scope them further
   (CLI: `--tags a,b --type --date-from --date-to --source-kind`). Every filter is applied before
   ranking cuts, so matches outside the scope never crowd it. A date filter drops undated
   documents, and search results count them in `filter.undated`. An index built before these filters needs one
   `knowledge_index` run (embeddings are reused).
5. The default `hash` embedding is a dependency-free lexical feature hash, **not** a semantic
   model. It carries no ranking weight when any lexical match exists and only orders the fallback
   when nothing matches. Results report `embedding_quality: lexical-baseline` so this is never
   mistaken for semantic search.
6. With a real embedding provider the fusion split is `semantic 0.7 / lexical 0.3`, and that
   split is a **starting point, not a measured constant**. Semantic weight wins the paraphrased
   and operator-phrased questions lexical search cannot reach; it loses the ones that quote an
   exact screen label back at the index, where meaning similarity dilutes an exact term match.
   `--lexical-weight` overrides it on `search` and `eval`, and `eval` records the split it ran
   under in `fusion_weights`, so a sweep can be read back afterwards against a saved baseline.
   `eval --sweep 0.3,0.4,0.5` scores every weight in one pass — the query vectors do not depend
   on the weights, so the extra points cost SQL, not embeddings — and reports each weight's
   per-question improvements and regressions against the first one, plus a `decisive` flag that
   is true only when the winner's per-question moves pass a paired sign test (`p_value` < 0.05).
   The winner is still chosen on the questions it is tested on, so confirm it on the holdout.

   MMR diversification of near-duplicate results is opt-in and **off by default**: `--mmr <0..1|off>`
   on `search`, the MCP `mmr` argument (`off`, or a number or numeric string in 0..1), or
   `KNOWLEDGE_MMR` (`off` or 0..1); the option beats the env var, which beats the default. Lower
   values diversify more. It stays off because, at 0.9 on the 192-question eval vault, MRR@8 fell
   on all three arms (hash 0.272 to 0.269, embeddinggemma 0.646 to 0.644, qwen3 0.503 to 0.502) and
   found@8 fell on hash (0.405 to 0.397): the questions need several near-identical notes. Group
   `note` (the default) already folds windows of the same note, so MMR mainly matters for
   near-duplicate vectors across different notes, or with group `none`. It reorders a pool of
   `min(results, 2 x limit, 50)`; on the reranked path the pool is also capped at the rerank
   shortlist depth, so it cannot pull a result from below that window.
7. Embedding models trained for asymmetric retrieval encode a question and a stored passage
   differently, and Ollama's `/api/embed` does not add the instruction for you. `embeddinggemma`
   documents are embedded as `title: … | text: …` and queries as
   `task: search result | query: …`. The prompt id is recorded in the index metadata and
   reported as `embedding_prompt`, so a query is only prefixed the way its documents were —
   an index built before this stays unprefixed until it is rebuilt. An unknown model gets no
   prompt rather than a guessed one.
8. A document longer than the model's context window would be indexed by its opening alone,
   with the rest invisible to semantic search while full-text still matches it. Documents past
   the budget are embedded in **overlapping windows**, each wrapped in the document prompt, and
   mean-pooled into one vector, so a long
   note stays one result and nothing downstream changes. The budget is measured in characters
   (`embeddinggemma`: 1800) because the tokenizer is not available locally; `--embed-chars`
   overrides it and the build reports `embedding_context_chars` and `documents_windowed`. A model
   with no known window is left unbounded.
9. An optional cross-encoder **reranker** reorders a shortlist before the result window is
   built, so relation promotion still decides retrievability on the order a reader sees. It is
   attached the way Ollama is — `--reranker-url` / `--reranker-model`, nothing installed, nothing
   required — speaks the Cohere/Jina `/v1/rerank` shape that llama.cpp and text-embeddings-
   inference both serve, and falls back to fused order with `rerank_error` set when the endpoint
   fails. Its ceiling is measurable in advance: reordering alone cannot beat
   `recall@50 − recall@10`. The one exception is relation promotion — a reranker that lifts a
   relation note into the top eight also appends its sides from any depth — so treat the number
   as the ceiling for the notes that are not participants of a relation.

**Recency (optional, off by default).** With it on, the newest note of a topic comes first and a
superseded note goes below its replacement. It reads two things from `_knowledge/catalog.jsonl`: the
date (`updated`, else `date`; never the file mtime) and `supersedes` (one note id or a list), which
wins over dates. Two notes are one topic when they directly share a title or alias after
normalization and their `domain` values do not differ, so a generic shared alias, or names that
differ only in punctuation, count as one topic. Undated notes are not moved by date. It reorders the
first 50 candidates before relation promotion and the window cut: a newer note just outside the
limit can come in, one beyond those 50 cannot. Switch, first one set wins: CLI `--recency on|off` or
MCP `recency: true|false`, env `KNOWLEDGE_RECENCY=on|off`, `_knowledge/config.json`
`search.recency`, then off. A result with it on reports `recency: {applied, moved_ids}`. You or your
vault builder must fill these fields: `knowledge_capture` notes lack them (and capture refuses a
second note with the same title or alias), so it does nothing for them. Measured on hash,
embeddinggemma and qwen3-embedding:0.6b: the repo's eval vault has no dated notes, so found@5,
found@8 and MRR@8 with it on equal the saved baselines, which shows no harm to undated vaults and no
benefit; on copies with false shared names and random dates all three dropped, so it stays off.

Every search result carries diagnostics — `lexical_candidates`, `lexical_word_matches`,
`lexical_trigram_matches`, `lexical_matches_returned`, `relation_promotions`, `relation_participant_promotions`, `distinct_notes` — so a ranking miss
is visible instead of looking like an empty vault.

#### Graph expansion

Optional, off until set or calibrated. A search can add up to two notes linked over
`_graph/edges.jsonl` to its best results, at the end of the window; results 1-5 never move, so a limit
of 5 or less adds nothing.

- **Setting**, first one set wins: CLI `--graph-expand` / MCP `graph_expand`, env
  `KNOWLEDGE_GRAPH_EXPAND`, `_knowledge/config.json` `search.graph_expand`, the model's calibration
  entry, then off. Forms: `off`, `auto` (only when the two best notes are close by cosine), `on`
  (always; for a decomposed sub-query), or `{mode, gap, min_cos, merge, hops}`. The earlier
  weight/hops/pagerank form is now an error.
- **What it does:** a Personalized PageRank walk (1 or 2 hops) from the top 5 notes and graph concepts
  named in the query, never over `parent`, `child`, `moc`, `index` or `tag` edges, with hubs weakened.
  A reached note is kept only if its stored vector passes `min_cos` against the query. The reply's
  `graph_expand` says whether the gate opened and what was kept, dropped and replaced.
- **Explicit request:** `knowledge_neighbors` (CLI `neighbors <node> --question`) with `question` runs
  the walk and `min_cos` cut from one node and returns `notes`, ordered by cosine, without a reranker.
- **Calibration:** `calibrate` saves a setting for a model only when two-answer queries gain and no
  single-answer query loses; `--stages graph_expand` runs that stage alone. On the repo's synthetic
  associative fixture it saves nothing for `hash`. The gated step is not measured on a real vault.
- **Older indexes:** run `knowledge_index` once to store the graph columns (embeddings are reused).
- **Optional extras:** the walk runs in JavaScript; a GraphQLite library named by
  `KNOWLEDGE_GRAPHQLITE` can read the neighbours from the same edges (`index` does not download it).
  `KNOWLEDGE_CACHE=redka` (binary `KNOWLEDGE_REDKA`) keeps the query-embedding and search-result cache
  in a Redka server; ranks were identical with the cache off, sqlite and redka.

History, the replaced path that added neighbours to every query: on a 212-question copy of a
hub-heavy real vault (embeddinggemma, baseline found@5 .953, MRR@8 .815) every arm lost or tied: `0.1:1` MRR -.019,
`0.2:1` found@5 -.033 and MRR -.224, `0.35:1` found@5 -.292, `0.2:2` found@5 -.033; the `query-eval`
`neighbors` arm (`--neighbors-gate always|sides`) found@5 -.033 / -.005. Only multi-note questions
gained a little (`0.1:1` recall@8 .712 → .735). `pagerank` rebuilds the graph on every search: the
212-question run was stopped after 62 minutes and a 5-question probe after 15 minutes, unfinished. The
Redka run on the real vault used `--limit 50`. `calibrate` chose off everywhere.

### Ontology synonyms (off by default)

Search can use the synonyms in `_ontology/ontology.yml`, so a question that says a synonym or alias
also finds the notes that only use the label. The file's shape is in the `ontology-builder` skill.

**Turn it on** with one of these, then run `index`:

- `"ontology": true` in `_knowledge/config.json` reads `_ontology/ontology.yml`; a string reads that
  file instead (relative to the store, and inside it). `false` or unset is off.
- `KNOWLEDGE_ONTOLOGY=<path>` or `KNOWLEDGE_ONTOLOGY=off` overrides the file. It must be the same for
  the process that indexes and the process that serves (the MCP server, for example), otherwise
  `status` reports the index as stale. The `config.json` key avoids this.

**What a match does.** The label is added to the keyword query, and a note keeps the better of its
keyword ranks with and without it. Notes whose title or terms name the concept also get one more
rank-fusion term, `lexical weight × 0.35 × 1/(60 + rank)`. A note that lists the question's word in
its `aliases` or `user_terms` is not overtaken by a note that ranked below it without the expansion.
Results report the match in `concept_matches`. With the feature off, or with an index built without
the file, no expansion happens. The synonyms are read at index time: with the feature on, after you
add, edit or delete the file, `status` reports `stale: true`, and search keeps the old synonyms until
you run `index`, which reuses the stored embeddings. With the feature off, a change to the file does
not show in `stale`.

**Limits.**

- Whole words only; a Korean particle may follow the last word. `결제승인` does not match `결제 승인`.
  A one-character term is ignored, and so is a synonym that is another concept's label.
- Only `label`, `synonyms` and `aliases` on items under `classes`, `relations` or `relationships` are
  read. Synonyms under `controlled_vocabulary`, or any other key, are ignored without a warning.
- The file is a YAML subset: block maps and lists, plain and quoted strings, flow collections, `|` and
  `>` blocks, comments, one document. Anchors, aliases, tags, merge keys, tab indentation and multiple
  documents are errors.
- A malformed or unreadable file, a directory, a path outside the store, or a configured path that
  does not exist does not stop `index`: it writes one stderr line, returns `ontology.error` and builds
  without synonyms. With `true` and no file at the default location, nothing is reported.
- `evidence` is still judged on the words of the question, so a synonym question can find the right
  note and still report `evidence.weak: true`.

**Why it is off.** It was measured on 192 questions against an English, synthetic vault, with two
ontologies and four provider settings (`hash` at lexical weight 1 and 0.3, `embeddinggemma`,
`qwen3-embedding:0.6b`): 8 off/on pairs. The default would have been on only if four conditions held;
two failed.

- One pair lost: with the ontology written by `ontology-builder` and `embeddinggemma`, required notes
  found in the top 8 went from 225 to 224 (of 237). The other found@5, found@8 and MRR@8 totals were
  equal or higher.
- Coverage: that ontology matched a concept in 26 of the 182 questions outside the invented-synonym
  group, below the required 30.

Some single questions got worse even where totals rose. The other ontology, derived from the graph,
cannot show harm to ordinary questions, because its aliases occur only in the invented-synonym ones
(one of those, `syn-01`, still dropped). The skill-written ontology comes from a single run. Measure
your own store with `eval`, off and on, before relying on it.

### Calibrate search per embedding model

`index` (and `knowledge_index`) runs it first when `_knowledge/config.json` has no calibration entry for
the current provider and model; `KNOWLEDGE_CALIBRATE=off` skips that. The output then carries
`auto_calibration`, and a failure is reported there without stopping the index. A store too small to
calibrate gets no entry, so each `index` checks again. To run it yourself, reindex if it says
`reindex_needed`, then run `eval`.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/sqlite-knowledge.mjs" calibrate --root knowledge-system \
  --provider ollama --model embeddinggemma        # table; --json for the same rows as JSON
```

The MCP tool is `knowledge_calibrate {provider?, model?}`. It can take minutes and blocks other calls
on that server; in Codex raise the server's `tool_timeout_sec` or use the CLI. It works on a temporary
copy of the store and writes only `_knowledge/config.json`.

In stages it tries the embedding window, the lexical weight, the trigram share of the lexical ranking,
a span boost (chunk size × neighbors × weight: passages cut at query time raise the document that
holds the best one), and [graph expansion](#graph-expansion), which has its own two-answer queries and
saves `graph_expand: {mode, gap, min_cos, merge, hops}` only on a win. The default is a candidate in every stage and stays unless another gains on it:
a cross-fitted t of at least 1.645 over the query notes (a note's queries are averaged first), no loss of mean reciprocal rank on either half of
them (one half may tie), and no loss of found@5, found@8 or title found@8. The trigram size itself
is fixed: SQLite's FTS5 `trigram` tokenizer accepts no size, so n = 3 and only its share is tuned.

Winners are saved per model; values equal to the default are left out. The shape, with placeholders
rather than measured values (calibrate also records `measured`, its own scores):

```text
"calibration": { "<provider>/<model>": {
  "embed_chars": <characters>, "lexical_weight": <0..1>, "trigram_share": <0..1>,
  "span": { "chars": <characters>, "neighbors": <count>, "weight": <number> } } }
```

`index` and `search` use the entry for their model (`:latest` ignored). Precedence is option > env >
calibration entry > default:

| Option | Env |
|---|---|
| `--embed-chars` | `KNOWLEDGE_EMBED_CHARS` |
| `--lexical-weight` | `KNOWLEDGE_LEXICAL_WEIGHT` |
| `--trigram-share` | `KNOWLEDGE_TRIGRAM_SHARE` |
| `--span-chars` (0: off) | `KNOWLEDGE_SPAN_CHARS` |
| `--span-neighbors` | `KNOWLEDGE_SPAN_NEIGHBORS` |
| `--span-weight` | `KNOWLEDGE_SPAN_WEIGHT` |
| `--span-candidates` | `KNOWLEDGE_SPAN_CANDIDATES` |

An entry was measured under one embedding window, so until the index is rebuilt with that window
`search` keeps the defaults. `eval-run.mjs` ignores the entry: what you leave unset there is the engine
default, although the `KNOWLEDGE_*` variables above still apply to it.

**Limits.** The queries are made from your notes: up to three sentences of a note (at most 200 notes)
are held out of the copy, and each is searched for, in full and with every second word that the rest of
the note still holds dropped.

- Power is low. The test counts notes, not sentences, so a vault of a hundred or so notes often keeps
  every default even where a small real gain exists. Kept defaults do not show that none is better.
- The queries may not predict real questions: a value they prefer can do worse on questions, and one
  they refuse can do better.
- That drop rate is arbitrary, and it directly moves the best lexical weight.
- Each query has one answer, so relation and multi-note questions are not measured.
- The sentence shares its author's words, unlike a user's question, so lexical and span gains may be
  overstated.
- Where a chunk boundary falls inside a held-out sentence, its fragments stay in the chunks.
- It needs 40 notes that each have 4 sentences of 8-40 words found in no other note; with fewer, nothing
  is written.

The numbers below are from the test fixture vault (189 documents, 125 query notes, 192 questions)
and are **not an independent confirmation**. A first evaluation there chose nothing for any model;
the query sampling and the t-test unit were changed after it. By the leakage rule above (reusing a
holdout while tuning) that is leakage, so the `embeddinggemma` gain does not show that calibrate
will help elsewhere. Default → calibrated:

| Model | Chosen | found@5 | found@8 | MRR@8 |
|---|---|---|---|---|
| `hash` | nothing | 66 → 66 | 93 → 93 | .188 → .188 |
| `embeddinggemma` | lexical weight 0.1 | 199 → 221 | 225 → 228 | .646 → .827 |
| `qwen3-embedding:0.6b` | nothing | 157 → 157 | 195 → 195 | .503 → .503 |

The `embeddinggemma` totals hide losses: two questions lost a required note (one at k=5, another at
k=8). For `hash` (lexical weight 0.3 with window 1800) and `qwen3` (window 1800), hand-set values
scored higher on the questions than the defaults calibrate kept. One vault says nothing about another.

A setting that wins on these queries can still lose on real questions, so run `eval` after it. To undo,
delete the model's entry and reindex with `KNOWLEDGE_CALIBRATE=off`.

### Duplicate bodies

Search can give notes with the same body one result slot between them. Turn it on with
`"dedup": true` in `_knowledge/config.json`, or `KNOWLEDGE_DEDUP=on` (`on` or `off`; the variable
outranks the file), then run `index` again. The same applies after any change to the switch or to
`dedup_cos`; until then `status` reports the index as stale.

**It is off by default.** With it on, the note you are looking for by id can sit behind its copy. We
measured synthetic copies of eval-vault notes with three models (`hash`, `embeddinggemma`,
`qwen3-embedding:0.6b`). Where a copy tied with the original and ranked first, scoring by note id
found fewer expected notes in the top 8: 88 → 47, 216 → 113 and 184 → 96. Counting a copy as the
same answer, found@5, found@8 and MRR@8 did not drop. No real vault with duplicates was measured,
and neither were near duplicates.

**What counts as a duplicate.** Two notes, or two chunks, with the same body after NFC
normalization, with runs of whitespace collapsed and leading YAML frontmatter ignored. Case
differences do count as differences. Relation notes, graph nodes and empty bodies are never grouped.

- Notes that share only a stub or template body are grouped even when their titles or frontmatter
  differ.
- Frontmatter is recognized by the shape of its lines, not parsed. A leading `---` block that is
  empty, or starts with a `key:` line and holds only keys, list items, comments, blank or indented
  lines and closing brackets, is ignored, so documents that differ only there count as exact
  duplicates.

**What search returns.** One member of each group, with the others in `aliases_of`: `id`,
`note_id`, `title`, `path` and `match` (`exact` or `near`). The index stores only who belongs
together. The shown member is the best-ranked one for the query, not a fixed representative, and the
other paths are looked up at search time. Chunks are grouped too, so an alias can stand for one
repeated section and not the whole note. Filters apply first: `aliases_of` lists only members inside
`pathPrefix`, `domain` and the other filters, and a filter that covers only a hidden member returns
it. `aliases_of` is not a list of everything that left the window: when relation promotion needs
more slots than its cap, a note can still drop out unnamed, with dedup on or off.

**Near duplicates** are grouped only when the config holds a threshold for the active model. Nothing
generates `dedup_cos` yet; you write it by hand:

```json
{ "dedup": true, "calibration": { "ollama/embeddinggemma": { "dedup_cos": 0.98 } } }
```

The key is `<provider>/<model>` with `:latest` dropped from the model name, and `0.98` is an example,
not a measured value. Only documents of the same kind are compared. `near` means the cosine to the group's representative in the index (its
earliest document) reaches the threshold, so two near members may be less alike than the threshold.
An entry that holds only `dedup_cos` does not count as calibrated, so `index` still calibrates that
model first, and `calibrate` keeps the value when it saves.

**In `eval`,** an expected note that only appears in `aliases_of` gets `alias_rank`, the position of
the result naming it. Recall and MRR still count it as a miss. When every miss of a note is of this
kind, `repair_targets` reports its gap as `folded-duplicate`: there is nothing to fix in the note.

No note file is touched and no index row is removed, so the index does not shrink, and `get` still
reads a hidden document by id.
### Rebuilds

`index` always rebuilds the whole index, and reuses the embedding of any document whose embedded
text — prompt prefix included — is byte-identical to the one already stored. The expensive half is
therefore incremental while the correctness half is not: editing three notes embeds three
documents, and a deleted or renamed note still cannot leave a stale row behind. The build reports
`embeddings_reused` and `embeddings_computed`; the cache is rejected whenever the provider, model,
prompt template, or schema version differs, and `--no-reuse-embeddings` forces a cold rebuild.

### Runtime

Node 24+ (unflagged `node:sqlite` with FTS5). Node 22.5–23 needs `--experimental-sqlite`, and
some 22.x builds lack FTS5. The bundled Docker image is a known-good path:

```bash
KNOWLEDGE_ROOT=$PWD docker compose -f "${CLAUDE_PLUGIN_ROOT}/compose.yaml" run --rm knowledge-index
```

`KNOWLEDGE_ROOT` is required: compose refuses to start without it, because a relative default
would resolve against the compose file and mount the plugin cache instead of your project.

The image runs as `node` (uid 1000) and writes `.knowledge/` and `_graph/` into the mounted project,
so on Linux the project must be writable by uid 1000. Owned by another uid, the write fails
(`EACCES … mkdir '/workspace/.knowledge'`, or `attempt to write a readonly database`); run as the
owner instead:

```bash
KNOWLEDGE_ROOT=$PWD docker compose -f "${CLAUDE_PLUGIN_ROOT}/compose.yaml" run --rm --user "$(id -u):$(id -g)" knowledge-index
```

Checked with a project owned by uid 1001: refused as `node`, indexed with `--user 1001:1001`.

Vector search can use [sqlite-vector](https://github.com/sqliteai/sqlite-vector), an optional
extension pinned at 1.2.0 (Apache-2.0; older releases carry a different licence). When the library
is missing, `index` installs it into `~/.cache/knowledge/sqlite-vector/1.2.0/`, or into the folder
of the file `KNOWLEDGE_SQLITE_VECTOR` names. That file must be named `vector.dylib` (macOS),
`vector.so` (Linux) or `vector.dll` (Windows); under any other name nothing is installed. The
download waits at most 30 s. If it fails, `index` prints one warning line and completes on the
JavaScript path, and every later `index` tries again until the install succeeds. A platform with no
pinned build (builds exist for macOS and Linux on arm64 and x86_64, and Windows on x86_64) warns on
every `index` until you set `KNOWLEDGE_SQLITE_VECTOR=off`. The manual command remains:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/knowledge-vector.mjs" install   # into ~/.cache/knowledge/sqlite-vector/1.2.0/
```

`search` never installs anything, and neither does `status`. Replacing a note with
`knowledge_note_replace` reindexes the store, so it can install; `knowledge_capture` only saves the
note and does not index. With `KNOWLEDGE_SQLITE_VECTOR=off` the library is neither downloaded nor
loaded. `index` and `status` report `vector.state` and, while the library is absent, the exact
install command. The index file grows by the extension's int8 table. Without the library search uses
the JavaScript path with the same results. The best 400 candidates are rescored with the float
vectors, so on larger vaults the order below them is approximate. The Docker image sets
`KNOWLEDGE_SQLITE_VECTOR=off` and stays on the JavaScript path.

Search keeps each question's embedding in `query-embeddings.sqlite`, in the same folder as the index
file, and reuses it when exactly the same text is asked again under the same provider, model, prompt
and dimensions. The question text itself is not stored; the file holds at most 10000 vectors and drops
the oldest first. `KNOWLEDGE_CACHE=off` computes every time and neither reads nor writes the file. It
is safe to delete, and should be deleted after you re-pull a model under the same tag, because neither
the model revision nor the embedding server's URL is part of the key. While the embedding server is
down, a question asked before is still searched by meaning; a new one falls back to keyword search.

### Backends and pgvector

`index`, `search`, `get`, `neighbors` and `status` go through the backend a store names
(`storage.backend` in `_knowledge/config.json`, or `KNOWLEDGE_BACKEND`); sqlite is the only one
wired in this version. Search is a full scan, so its time grows with the store. `status` reports
`size` — documents, bytes including the WAL, the threshold, and `pgvector_advised`:

| Documents | 1k | 5k | 10k | 20k | 50k |
|---|---|---|---|---|---|
| search p95 | 25 ms | 97 ms | 187 ms | 384 ms | 1108 ms |
| database | 6 MB | 31 MB | 64 MB | 126 MB | 310 MB |

Measured 2026-11-19 on synthetic notes, hash provider (384 dimensions), 12-core CPU, 13 GB RAM, 30
queries per size. The budget is p95 under 400 ms, so pgvector is advised from **20,000 documents** or
**256 MB** (the byte limit catches larger embeddings); `storage.pgvector_threshold` changes either.

`migrate` copies a built sqlite store into PostgreSQL + pgvector, embeddings included, into tables
that mirror sqlite's (`kn_documents`, `kn_document_relations`, `kn_graph_nodes`, `kn_graph_edges`,
`kn_metadata`), replacing the workspace's rows in one transaction, and fails unless the row counts on
both sides match. Over 2000 dimensions the rows are copied but get no HNSW index.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/sqlite-knowledge.mjs" migrate --root . --workspace my-store \
  --psql "docker exec -i <pg-container> psql -U postgres"   # or PG* env and plain psql; --sql-out file.sql to only write the script
```

- v1.25.0 — search: note vectors through sqlite-vector when installed (index installs the pinned 1.2.0, JS path otherwise; `KNOWLEDGE_SQLITE_VECTOR=off`); query embeddings cached across processes (`KNOWLEDGE_CACHE=off`); results carry `evidence{weak,…}` for off-topic queries (thresholds set at index time, not judged for `hash`); engine split into modules; skills restructured (repair loop moved to `workflow`).
- v1.24.0 — MCP: `knowledge_get` pages a long note and reads the store's index and rules files; sources are listed and read inside `sources/`; an existing note can be replaced and re-indexed (writes outside the store, into protected dirs, through a symlink or by a case variant are refused). LLM graph build: with no ontology a default relation-type list applies (`unknown-type`), and an entity name that is too long or a sentence is refused (`name-too-long`, `name-is-sentence`).
- v1.23.3 — Codex: the `knowledge-local` MCP server starts (Codex does not expand `${PLUGIN_ROOT}` in MCP args; a relative path with `cwd` the plugin folder does) and works on the session's project, read per call from Codex's workspace metadata unless `--root` or `CLAUDE_PROJECT_DIR` sets it.
- v1.23.2 — Codex: the knowledge delta check runs on Codex `apply_patch` edits (`hooks/codex.json`, targets read from the patch); the Claude-only trophy startup hook no longer runs in Codex (it exited 127).
- v1.23.1 — hook commands quote the plugin root, so a path with a space (Orca: `~/Library/Application Support/...`) no longer fails with `Cannot find module` and leaves the gate off.
- v1.23.0 — the LLM graph build is incremental (only notes in the update queue go back to the model; `--full` for all); embeddings from any OpenAI-compatible endpoint (TEI, vLLM, OpenAI) with E5 prompts and windows; search stays lexical and says so when the query cannot be embedded; capture's Korean particles are one explicit list (`결제 승인서` no longer links to `결제 승인`); compose's index runs without `KNOWLEDGE_LLM_URL`; the uid rule for bind mounts and Codex approval of `knowledge_capture` are documented.
- v1.21.4 — skills gain their Process and Output Template sections (no behaviour change); references point at write:prd / write:adr after the write:plans split.
- v1.21.3 — Codex: MCP servers register under Codex (`.codex-plugin/plugin.json`, `${PLUGIN_ROOT}`); Claude reads them from plugin.json.

## Roadmap

[ROADMAP.md](ROADMAP.md) — what is measured, what is queued, and what is deliberately not being
done, ordered by measured lever size rather than by what is easiest to edit.

[docs/theory.md](docs/theory.md) — the papers and principles behind the rules (RRF, BM25, competency
questions, reusable holdout, leakage, cross-encoder reranking), and where this plugin departs from them.
Its §9 compares the engine against [Hindsight](https://github.com/vectorize-io/hindsight): the retrieval
layer matches point for point (and is stricter in three places), the write layer does not. Two gaps came
out of it — no time axis on a note, and no notion of a belief strengthening rather than being overwritten —
and both are parked, because the measured bottleneck is the generation layer's citation discipline, not
recall. The one live lever is §9.4: `questions.jsonl` is already "the question defined once", so a stored,
background-rewritten answer per competency question is a shorter path than the chatbot Phase 4 described.

## Hook

`hooks/knowledge-delta-check.mjs` runs after `Write`/`Edit` and activates only when the changed
Markdown belongs to an existing knowledge workspace. It queues a single-note catalog upsert and,
when competency results exist, an answerability recheck for the affected questions. It never
blocks the edit and never triggers a full reindex.

## Worked example

A 583-note vault built from a warehouse-management codebase passed every structural check —
metadata, provenance, 99 % resolved links — and still could not answer "what is the difference
between the stock ledger, status, and change reports?". The answer lived *between* three notes,
not in any of them. That failure shaped this plugin:

- relation notes with per-side evidence (`base-builder`)
- competency questions as a hard completion gate (`validate-knowledge.mjs`)
- `user_terms` / `source_symbols` bridges so screen names reach mapper ids (`catalog.jsonl`)
- `eval` so retrieval changes are proven with `mrr`, not felt (`sqlite-index-builder`)

---

## Renames

- `knowledge:base-builder` — renamed from `knowledge:knowledge-base-builder`; the old name no longer resolves.
- `knowledge:graph-builder` — renamed from `knowledge:knowledge-graph-builder`; the old name no longer resolves.
- `knowledge:query` — renamed from `knowledge:knowledge-query`; the old name no longer resolves.
- `knowledge:workflow` — renamed from `knowledge:knowledge-workflow`; the old name no longer resolves.
