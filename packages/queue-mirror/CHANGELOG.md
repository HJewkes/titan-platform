# @titan-design/queue-mirror

## 0.4.8

### Patch Changes

- 3d19ff3: Stop exporting symbols used only inside their own file; no public API change.
- Updated dependencies [beff4cb]
- Updated dependencies [67dd3fc]
- Updated dependencies [c55981b]
- Updated dependencies [a87852f]
- Updated dependencies [6e78e9d]
- Updated dependencies [3d19ff3]
  - @titan-design/store-sqlite@0.6.0
  - @titan-design/hitl@0.10.2
  - @titan-design/matrix-bus@0.2.3

## 0.4.7

### Patch Changes

- 98f29bd: Share one abort-aware `waitFor` helper between `MemoryQueueSource` and `FakeHub`.
- 70688c5: Clears the package's typed-lint baseline: SQLite rows and events are now narrowed at runtime instead of cast. A malformed stored row or an item missing at resolution time now throws a descriptive error.
- 9b42150: Use the shared `isRecord`, `isObjectLike` and `errorCode` from `@titan-design/rpc-protocol/narrow` in place of local copies. Behaviour is unchanged.
- Updated dependencies [b3f677b]
- Updated dependencies [13f4ff8]
- Updated dependencies [84d962e]
- Updated dependencies [6c2df6a]
- Updated dependencies [c58d555]
- Updated dependencies [6c3c967]
- Updated dependencies [85333de]
- Updated dependencies [7071810]
- Updated dependencies [5edd38d]
- Updated dependencies [9b42150]
- Updated dependencies [c1f9297]
- Updated dependencies [1a1dd79]
- Updated dependencies [1b0c46a]
  - @titan-design/hitl@0.10.0
  - @titan-design/store-sqlite@0.5.0
  - @titan-design/matrix-bus@0.2.2
  - @titan-design/rpc-protocol@0.4.0

## 0.4.6

### Patch Changes

- Updated dependencies [abadd64]
- Updated dependencies [ef109f3]
  - @titan-design/hitl@0.9.0

## 0.4.5

### Patch Changes

- Updated dependencies [69db518]
- Updated dependencies [cff7a11]
- Updated dependencies [bc96ab3]
- Updated dependencies [25b75c6]
- Updated dependencies [1f7de27]
  - @titan-design/hitl@0.8.0
  - @titan-design/matrix-bus@0.2.1
  - @titan-design/store-sqlite@0.4.0

## 0.4.4

### Patch Changes

- Updated dependencies [f2e4abf]
  - @titan-design/hitl@0.7.0

## 0.4.3

### Patch Changes

- Updated dependencies [ea96b66]
- Updated dependencies [f886302]
- Updated dependencies [7fb6a9b]
  - @titan-design/store-sqlite@0.3.3
  - @titan-design/hitl@0.6.0

## 0.4.2

### Patch Changes

- 3db6e9d: Follow `prev_batch` backwards when a sync batch is `limited`, so events dropped in a gappy sync are applied oldest-first before the batch. Paging stops at the first already-applied event, the end of history or 10 pages, and logs a `backfill gap` warning when the cap is hit.
- Updated dependencies [775af4a]
- Updated dependencies [117c3ae]
- Updated dependencies [3a4d4ed]
  - @titan-design/hitl@0.5.0
  - @titan-design/store-sqlite@0.3.2

## 0.4.1

### Patch Changes

- Updated dependencies [9bef02d]
- Updated dependencies [9ac05b5]
- Updated dependencies [9c0aa55]
- Updated dependencies [8b0e7ed]
- Updated dependencies [50a7550]
  - @titan-design/hitl@0.4.0

## 0.4.0

### Minor Changes

- bd6265d: `VerdictInput` gains `sender`, the Matrix user who sent the resolving event. The hitl source now passes a resolver to `store.resolve`: by default `{ class: "owner-remote", id: sender, channel: "matrix", confirmEvent: resolutionEventId }`, replaceable with the new `resolverOf` option. A `GateResolverRefused` maps to `rejected`, so the item stays open and is marked refused. `GateAuthorizeInvalid` and `GateStoreSchemaOutdated` are rethrown as configuration faults. Code that calls `QueueSource.resolve` directly must now pass `sender`.

### Patch Changes

- Updated dependencies [629cdd9]
  - @titan-design/hitl@0.3.0

## 0.3.1

### Patch Changes

- Updated dependencies [9bc4dce]
  - @titan-design/matrix-bus@0.2.0

## 0.3.0

### Minor Changes

- ee3806a: Add a `resync` SourceEvent that re-runs open() reconciliation and commits its cursor, and edit a phone item `refused: <detail>` when the source rejects a verdict, leaving it open. Document that `QueueSource.tail` must connect eagerly.

## 0.2.0

### Minor Changes

- 8fe044d: `runMirror` and `createMirror` project a `QueueSource` into the `#queue` room: each item is posted once under a deterministic txnId, the source cursor and /sync token are committed only after handling, owner reactions and replies to open approvable items resolve through the source, redacted or truncated items refuse phone verdicts, and every close (source, phone verdict or expiry) edits the item with `m.replace`. The `/hitl` subpath adds `hitlQueueSource`, which mirrors a hitl `GateStore`'s pending gates as approvals or questions and resolves or cancels them from the owner's verdict.
- e3ce048: Adds `@titan-design/queue-mirror/sqlite`: `SqliteMirrorState`, a durable `MirrorState` over `@titan-design/store-sqlite` whose `commit` runs in one transaction, plus `mirrorMigration` for products that own their own migration list.

## 0.1.0

### Minor Changes

- ed825dd: New package (TP-316): the `QueueSource` and `MirrorState` ports, `MemoryQueueSource` and `MemoryMirrorState` for tests, `redactPreview` (section 10 decision 3: bearer and basic auth, `token=`, `key=`, `password=`, and 32-plus hex or base64 runs, except a run of exactly 40 hex characters, which is a git commit SHA), and `toItemInput`, which redacts an item and then fits its encoded content under 60,000 bytes, marking it redacted or truncated.

### Patch Changes

- Updated dependencies [52265d6]
  - @titan-design/matrix-bus@0.1.0
