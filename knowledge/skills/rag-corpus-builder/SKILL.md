---
name: rag-corpus-builder
description: >-
  Use when preparing cited retrieval chunks with metadata and eval queries. Triggers on: "RAG용으로 정리해줘",
  "chunking 해줘", "prepare a RAG corpus", "ingest for pgvector". Not for the local SQLite index
  (sqlite-index-builder).
scenarios:
  - "Chunk this source set with citations and eval queries for pgvector"
  - "이 자료를 RAG용 corpus로 정리해줘"
  - "문서 chunking이랑 metadata schema 잡아줘"
  - "RAG 인덱싱 전에 source-grounded dataset 만들어줘"
  - "Prepare these docs for retrieval-augmented generation"
compatibility:
  optional:
    - think-tool
  remote_mcp_note: >-
    think-tool이 있으면 chunk 경계, metadata 설계, retrieval 평가 질문을 더 일관되게 검토하는 데 활용할 수 있습니다.
---

# RAG Corpus Builder

Prepare source material for retrieval-augmented generation. This skill produces retrieval-ready chunks, metadata, citations, and evaluation queries; it does not build a linked Markdown vault or a first-class entity graph.

## Boundaries

| Goal | Use |
|---|---|
| Browse knowledge as Markdown notes with backlinks | `knowledge:base-builder` |
| Model entities and relationships as graph data | `knowledge:graph-builder` |
| Standardize classes, relation meanings, and controlled vocabularies | `knowledge:ontology-builder` |
| Build or refresh the local SQLite index | `knowledge:sqlite-index-builder` |
| Retrieve cited chunks for generation | This skill |

Prefer this skill when chunk quality, metadata, citation fidelity, and retrieval evaluation matter more than human browsing structure.

## Quick Intake

Before chunking, ask a lightweight "what is this?" intake when the retrieval job is not already clear:

- What kind of material is this? codebase docs, policies, tickets, support docs, research, mixed?
- What questions should retrieval answer well?
- Does retrieval need exact citations, freshness, permissions, or domain filtering?

If the user gives only a rough answer, proceed with the default portable layout and capture assumptions in `rag-schema.md` and `ingestion-report.md`. Do not ask for a vector database unless the user wants deployment-specific indexing.

## Default Placement

Proceed without asking for a separate output direction when the corpus boundary is clear.

Use this convention unless the user gives a target path or vector store:

| Existing context | Default output |
|---|---|
| Linked Markdown vault exists | `<vault>/_rag/` |
| No vault, but source set is clear | `knowledge-artifacts/rag/` |
| Target system is specified | Still write portable artifacts first, then add target-specific ingest notes |

Default portable layout:

```text
_rag/
  rag-schema.md
  sources.csv
  chunks.jsonl
  eval-queries.jsonl
  ingestion-report.md
```

Treat `chunks.jsonl` plus `sources.csv` as the canonical RAG corpus. Vector databases are downstream indexes, not the source of truth, unless the user explicitly says otherwise.

## Process

