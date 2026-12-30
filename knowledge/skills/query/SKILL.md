---
name: query
effort: high
description: >-
  Use when answering a question from an existing vault, index or graph with cited sources. Triggers on:
  "이 knowledge base에서 찾아줘", "근거 달아서 답해줘", "vault에서 알려줘", "answer with citations".
  Not for building, or for repairing retrieval (workflow).
scenarios:
  - "이 knowledge base에서 답 찾아줘"
  - "vault랑 graph를 보고 영향 범위 알려줘"
  - "RAG chunks 기준으로 근거 달아서 답해줘"
  - "로컬 SQLite knowledge에서 찾아서 답해줘"
  - "Query this knowledge graph and cite the sources"
compatibility:
  recommended:
    - mcp__knowledge-local__knowledge_search
    - mcp__knowledge-local__knowledge_get
    - mcp__knowledge-local__knowledge_neighbors
  optional:
    - think-tool
  remote_mcp_note: >-
    knowledge-local MCP가 있으면 로컬 SQLite에서 하이브리드 검색과 그래프 조회를 수행합니다.
    think-tool은 질의 의도 분해와 불확실성 점검에 선택적으로 활용할 수 있습니다.
---

# Knowledge Query

Answer questions over existing knowledge assets: linked Markdown vaults, graph exports, RAG chunks, ontology files, source inventories, or a mixture of them.

## Standing Mandates

- **Search before reading.** Never open a note body with Read, Grep, or Glob until a retrieval step has named it as a candidate. The order is fixed: `knowledge_search` (or the CLI `search`) → `knowledge_get` on the top candidates → only then the Markdown file, and only when the returned text is insufficient.
- **The index exists to be used.** If `.knowledge/knowledge.sqlite` or the `knowledge-local` MCP is present, it is the retrieval surface. Scanning `notes/**/*.md` while an index exists is a defect in the answer, not a shortcut; it bypasses ranking, filters, relation promotion, and the diagnostics that tell you whether retrieval worked.
- **No index → catalog, not files.** Without an index, search `_knowledge/catalog.jsonl` first and open only the notes it nominates. Reading the vault directly is allowed only when neither an index nor a catalog exists, and the answer must say so.
- **Cite what retrieval returned.** Evidence lines name the `path` / `source_ref` from the search result, so the reader can see the note was found, not browsed into.
- **Cite only what you opened.** A search result is a candidate, not evidence. Run `knowledge_get` on every note you are about to cite; a snippet shows that the note matched, not what it says. Measured on a 94-question competency set: answers that opened no note cited the required note 14% of the time, answers that opened four or more, 93%. If a note is worth citing it is worth one `get`.
- **One hop before answering, for questions with sides.** A comparison, equivalence, sequence, or multi-source question is not answered from the one note that ranked first. Run `knowledge_neighbors` on the best candidate, passing the user's question as `question`, and open every participant its `edges` name and every note in `notes` — a `type: relation` note's `participants`, the contrast note a workflow note links to, the code table a status question depends on. One hop, then answer; do not walk the graph. Measured on a 94-question set, `neighbors` was called 4 times in 188 answer runs, and the notes both models missed most were exactly the ones it reaches: a shared status-flow note missed on 5 of 6 questions that required it, a form-family contrast note missed on all 3, three carrier notes missed every time they were required. Multi-source questions scored 0.28 and 0.69 against 0.94 for single-note questions.
- **The graph step is gated.** `knowledge_search` adds linked notes (at most two, after rank 5, judged against the query) only when `graph_expand` is set: `"auto"`, or a calibration saved for the model, runs it when the top scores are close; `"on"` always. Pass `graph_expand: "on"` on decompose sub-queries only, never on the question itself. The reply's `graph_expand.gate` (`open`, `reason`) says whether it ran; no `graph_expand` key means it is off. A note it brings is a candidate like any other: open it before citing.
- **Thin results are diagnosed, not worked around.** When search looks empty, read `lexical_candidates` and re-query with exact vocabulary before touching a file. A grep-based detour hides a ranking bug that `eval` should catch.
- **Retrieval quality is a reported fact, not an assumption.** Every result carries `embedding_quality`, `fusion_weights`, and `reranked`. Under `embedding_quality: lexical-baseline` a paraphrased question is expected to miss — say so and re-query with vault vocabulary instead of concluding the vault lacks the answer. When `rerank_error` is set, the order you are reading is the fallback order, and the answer should not be presented as if the reranker ran.
- **Weak evidence is not answered from.** When a search returns `evidence.weak: true`, re-query once with vault vocabulary. If still weak, say the vault shows no evidence, offer clues (`rare_terms` and the nearest titles, as candidates, not citations) and ask one question. Stop there: give no answer from general knowledge either, even labeled as outside context. Exceptions: (a) under `embedding_quality: lexical-baseline` (hash), evidence is not judged: `weak` is false and `evidence.reason` says so. An off-topic question is no longer flagged, so `lexical_hit: false` with empty `rare_terms` is the only signal left; `lexical_hit` and `rare_terms` are clues, never grounds to conclude the vault lacks the answer. (b) When `query_embedding.applied` is false, weak means only that this search matched no distinctive words; say that, ask or offer clues, and never conclude the vault lacks the answer. `weak: false` is not proof the answer is there; coverage and citation rules still apply.

