# Graph retrieval — gated association, judged candidates

The first graph expansion (neighbours of every hit, no filter) lost or tied on every real-vault arm:
hub notes crowded the top 8. Papers and the measurements behind these rules:
[docs/theory.md §3.4](../../../docs/theory.md#34-연상-확장--확산-활성화와-버리기).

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
