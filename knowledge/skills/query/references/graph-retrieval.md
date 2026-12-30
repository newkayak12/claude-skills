# Graph retrieval — gated association, judged candidates

The first graph expansion (neighbours of every hit, no filter) lost or tied on every real-vault arm:
hub notes crowded the top 8. Papers and the measurements behind these rules:
[docs/theory.md §3.4](../../../docs/theory.md#34-연상-확장--확산-활성화와-버리기).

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