1. **Define retrieval jobs.** Identify the questions users will ask, the answer style expected, and whether retrieval needs exact citations, semantic recall, keyword precision, freshness, or permission filtering.
2. **Inventory sources.** Capture source paths, URLs, document titles, dates, owners, versions, and any access constraints. When a knowledge vault includes `_knowledge/catalog.jsonl`, use it to resolve stable note IDs, current paths, aliases, tags, domains, entities, and source references; do not treat catalog summaries as a substitute for note content.
3. **Choose chunk boundaries.** Cut on the structure the source already has: headings, API endpoints, functions/classes, decisions, runbook steps, tickets, or policy clauses. Do not run embedding-based "semantic chunking" to find boundaries — on retrieval benchmarks it has not repaid its cost over simple splitting (Qu et al., NAACL 2025 Findings). Where structure is missing, split fixed-size with overlap. Size matters more than the method: keep a chunk to one answerable point, well inside the embedding window (`documents_windowed` above zero at index time means the chunks are too coarse), and let the parent note carry the surrounding context — search returns one result per note and `knowledge_get` opens the whole note.
4. **Design metadata.** Include fields that retrieval or filtering will actually use: `source_ref`, `note_id`, `title`, `section`, `doc_type`, `domain`, `tags`, `aliases`, `user_terms`, `source_symbols`, `entities`, `confidence`, `owner`, `last_updated`, `version`, `permissions`, `canonical_url`, and stable IDs. Keep same-referent aliases separate from cross-layer vocabulary bridges. Inherit consistent catalog/frontmatter values when present and reuse ontology-controlled values when an ontology exists.
5. **Situate every chunk with a `context` sentence.** A passage cut out of a note loses the words that name it ("the company's revenue grew 3%" — which company, which quarter?). Write one or two sentences, 50–100 tokens, saying where the chunk sits in its note and what it is about, in the vault's own vocabulary, and store it in `context`. The indexer prepends it to the text that is both matched and embedded (Contextual Retrieval, Anthropic 2024: −35% retrieval failures from embeddings alone, −49% with BM25). Say what the chunk is, not what the whole note is — a generic note summary pasted onto every chunk was found to add little. The chunk also inherits its parent note's title and catalog vocabulary automatically, so do not copy those into `context`.
6. **Preserve identity and citations.** Derive stable chunk IDs from a stable note/source ID plus a durable heading or block anchor where possible. Each chunk should be traceable back to the exact source region using heading paths, line ranges, page numbers, ticket IDs, or URLs where available.
7. **Handle duplicates and conflicts.** Keep canonical chunks for repeated content, preserve aliases, and mark conflicting or stale sources rather than blending them into one unsupported statement.
8. **Create eval queries.** Reuse stable question IDs from `_knowledge/questions.jsonl` when present. Add retrieval tests for direct lookup, synonym/operator-language lookup, source-symbol lookup, comparison, multi-document synthesis, freshness-sensitive questions, and negative queries that should not retrieve irrelevant content. Keep retrieval relevance results distinct from `_knowledge/question-results.jsonl`, which grades whether retrieved evidence can establish the answer.
9. **Emit importable artifacts.** Produce the default portable layout unless the user requested a specific target. If a vector store is requested, keep the portable artifacts and add an ingestion note for that store.

## Output Template

### Chunk Record Shape

Use this as a default unless the target vector store or pipeline has a required schema:

```json
{
  "id": "stable-chunk-id",
  "note_id": "parent-note-id",
  "context": "One or two sentences situating this chunk within its note",
  "text": "retrieval text",
  "source_ref": "path/or/url#section",
  "title": "Document or section title",
  "doc_type": "runbook|api|decision|code|ticket|note",
  "domain": "billing",
  "metadata": {
    "owner": "team-name",
    "last_updated": "YYYY-MM-DD",
    "version": "v1",
    "permissions": ["internal"]
  }
}
```

### Output Options

| Artifact | Purpose |
|---|---|
| `rag-schema.md` | Chunk, metadata, citation, and filtering decisions |
| `chunks.jsonl` | Importable retrieval records |
| `sources.csv` | Source inventory and freshness/provenance tracking |
| `eval-queries.jsonl` | Questions with expected relevant chunks or rejection criteria |
| `ingestion-report.md` | Coverage, skipped sources, conflicts, and open questions |

Optional downstream index notes can be added as `ingest-pgvector.md`, `ingest-qdrant.md`, `ingest-lancedb.md`, or another target-specific file when the user names a store. Do not make the target store the only artifact.

## Quality Bar

- Every chunk has stable provenance and enough context to stand alone in retrieval.
- The corpus has a predictable location without requiring a separate user instruction.
- `chunks.jsonl` and `sources.csv` remain the portable source of truth even when an index is generated later.
- Chunk boundaries follow source meaning instead of arbitrary token windows where structure exists.
- Metadata supports real filtering or ranking use cases; unused decorative fields are omitted.
- Retrieval evals include positive, synonym, synthesis, freshness, and negative cases.
- Cross-layer evals exercise both user-facing terms and implementation symbols without treating them as aliases of the same referent.
- Retrieval success is not reported as answerability success; competency results still require complete evidence coverage.
- Stale, conflicting, or permission-limited sources are visible in the output.

## What Claude Does / What You Do

| Claude | You |
|--------|-----|
| Runs a quick intake, chunks sources with metadata and citations, writes schema and ingestion report | Describes the material and the questions retrieval must answer |
| Records assumptions and designs retrieval checks | Confirms citation, freshness, permission needs and any vector-DB target |

## Related Skills

- `knowledge:base-builder` - use for Obsidian-style linked Markdown notes.
- `knowledge:ontology-builder` - use when metadata values, domain terms, or entity classes need shared semantic control.
- `knowledge:graph-builder` - use for entity/relationship schema and graph-ready data.
- `knowledge:sqlite-index-builder` - use to index the chunks into the local SQLite store.
- `knowledge:query` - use when querying an existing RAG corpus, vault, graph, or mixed knowledge asset.
- `develop:documentation-strategy` - use when the source corpus itself needs a maintenance strategy before indexing.
