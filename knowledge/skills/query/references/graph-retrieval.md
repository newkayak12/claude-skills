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

1. **One graph, the vault's own.** The stored `_graph` nodes are walked as they are: a node with no
   note (a concept) is a bridge and can seed the walk; specificity = 1 / degree. A separate concept
   graph extracted from passages is not built.
2. **Separate meaning from structure.** Links and semantic relations (supersedes, depends_on,
   part_of …) are walked; structural edges (parent, child, MOC, tag, index) are not.
3. **Expand only when needed.** Close first-pass scores, a decomposed sub-query, or an explicit
   request. Otherwise the base retrieval stands untouched.
4. **Judge what the graph brings.** A reached note not already in the first pass is scored by its
   stored vectors against the query vector (per-model threshold set by calibrate, then top 2);
   the reranker, when attached, can only be stricter.
5. **Supplement the tail.** Results 1-5 never move; survivors take places after them, either always
   (`slots`) or only with better evidence (`beat`); calibrate chooses, per model.
6. **Measure the two kinds apart.** Single-hop: no drop. Associative: recall@8 / all@8 up.
   Also expansion precision, answers lost to discards, latency.

Settings and behaviour: [local-sqlite.md](local-sqlite.md#graph-expansion-optional-off-until-set-or-calibrated).
