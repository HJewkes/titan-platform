# @titan-design/code-read

## 0.4.0

### Minor Changes

- 17f0773: Add `deps.matrix` (contract 0.1.9): the direct children of a directory, package, or the repo and the import edges between them, weighted by file-level edge count, with a delta per pair against an optional baseline. `node.neighbors` still refuses a directory, and its error now names `deps.matrix`.

### Patch Changes

- b937077: Stop exporting file-local helpers that nothing imports (TP-5793).
- 3d19ff3: Stop exporting symbols used only inside their own file; no public API change.
- Updated dependencies [beff4cb]
- Updated dependencies [336296b]
- Updated dependencies [45c8371]
- Updated dependencies [66eef82]
- Updated dependencies [838103e]
- Updated dependencies [29b3b5f]
- Updated dependencies [d37aad7]
- Updated dependencies [9814bf3]
- Updated dependencies [904fabb]
- Updated dependencies [a4bba3a]
- Updated dependencies [9564175]
- Updated dependencies [240a2fd]
- Updated dependencies [b937077]
- Updated dependencies [3d19ff3]
- Updated dependencies [aa619b4]
- Updated dependencies [39c5bfb]
- Updated dependencies [01794e9]
- Updated dependencies [4b9ee2e]
- Updated dependencies [e8085a5]
- Updated dependencies [3d63aad]
- Updated dependencies [89cbb67]
  - @titan-design/code-graph@0.20.0
  - @titan-design/registry@0.7.0

## 0.3.5

### Patch Changes

- 49f729c: Declare the baseline result fields once in `query/schemas.ts` and type `baselineFields()` from them, and read a rule's default severity through one `ruleSeverity()` helper. No behaviour change; the contract lock is unchanged.
- 60c867c: Typed-lint burn-down: narrow the command-name list, the error-code read and the finding-delta keys with type guards instead of assertions. No behaviour change.
- Updated dependencies [59b9c44]
- Updated dependencies [67eec51]
- Updated dependencies [381d771]
- Updated dependencies [31bb9da]
- Updated dependencies [6901057]
- Updated dependencies [e5528b6]
- Updated dependencies [a2a5565]
- Updated dependencies [7492819]
- Updated dependencies [54d25fc]
- Updated dependencies [c89daa1]
- Updated dependencies [7a34209]
- Updated dependencies [3e0deea]
- Updated dependencies [aa5085c]
- Updated dependencies [b6ce883]
- Updated dependencies [b6ce883]
- Updated dependencies [d184763]
- Updated dependencies [4515002]
- Updated dependencies [820d4d2]
- Updated dependencies [7792f8b]
- Updated dependencies [98c0177]
- Updated dependencies [6d48afe]
- Updated dependencies [6683a46]
- Updated dependencies [ae8141d]
- Updated dependencies [5edd38d]
- Updated dependencies [9b42150]
- Updated dependencies [0cc47b8]
- Updated dependencies [9e475ec]
- Updated dependencies [fe5a2c5]
- Updated dependencies [49dfd8c]
- Updated dependencies [4ba0aa3]
- Updated dependencies [a230498]
- Updated dependencies [d905ebb]
- Updated dependencies [709ab1e]
- Updated dependencies [fe806c0]
- Updated dependencies [538c0f7]
- Updated dependencies [8e66971]
- Updated dependencies [565913d]
- Updated dependencies [30d9837]
- Updated dependencies [a306c70]
  - @titan-design/code-graph@0.19.0
  - @titan-design/registry@0.6.0
  - @titan-design/rpc-protocol@0.4.0

## 0.3.4

### Patch Changes

- Updated dependencies [178ad42]
- Updated dependencies [54b6d69]
- Updated dependencies [c33b063]
- Updated dependencies [a8be5f4]
- Updated dependencies [b5d304f]
- Updated dependencies [7a3800a]
- Updated dependencies [5716d14]
- Updated dependencies [d084831]
- Updated dependencies [03a8d23]
- Updated dependencies [5cd4f1b]
- Updated dependencies [adaf424]
  - @titan-design/code-graph@0.18.0
  - @titan-design/registry@0.5.0

## 0.3.3

### Patch Changes

- Updated dependencies [334b3d3]
  - @titan-design/code-graph@0.17.0

## 0.3.2

### Patch Changes

- Updated dependencies [8030b8e]
- Updated dependencies [9fb51e0]
  - @titan-design/code-graph@0.16.0

## 0.3.1

### Patch Changes

