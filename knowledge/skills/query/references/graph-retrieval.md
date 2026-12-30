# Graph retrieval — what the papers say and what this plugin takes

Why this exists: the first graph expansion (neighbours of every hit, note-level nodes, no
filter) lost or tied on every arm of the real-vault bench — hub notes crowded the top 8.
The papers below explain why and shape the redesign. Claims marked *secondary* were read
from summaries, not the paper's own tables.

## Papers

| Paper | Idea | Taken here |
|---|---|---|
| Collins & Loftus 1975, spreading activation; Anderson, ACT-R fan effect | Recall starts at the concepts in the cue, spreads along associations, decays per hop; a concept with many links passes less activation through each one | Seed from query concepts, decay per hop, weight seeds by specificity so hubs spread weakly |
| HippoRAG (Gutiérrez et al., NeurIPS 2024, arXiv 2405.14831) | Concept graph from passages; query concepts seed Personalized PageRank; passages scored by the concepts they contain | PPR over a concept graph, not a note graph |
| HippoRAG 2 (ICML 2025, arXiv 2502.14802) | Phrase nodes and passage nodes in one graph ("contains" edges); seeds chosen by embedding similarity; an LLM filters the top triples before PPR (recognition memory) | concept_chunks edges; filter candidates before they reach the answer |
| same line of work, *secondary* | Structure-based RAG (RAPTOR, GraphRAG, LightRAG, HippoRAG 1) tends to lose 5–10 F1 on simple QA; HippoRAG 2 reports avoiding it | Single-hop questions must not drop: zero tolerance, measured apart from associative ones |
| CRAG (Yan et al., 2024, arXiv 2401.15884) | A retrieval evaluator scores each question–document pair and keeps, refines or discards | Every graph-pulled candidate is judged, never trusted for being linked |
| Think-on-Graph 2.0 (ICLR 2025, arXiv 2407.10805) | Iterative hybrid retrieval; each hop drops low-scoring relations and keeps the top-W entities | Per-hop pruning, 1–2 effective hops |
| LightRAG (arXiv 2410.05779) | Dual-level retrieval: specific entities and relations vs broad themes | Broad "what topics" questions go to hierarchical summaries, not the graph |
| SPRIG (Wang, arXiv 2602.23372, Dec 2025) | CPU-only, no LLM at index: NER co-occurrence graph + PPR; graph helps multi-hop recall in some cases, a strong RRF hybrid is enough in others | Local, serverless build; the graph is a gated supplement, not the default path |

## Design rules that follow

1. **Store concepts, not notes.** Nodes are concepts (with aliases and specificity = 1/passages
   it appears in); notes and chunks are evidence linked by contains edges.
2. **Separate meaning from structure.** Semantic relations (supersedes, depends_on, part_of …)
   and structural links (MOC, tag, index) are different edge kinds; traversal follows semantic
   ones by default.
3. **Expand only when needed.** Low first-pass confidence, a decomposed sub-query, or an
   explicit request. Otherwise the base retrieval stands untouched.
4. **Judge what the graph brings.** A pulled chunk not already in the first pass is scored
   against the query vector (distance, per-model threshold set by calibrate, then top-K);
   the reranker, when attached, is the stricter option. Redundant chunks are dropped.
5. **Supplement, never displace.** Survivors fill extra slots or join RRF at a low weight;
   calibrate chooses, per model.
6. **Measure the two kinds apart.** Single-hop: no drop. Associative: recall@8 / all@8 up.
   Also expansion precision, answers lost to discards, latency.
