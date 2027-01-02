# @titan-design/memory

## 0.4.0

### Minor Changes

- 5911f78: `Provenance` now accepts `{ noteRef }` (`note:<slug>/<file>.md`) as well as `{ sessionRef, byteOffset? }`. The store persists and reloads both shapes, and `curate()` rejects a malformed note ref.
- c765d3b: `curate` now lists rules that differ only by a `with`, `without`, `unless`, `before` or `after` qualifier in `conflicts`. `restates` and `findRestated` no longer treat rules that differ by `before` or `after` as the same rule.
- 84a7cc0: `proposeDestination` now proposes `reference:<project>` for groups made only of reference facts and `config` for groups naming a setting, permission, hook or environment variable. Both rules run before the CLAUDE.md rules, so fewer groups grow a CLAUDE.md.
- d0d858f: `curate` no longer folds a rule into a near-duplicate that adds or drops a prohibition, `with`, `without` or `unless`: "Never X without Y" used to reinforce "Never X with Y". A curly-apostrophe "don’t" now counts as a prohibition. The rules are exported as `NEAR_DUP_THRESHOLD`, `restates`, `findRestated` and `matchesBlockedPattern`.
- 0910060: Send the reflector only the playbook bullets that match the session diary, best match first and capped by the new `maxBullets` option (default 40), instead of the whole playbook on every iteration.

### Patch Changes

- 3d19ff3: Stop exporting symbols used only inside their own file; no public API change.
- Updated dependencies [beff4cb]
- Updated dependencies [cffaab7]
- Updated dependencies [e93951d]
- Updated dependencies [b33b361]
- Updated dependencies [144f696]
- Updated dependencies [67dd3fc]
- Updated dependencies [c55981b]
- Updated dependencies [a87852f]
- Updated dependencies [6e78e9d]
- Updated dependencies [3d19ff3]
- Updated dependencies [3fec5b7]
- Updated dependencies [91c1e47]
  - @titan-design/store-sqlite@0.6.0
  - @titan-design/retrieval@0.5.0

## 0.3.1

### Patch Changes

- 76028d9: The playbook store now skips bullet and feedback rows whose ref is not a `memory:` ref instead of reading them as bullets.
- 98f29bd: Derive bullet ids in the store through `parseRef` instead of slicing the `memory:` prefix by length.
- 6a76161: `PlaybookStore.supersededBy` now skips supersedes edges whose target ref is not a memory ref, so a foreign-kind edge reads as absent instead of returning its id as a bullet id.
- 02ed42b: Narrow stored bullet attrs with a zod schema and type the feedback queries instead of casting.
- Updated dependencies [42551ba]
- Updated dependencies [42b6a21]
- Updated dependencies [c58d555]
- Updated dependencies [6c3c967]
- Updated dependencies [d279098]
- Updated dependencies [f996bb9]
- Updated dependencies [c2bfa21]
- Updated dependencies [a8bdbd2]
- Updated dependencies [98a2861]
- Updated dependencies [aef50d8]
- Updated dependencies [c1f9297]
  - @titan-design/retrieval@0.4.0
  - @titan-design/store-sqlite@0.5.0
  - @titan-design/embed@0.2.1

## 0.3.0

### Minor Changes

- 6881274: `groupFacts` now uses average linkage over smoothed TF-IDF cosine with a 25-fact cap, instead of single-link Jaccard, and exports its defaults as `DEFAULT_GROUP_THRESHOLD` (0.03) and `MAX_GROUP_SIZE` (25). `GroupOptions` gains `maxGroupSize`.

## 0.2.0

### Minor Changes

- df3e9c3: Add the auto-memory core: `parseMemoryFile` and `parseMemoryIndex` read Claude Code auto-memory fact files and `MEMORY.md` indexes, `dedupeFacts` merges exact and same-polarity near-duplicate facts across projects, `groupFacts` groups them by topic, and `proposeDestination` proposes where each group should live. All are pure and deterministic, with no filesystem or model access.

## 0.1.4

### Patch Changes

- Updated dependencies [5fe09ab]
- Updated dependencies [1f7de27]
  - @titan-design/retrieval@0.3.1
  - @titan-design/store-sqlite@0.4.0

## 0.1.3

### Patch Changes

- 87e5857: `curate` now counts at most one `helpful` and one `harmful` vote per bullet per batch, whatever the `reason`, and an `add` that folds into an existing bullet counts as that bullet's `helpful` vote. Extra votes land in `report.skipped`.
- Updated dependencies [ea96b66]
- Updated dependencies [f886302]
  - @titan-design/store-sqlite@0.3.3

## 0.1.2

### Patch Changes

- Updated dependencies [e204012]
- Updated dependencies [3fea2d3]
- Updated dependencies [3e6a4af]
- Updated dependencies [3fea2d3]
  - @titan-design/store-sqlite@0.3.0
  - @titan-design/embed@0.2.0
  - @titan-design/retrieval@0.3.0

## 0.1.1

### Patch Changes

- Updated dependencies [8153dd8]
- Updated dependencies [8153dd8]
  - @titan-design/retrieval@0.2.0
  - @titan-design/store-sqlite@0.2.0

## 0.1.0

### Minor Changes

- fed3a0c: New package: a decaying rule playbook on the store kit. Bullets as interval entities with
  `supersedes` edges, an append-only feedback log scored with cass-memory's decay and maturity
  math, a deterministic curator (dedup, blocked patterns, replace/merge, anti-pattern inversion,
  promotion/demotion), keyword-plus-vector recall with explicit degradation, cache_blob-backed
  embeddings, and a validated multi-iteration reflect loop with curator-stamped provenance.