- Updated dependencies [caca1a4]
- Updated dependencies [1893149]
  - @titan-design/code-graph@0.15.1
  - @titan-design/registry@0.4.0

## 0.3.0

### Minor Changes

- 224485e: Export the reason vocabularies as const tuples: `EXCERPT_MISSING` (with `ExcerptMissing`, which now types `SourceRead.unavailable`) and `MISSING_REASONS` (which types `Missing`). Export `FindingSort`, the `findings.list` sort enum, and `SYNTHESIZED_KINDS` with `isStoredKind`, so a consumer can tell which nodes `node.neighbors` accepts. codewatch derives its sort keys and its stored-kind check from these instead of restating them.

### Patch Changes

- 25ac9ce: `excessOf` and a finding's `status` now use code-graph's `violationExcess` and `compareExcess`
  instead of a local copy of the same rule, so they return the same outputs as before.
  `changes.get` and `paths.impact` now pass each finding's rule type and threshold to
  code-graph's bucketing. A `metric-min` finding whose value falls is now counted as worsened,
  not improved, which matches the status `findings.list` already gave it.
- f4b785f: Add a `no-import-cycles` check rule to code-graph. It reports each strongly connected component of the file import graph once, with its sorted member files in the new `members` field, and leaves type-only imports out unless `includeTypeOnly: true`. Against a baseline, a cycle inside one known cycle carries over and a cycle that gains a file is new. The TypeScript extractor now marks type-only import and re-export edges with `attrs.typeOnly`, and `INDEX_VERSION` moves to 0.25.0 so no snapshot without that mark is reused. code-read describes the new rule in plain language.
- Updated dependencies [ea8ce65]
- Updated dependencies [648d9af]
- Updated dependencies [640a020]
- Updated dependencies [1f1600b]
- Updated dependencies [25ac9ce]
- Updated dependencies [0bd5cd7]
- Updated dependencies [8f05c8d]
- Updated dependencies [c8e978e]
- Updated dependencies [f42e765]
- Updated dependencies [e54ada8]
- Updated dependencies [ba007f1]
- Updated dependencies [53460b5]
- Updated dependencies [9228402]
- Updated dependencies [04561ad]
- Updated dependencies [1f1ca13]
- Updated dependencies [20af8a3]
- Updated dependencies [9fcd1b3]
- Updated dependencies [175c7a9]
- Updated dependencies [cbe3679]
- Updated dependencies [2159a49]
- Updated dependencies [f4b785f]
- Updated dependencies [45f05b1]
- Updated dependencies [6ecc31d]
- Updated dependencies [3428e45]
- Updated dependencies [388d791]
- Updated dependencies [c043041]
- Updated dependencies [ff6ff86]
- Updated dependencies [37c2689]
- Updated dependencies [3c5b114]
  - @titan-design/code-graph@0.15.0
  - @titan-design/registry@0.3.3
  - @titan-design/rpc-protocol@0.3.0

## 0.2.1

### Patch Changes

- 58813f1: `finding.get` on a whole-node finding whose node is a symbol, such as a function-length
  metric finding, now returns the symbol's span as `finding.range` and excerpts and
  highlights those lines with `context_lines` either side, instead of the first 80 lines of
  the declaring file.
- 14c4299: Fill the new `loc` field on symbol-grain hotspot rows from `symbol_loc`, so `code-read` keeps typechecking against `@titan-design/code-graph` rows that now carry `loc`.
- Updated dependencies [14c4299]
- Updated dependencies [2c0fff9]
  - @titan-design/code-graph@0.14.0

## 0.2.0

### Minor Changes