## Query Routing

Choose the retrieval path from the asset shape and question type:

| Asset or question | Prefer |
|---|---|
| `.knowledge/knowledge.sqlite`, `knowledge-local` MCP | SQLite hybrid search first |
| `_knowledge/catalog.jsonl`, note IDs, aliases, tags, entities | Catalog-first candidate discovery |
| Obsidian-style Markdown notes, MOCs, backlinks | Linked-vault traversal |
| `ontology.md`, `ontology.yml`, controlled vocabularies | Ontology-aware term/class/relation lookup |
| `nodes` / `edges`, Cypher, RDF/Turtle, triples | Graph query or graph inspection |
| `chunks.jsonl`, retrieval metadata, eval queries | RAG-style chunk retrieval |
| "What is X?" with source-backed explanation | Vault or RAG |
| "What depends on X?" or "What is impacted by X?" | Graph first, then vault/RAG for evidence |
| "What should I read next?" | MOC and backlink traversal |

When assets are mixed, use graph/vault structure to find candidates and RAG chunks or source references to ground the final answer.

## Local SQLite Fast Path

When the `knowledge-local` MCP tools are connected, use them before scanning JSONL or note bodies manually:

1. Check index presence and freshness with `knowledge_status`.
2. Build or refresh with `knowledge_index` when missing or stale.
3. Retrieve candidates with `knowledge_search`; use `knowledge_get` for full evidence and `knowledge_neighbors` with `question` to expand a candidate into its participants and siblings before composing a multi-sided answer.
4. Check the retrieval diagnostics before trusting an empty-looking result, and re-query before grading coverage ([when terms lost the ranking](references/local-sqlite.md#grouping-and-filters)).
5. For scoped questions ("every policy note in the goods domain"), use the `domain`, `docType`, `section`, and `pathPrefix` filters on `knowledge_search`, or the CLI `list` command, instead of dropping to SQL. `knowledge_status` reports which metadata keys are filterable.
   When the question states a scope (domain, tag, document type, period, source), pass it as a `knowledge_search` filter.
6. When a reranker endpoint is attached, pass `--reranker-url` ([reranker behaviour](references/local-sqlite.md#reranker-optional-user-attached)). Never install or start one to answer a question — if the user has not attached it, answer without it.
7. `vector_path` in a search result tells which path answered (sqlite-vector or JavaScript). `vector_error` appears only when the extension failed to load, initialise or scan; in the other cases (not installed, off, index built without it) the reason is `vector.reason` in `knowledge_status` or `knowledge_index` output. Never run the sqlite-vector installer by hand to answer a question; `knowledge_index` installs it when it builds, and search never does.
8. Compose the answer yourself from the returned evidence and cite original `source_ref` or `path` values.

Read [references/local-sqlite.md](references/local-sqlite.md) for exact MCP routing, embedding modes, CLI, Docker operation, and failure handling. If the MCP server is unavailable, continue with the portable asset discovery below. Graph expansion settings are in [local-sqlite.md](references/local-sqlite.md#graph-expansion-optional-off-until-set-or-calibrated); why it is gated and filtered: [references/graph-retrieval.md](references/graph-retrieval.md).

For a build, rebuild, refresh, or MD/JSONL-to-SQLite synchronization request whose primary outcome is the index itself, route to `knowledge:sqlite-index-builder`. Query-time refreshes may remain in this skill when they are only a prerequisite to answering the user's question.

## Default Asset Discovery

Do not ask where knowledge or RAG artifacts are if the repository or vault follows the default convention. Check in this order, before scanning note bodies:

1. Catalog: `<vault>/_knowledge/catalog.jsonl`, `knowledge-base/_knowledge/catalog.jsonl`, `knowledge-system/_knowledge/catalog.jsonl`
2. RAG, when chunk retrieval is needed: `chunks.jsonl` and `sources.csv` under `<vault>/_rag/`, then under `knowledge-artifacts/rag/`
3. Sibling folders when present: `<vault>/_ontology/`, `<vault>/_graph/`, `knowledge-artifacts/ontology/`, `knowledge-artifacts/graph/`

Ask for location only after these default paths and obvious user-provided paths are absent.

## Quick Intake

For vague queries, ask what kind of answer the user wants before searching broadly:

- Are they asking for lookup, synthesis, impact analysis, reading path, or gap finding?
- Should the answer be short, evidence-heavy, or exploratory?

If the query is concrete, skip intake and answer from the available assets.

## Process

1. **Identify available assets.** Check the local SQLite MCP index first, then locate `_knowledge/catalog.jsonl`, `index.md`, `vault-plan.md`, `mocs/`, note frontmatter, `ontology.md`, `ontology.yml`, `mapping.md`, `nodes.*`, `edges.*`, `schema.md`, `chunks.jsonl`, `sources.csv`, or `eval-queries.jsonl`.
2. **Restate the query intent.** Classify the request as lookup, synthesis, impact analysis, comparison, provenance check, reading path, or gap/open-question search.
3. **Select candidates and a query path.** When a catalog exists, search its titles, aliases, `user_terms`, `source_symbols`, tags, domains, entities, and summaries first, then open only the best-matching notes. Use links/MOCs for conceptual navigation, graph edges for relationship traversal, and RAG chunks for passage-level evidence. For comparison, equivalence, or sequence questions, prefer first-class relation notes and verify every participant's evidence instead of synthesizing from one-sided proximity: expand the best candidate with `knowledge_neighbors` and `question`, open each participant and returned note, and stop expanding once every side of the question has a note. A relation note that carries `evidence_by_participant` for every side already covers them; a relation note that does not is one-sided until the participant notes are opened. When the question's own wording may not match the notes, widen retrieval before reading, adding no fact, name or number the question lacks. Each of these is an option used on its own (they were measured separately, not combined): (a) **multi-query** — search the question plus two paraphrases (different words, same intent) and fuse the lists by reciprocal rank; (b) **HyDE** — write a 2-4 sentence passage in the style of a note that would answer it, from the question alone, and search with that passage in place of the question; (c) **decompose** — split a question with several needs into one to three self-contained sub-questions, search the question and each sub-question (`graph_expand: "on"` on the sub-questions only), and fuse the lists by reciprocal rank; (d) **evidence rerank** — order the candidates by how likely each note holds the answer, judging only from the question and the candidate text, using only the candidate ids you were given. Measured on a 192-question set over three embedders, found-in-top-5 rose by +3 to +15 points with multi-query, +5 to +16 with rerank, +2 to +21 with HyDE and up to +5 with decompose, each against the plain top-20 retrieval at equal depth (no model call).
4. **Trace evidence.** Open every candidate you intend to cite with `knowledge_get` before writing anything, and preserve source references from note `Sources`, frontmatter `sources`, graph edge evidence, or chunk `source_ref`. Prefer direct evidence over inferred relationships. Answering off the search snippets is the single largest measured cause of a wrong or thin answer — the snippet is a ranking artifact, not the claim.
5. **Answer with citations.** Cite the note, source path, chunk ID, node/edge record, or URL that supports each non-obvious claim.
6. **Assign coverage by checking the parts, not by feel.** Split the question into its material parts — each entity being compared, each layer being bridged, each step being sequenced — and name the opened note that covers each on its own line in the `Parts` block. `complete` requires every part to map to a note you opened; if any part maps to none, to a search snippet, or to your own inference, the answer is `partial` and the unmapped part is named under `Missing knowledge`. Use `unanswerable` when the assets cannot establish the answer. A plausible story assembled from nearby notes is `partial`, however confident it reads.
7. **Surface missing knowledge.** For `partial` or `unanswerable`, name the missing relation note, participant, source anchor, vocabulary bridge, or freshness evidence needed to resolve the question.
8. **Record failures only when authorized.** Ordinary queries are read-only. Return an `Improvement candidate` block for partial or unanswerable results. Append it to `_knowledge/improvement-notes.md` or update `_knowledge/question-results.jsonl` only when the user requested vault maintenance, the current build is running the competency gate, or the vault plan explicitly opts into query-failure logging. When several questions miss, or the same one keeps missing, hand off to `knowledge:workflow`.
9. **Suggest follow-up queries only when useful.** Offer targeted next questions when they would materially improve the user's investigation.

## Output Template

For ordinary answers, always begin with the coverage grade:

```markdown
Coverage: complete | partial | unanswerable
Parts:                                    # one line per material part of the question
- <part> -> `knowledge-base/path/Note.md` # a note listed under Opened
- <part> -> none                          # snippet or inference: Coverage cannot be complete

Answer in 2-5 concise paragraphs.

Evidence:
- `knowledge-base/path/Note.md` -> source or claim used
- `chunks.jsonl#chunk-id` -> source_ref

Opened:                               # every note read with get, in order
- `knowledge-base/path/Note.md`

Uncertainty:
- Any missing, stale, inferred, or conflicting evidence.

Missing knowledge:                    # required for partial/unanswerable
- Needed relation note, participant, anchor, bridge, or source.

Improvement candidate:               # return; write only when authorized
- Question, observed failure, required evidence, and next extraction action.
```

For impact analysis:

```markdown
## Direct Impact
- Affected entity or note, with edge/link/source evidence.

## Indirect Impact
- Second-order dependencies, clearly labeled as inferred when appropriate.

## Unknowns
- Missing relationships, stale sources, or sources not indexed.
```

## Quality Bar

- Answers are grounded in the knowledge asset, not general memory, unless explicitly labeled as outside context.
- SQLite retrieval cites canonical Markdown/JSONL provenance rather than the derived database file.
- Catalog-backed queries preserve stable note IDs when paths change.
- Relationship-heavy questions inspect graph edges or note links before giving a narrative answer, by expanding a retrieved candidate rather than hoping every side ranked in the same result set.
- A question naming N things to compare, bridge, or order is answered from at least N notes, or its coverage is `partial` and the unopened side is named.
- Comparison, equivalence, and sequence answers verify evidence for every participant, from that participant's own note or from the relation note's `evidence_by_participant`; a one-sided relation is not presented as complete.
- Citations point to stable note paths, source refs, chunk IDs, or graph records.
- Conflicts and stale-risk evidence are visible.
- `complete` is a claim about parts and notes, not about confidence: every part of the question maps to a note that was opened, one line each under `Parts`, and no line reads `none`. Measured on a 94-question competency set, `complete` was declared on 69–80 of 94 answers and was actually complete on 22–38 of them, in both cases while missing required notes and, in a few, while citing none at all. Downgrade to `partial` and name the gap; an honest `partial` is worth more than a `complete` the reader has to audit.
- If the knowledge asset cannot answer the question, say exactly what is missing and which source would likely resolve it; do not fill the gap with an unlabeled inference.
- When a note file is read, the answer states which search result led there.

## What Claude Does / What You Do

| Claude | You |
|--------|-----|
| Routes the question to the right asset (SQLite, vault, graph, RAG) and answers with citations | Asks the question |
| Flags unknowns and uncertainty instead of guessing | Confirms scope or supplies missing sources |

## Related Skills

- `knowledge:workflow` - repair retrieval in measured rounds when questions keep missing.
- `knowledge:sqlite-index-builder` - build or refresh the derived SQLite index from canonical Markdown and JSONL.
- `knowledge:base-builder` - use to create or reshape the linked Markdown vault before querying.
- `knowledge:ontology-builder` - use to define class/relation semantics and controlled vocabularies before querying or extraction.
- `knowledge:graph-builder` - use to create graph-ready entities and relationships before graph queries.
- `knowledge:rag-corpus-builder` - use to prepare retrieval chunks and evals before RAG-style querying.
