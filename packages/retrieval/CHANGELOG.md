# @titan-design/retrieval

## 0.5.0

### Minor Changes

- cffaab7: Add `collapsedTreeRetriever`, which ranks every level of a summary tree together and returns hits whose payload carries `level` and `leafIds`, so callers cite leaves rather than summaries.
- e93951d: `@titan-design/retrieval` exports the query-term helpers `meaningfulTerms`, `orExpression`, `deriveQuery`, `selectTerms`, `documentFrequencyCap` and `DF_CAP_FLOOR`, with the `DerivedQuery` and `DocumentFrequency` types. They turn prose into a rarity-ranked FTS5 OR expression. active-work now imports them instead of its own copies.
- b33b361: Add ordered recovery steps to the retrieval engine: `EngineOptions.recovery`, `recoveryTimeoutMs` (default 250) and `recoveryTrigger`, `SearchOptions.recover`, and `SearchResponse.recovered`. When fusion is empty and at least one retriever answered, each `RecoveryStep` rewrites the query in turn and the first rewrite with hits wins. A throwing or timed-out step adds a `recovery:<name>` degradation and the engine moves on (TP-6336).
- 144f696: Add pure vocabulary correction: `extractTerms`, `scoreTerm`, a banded `editDistance`, `maxEditDistance`, `findCorrection`, `correctQuery` and an in-memory `vocabularyFromEntries` source. Terms keep their cased form, so a camelCase identifier earns its bonus. The vocabulary source is injected, so no database is needed (TP-988).
- 3fec5b7: Add `order: "edges"` to the context budget so a plan lists its best hits at both ends instead of in score order. The default stays `score`.

### Patch Changes

- 3d19ff3: Stop exporting symbols used only inside their own file; no public API change.
- 91c1e47: A search answered by a recovery rewrite now lists that rewrite's retriever failures in `degraded`. `timingsMs` also gains a `recovery:<step>:<retriever>` entry for each retriever run on any rewrite.
- Updated dependencies [beff4cb]
- Updated dependencies [67dd3fc]
- Updated dependencies [c55981b]
- Updated dependencies [a87852f]
- Updated dependencies [6e78e9d]
  - @titan-design/store-sqlite@0.6.0

## 0.4.0

### Minor Changes

- 42b6a21: Add `walkGraph({ neighbours, degree, degrees? }, seeds, { hops, hubDegree, maxNodes })`, a breadth-first walk over any adjacency that returns a hub (a non-seed node with degree at least `hubDegree`) but never expands it, so one busy node cannot flood the result. `hubDegree` defaults to `defaultHubDegree(degrees)`, max(50, p99 degree), also exported. `expandGraph` is now the edge-table adapter over it and gains optional `hubDegree` and `maxNodes`; without them its output is unchanged. The hub cap is adapted from graphify under Apache-2.0, and the package now ships a `NOTICE`.
- c2bfa21: Add `planContext(candidates, budget)` and `estimateTokens`: a pure token-budget planner that places candidates within per-category token quotas and caps each entry at twice the mean share. It then deepens the best hits one tier at a time with the leftover budget, up to `maxTier`.
- a8bdbd2: Add `engine.retrieve(request, options)` with one zod request schema, `RetrievalRequestSchema`, discriminated on `mode`. `mode: "list"` returns what `search` returns. `mode: "context"` ranks `limit` results (default 20), loads their renderings through a `TierSource`, and plans them into a token budget with `planContext`. A tier source that throws drops that result as `tier-error` and adds one `tiers` degradation instead of failing the request. `zod` ^4 is now a peer dependency.

### Patch Changes

- 42551ba: `ftsRetriever` now needs only the `search` method of a span table, so a caller can pass a reader that picks its table per query.
- f996bb9: Narrow the optional transformers import and the test fetch stub without type assertions.
- 98a2861: `planContext` now rejects a `maxTier` or `defaultTiers` entry that is negative, fractional or NaN with a `RangeError`, as it already does for the token budget.
- aef50d8: Embed exports `loadTransformersPipeline(missingMessage)`, the one place that imports the optional `@huggingface/transformers` peer. `LocalEmbedder` and the retrieval cross-encoder reranker both load through it and keep their own missing-runtime messages.
- Updated dependencies [c58d555]
- Updated dependencies [6c3c967]
- Updated dependencies [d279098]
- Updated dependencies [aef50d8]
- Updated dependencies [c1f9297]
  - @titan-design/store-sqlite@0.5.0
  - @titan-design/embed@0.2.1

## 0.3.1

### Patch Changes

- 5fe09ab: Honour a signal that is already aborted when the search starts: every retriever now degrades with reason `error` instead of running to completion.
- Updated dependencies [1f7de27]
  - @titan-design/store-sqlite@0.4.0

## 0.3.0

### Minor Changes

- 3fea2d3: `vectorRetriever` no longer prepends `search_query: ` to nomic queries (TP-168). It calls `embedder.embed([query], { role: "query" })` and leaves prefixes to the embedder. Before, the embedder added its own `search_document: ` on top, so a default nomic query was embedded as `search_document: search_query: <q>`.

  - **Rankings change** for every nomic-backed vector retriever: query vectors now sit in the query region of nomic's space. Hash and other unprefixed embedders are unaffected.
  - **Breaking:** the `queryPrefix` option is removed. Configure the embedder's `prefixes` instead.
  - Needs `@titan-design/embed` 0.2 or later. A 0.1 embedder ignores the role and embeds the query as `search_document: <q>`. active-work pins 0.2.0 exactly and keeps the old behaviour until it upgrades both packages together.

### Patch Changes

- 3e6a4af: Make the rerank stage fail open. A cross-encoder (or a `textFor`) that throws now leaves
  the RRF-fused ranking in place and reports itself in the same `degraded` array the
  retrievers use, instead of failing the whole search.
- Updated dependencies [e204012]
- Updated dependencies [3fea2d3]
  - @titan-design/store-sqlite@0.3.0
  - @titan-design/embed@0.2.0

## 0.2.0

### Minor Changes

- 8153dd8: `ftsRetriever` accepts `scope` and `cap`, which together make the five-class retrieval
  shape expressible without a product writing its own SQL.

  `scope` restricts a retriever to one class of owner, so it becomes one ranked list among
  several rather than the whole index. RRF computes rank within a list, so a class of 92,713
  spans cannot swamp a class of 1,569 — it only ever contributes its own top-N. This is the
  decision that does most of the work; a pooled retriever over the same tables returns the
  large class and nothing else.

  `cap` is a hard ceiling on hits from one retriever, whatever the engine overfetches. The
  engine's overfetch is uniform, which is the wrong shape for a class prior: some classes are
  duplicate content of others and should contribute a handful of candidates at most. It
  composes with `fusion.weights` rather than replacing it — the weight sets how much a hit
  counts, the cap sets how many there are.

  Both default to absent, so existing retrievers are unchanged.

### Patch Changes

- Updated dependencies [8153dd8]
  - @titan-design/store-sqlite@0.2.0

## 0.1.0

### Minor Changes

- 6cea9aa: Extract the retrieval engine from brain's search pipeline: RRF fusion (k = 60), FTS, vector,
  and graph retrievers over the store kit, a fail-open gatherer that reports degraded sources
  instead of throwing, dropoff and min-score filters, and an optional cross-encoder reranker.

### Patch Changes

- Updated dependencies [c9a2dd2]
- Updated dependencies [aa5f694]
  - @titan-design/embed@0.1.0
  - @titan-design/store-sqlite@0.1.0