- 1743211: Add the `changes.get` command (contract 0.1.5): against a required `baseline`, the files that crossed the hotspot `cutoff`, files the baseline does not hold, findings new, worsened, improved, and resolved, new co-change coupling (reported `measured: false` until pairs are stored), and regressions, files whose score rose that carry an open finding. Across index versions it returns `comparable: false` and empty lists. It reuses code-graph's `computeReportDrift` and `bucketViolations` through `@titan-design/code-graph/analysis`, so the live handler and the static resolver return the same result.
- b4f9472: Add the `hotspots.list` command (contract 0.1.3): files or symbols ranked by hotspot score over a churn window, with a caller-supplied cutoff, offset paging, and new or worsened marks against a baseline. Both grains reuse code-graph's report derivations through `@titan-design/code-graph/analysis`, so the live handler and the static resolver return the same rows.
- 689c518: Add optional `lenses` to `node.get` (contract 0.1.6, additive). `exports` lists a file's declared symbols with utilization, consumer count, and own cognitive complexity; `score` breaks the hotspot score at the node's grain into churn, complexity, recency, and utilization, with its rank, for a `window`; `centrality` gives every file in the reading order a PageRank score and a rank; `coupling` reports co-changed partners as `measured: false` until pairs are stored; `tests` lists path-linked tests beside the indexer's `linked_test_count`. A call with no lenses returns the same result as before. The reading order in `overview.get` and the centrality lens share one ranking.
- 7682bd6: Add the `overview.get` command (contract 0.1.4): KPIs, named attention signals weighted and capped by caller-supplied weights, a reading order by PageRank centrality, and the top look-first files with their reasons. An optional `combined` number is secondary to the signals. It reuses code-graph's derivations through `@titan-design/code-graph/analysis`, so the live handler and the static resolver return the same result.
- d7fa488: Add the `packages.stats` command (contract 0.1.8): code-graph's `computePartitionQuality` over a snapshot's package roots, either the `packages` given or every root the product's `layered-deps` rules declare. Per package it returns the file count, internal, outgoing, and incoming edges, cohesion, instability, abstractness, the instability band, and flags, plus its declared tier as `layer`, or `layer: { status: "undeclared" }` for a root no tier names. It also returns the package-to-package edges, the snapshot's modularity, and the count of files under no root. A `ModelRule` now carries a `layered-deps` rule's `layers`; `finding.get` still returns the rule without them. The live handler and the static resolver return the same result.
- 3a2dfcc: Add the `paths.impact` command (contract 0.1.7): given repo-relative `paths` and an optional `baseline`, each file's hotspot complexity, its score and rank as `hotspots.list` ranks it at `window`, and its open findings, plus a rollup. With a comparable baseline each row gets a score, complexity, and findings delta, findings bucketed by code-graph's `bucketViolations` as `changes.get` buckets them; without one `delta` is absent, and across index versions it is null. A path the snapshot holds no file for answers a `not-indexed` row and one outside the repo an `outside-repo` row, never an error; a leading `./` is dropped and absolute paths are read under the optional `root`. The live handler and the static resolver return the same result.

### Patch Changes

- 425a4b8: `paths.impact` counts the resolved findings of a deleted file in the rollup delta, and rejects a `root` above the index's repo root instead of reading paths against it.
- 6fd00e8: Doc comment and test only: correct the `scoredRows` comment and build the `changes.get` static side through `loadReadModel`, with a destination-keyed finding.
- Updated dependencies [b4f9472]
- Updated dependencies [689c518]
- Updated dependencies [1743211]
- Updated dependencies [445c85c]
- Updated dependencies [4722ea7]
- Updated dependencies [9327cb0]
- Updated dependencies [ab1b1c0]
- Updated dependencies [4c8013a]
- Updated dependencies [f8f49ee]
- Updated dependencies [7682bd6]
- Updated dependencies [1dc1a3b]
- Updated dependencies [3a2dfcc]
- Updated dependencies [c32abb7]
- Updated dependencies [c0420d2]
- Updated dependencies [887982d]
- Updated dependencies [d7fa488]
- Updated dependencies [c65fce1]
- Updated dependencies [326a235]
- Updated dependencies [402654f]
- Updated dependencies [bece4b2]
- Updated dependencies [1d1b6fa]
- Updated dependencies [add80d0]
- Updated dependencies [f38088f]
- Updated dependencies [2b1f4d3]
- Updated dependencies [1805bce]
- Updated dependencies [e6dd995]
- Updated dependencies [4662078]
  - @titan-design/code-graph@0.13.0

## 0.1.10

### Patch Changes

- Updated dependencies [5958e6e]
- Updated dependencies [92243d7]
- Updated dependencies [817f812]
- Updated dependencies [2f09c61]
- Updated dependencies [4f04f9b]
- Updated dependencies [ae94ba0]
- Updated dependencies [a009537]
  - @titan-design/code-graph@0.12.0

## 0.1.9

### Patch Changes

- Updated dependencies [f2aad0f]
- Updated dependencies [8939d45]
- Updated dependencies [b2abe3d]
- Updated dependencies [47a0996]
  - @titan-design/code-graph@0.11.0

## 0.1.8

### Patch Changes

- Updated dependencies [abcc9be]
  - @titan-design/code-graph@0.10.0

## 0.1.7

### Patch Changes

- Updated dependencies [dede06c]
- Updated dependencies [483f058]
  - @titan-design/rpc-protocol@0.2.0
  - @titan-design/code-graph@0.9.1
  - @titan-design/registry@0.3.1

## 0.1.6

### Patch Changes

- Updated dependencies [e44fc41]
  - @titan-design/code-graph@0.9.0

## 0.1.5

### Patch Changes

- Updated dependencies [3871f36]
- Updated dependencies [5cdc896]
  - @titan-design/code-graph@0.8.0

## 0.1.4

### Patch Changes

- 6623be9: Add Tier C audit detectors to code-graph (TP-322). Per symbol, for TypeScript and Python: `symbol_comment_lines`, `symbol_docstring_lines`, `symbol_body_lines`, `symbol_comment_ratio`, `symbol_narrating_comments` and `symbol_pass_through`. Per file: `except_count`, `except_density` (new unit `per100loc`) and `swallowed_except`. Add the `metric-outlier` check rule, which flags nodes of one kind strictly above a percentile of a metric over that kind in the snapshot, once `minSample` nodes (default 20) carry it. `INDEX_VERSION` moves to 0.17.0, so the first index after upgrading is a full one. code-read describes the new rule in a finding's `why`.
- Updated dependencies [6623be9]
  - @titan-design/code-graph@0.7.0

## 0.1.3

### Patch Changes

- Updated dependencies [90831ef]
  - @titan-design/code-graph@0.6.0

## 0.1.2

### Patch Changes

- Updated dependencies [1963d4e]
  - @titan-design/code-graph@0.5.0

## 0.1.1

### Patch Changes

- Updated dependencies [705426a]
  - @titan-design/code-graph@0.4.0

## 0.1.0

### Minor Changes

- 62bbaeb: New package: a versioned read API over code-graph snapshots (TP-184). The browser-safe `./query` subpath holds the contract (`CONTRACT`, `CODE_READ_API_VERSION` 0.1.0, zod schemas), `ReadModel` with `buildReadModel`, the `ReadSource` seam, one pure query function per command, and `createQueryResolver` for static datasets. The root adds `loadReadModel`, `createLiveSource` (SQLite with an LRU of three snapshot models), and `registerCodeReadCommands`. First commands: `api.describe` and `snapshot.list`.
- 3816475: Add `hierarchy.get`, `node.get`, and `node.resolve` (TP-185); the contract moves from 0.1.0 to 0.1.1, an additive change. The repo, directory, and class levels are synthesized at read time from file paths, qualified symbol names, and spans, because code-graph stores none of them. Directory values roll up by each metric's catalogue rule. A metric whose rule is `none`, such as most git-history counts, returns `null` for a directory with `missing: "no-rollup"` rather than a sum (directory-level history is TP-233). `node.get` adds percentile among same-kind nodes, sibling median and rank, and a delta against an optional baseline. `node.resolve` ports codewatch's search cascade and span containment. `AGENT_COMMANDS` names the commands the design puts on MCP.
- c893e50: Add `findings.list`, `finding.get`, and `node.neighbors` (TP-186); the contract moves from 0.1.1 to 0.1.2, an additive change, and the five earlier commands are byte-unchanged in `contract.lock.json`. Findings are the product's check-rule violations, derived when a snapshot loads by code-graph's own rule engine (`snapshotViolations`) and labelled `provenance: "derived"`. A finding's id is code-graph's `violationKey`. `findings.list` filters by scope, rule, severity, tool, provenance, node kind, and baseline status. It sorts by a documented total order, pages by offset (default 20 rows), and counts facets that sum to `total`. `finding.get` adds the rule's text, the measured value against its peers, related findings, and an excerpt of the flagged lines plus 5 lines of context. The live source reads the excerpt from the working tree under the new `repoRoot` dependency, only when the file still matches the snapshot. `node.neighbors` pages a stored node's inbound and outbound edges by weight with each neighbour's metric values. All three join `AGENT_COMMANDS`. `ReadModel` gains `findings` and `rules`, `ReadSource` gains an optional `readSource`, and `SnapshotStore` now includes `listFingerprints`. A derived finding disappears when its rule or threshold changes.

### Patch Changes

- Updated dependencies [ee43933]
- Updated dependencies [cb3b7e2]
- Updated dependencies [cb3b7e2]
- Updated dependencies [e3128f0]
- Updated dependencies [c893e50]
- Updated dependencies [d4b563f]
- Updated dependencies [64ffc43]
  - @titan-design/code-graph@0.3.0
  - @titan-design/registry@0.3.0
  - @titan-design/rpc-protocol@0.1.0
