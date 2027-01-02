# @titan-design/store-sqlite

## 0.6.0

### Minor Changes

- beff4cb: `CacheBlobTable` gains `delete(namespace, model)`, which drops every row under that pair and returns the count, and `models(namespace)`, which lists the models holding rows there with their row counts (TP-220). code-graph's `embedSnapshot` result now carries `staleVectors`, the symbol vectors cached under another model identity, and the new `pruneStaleSymbolVectors(store, model)` deletes them, returning `{ deleted, models }`. `embedSnapshot` does not prune on its own.
- 67dd3fc: Record a hash of each migration's declared `definition` in `_migration` and throw `MigrationDriftError` (or warn, with `onDrift: "warn"`) when an applied migration's definition has changed. Rows without a hash are backfilled, never treated as drift.
- c55981b: Add `sqlMigration({ version, name, sql })`, a migration whose SQL is both what runs and its `definition`, and export `definitionHash` so a drift check can read the recorded hash.
- a87852f: Add an opt-in contentless trigram twin to the span FTS tables. `spanFtsTablesDdl({ trigram: true })` (or the `spanFtsTrigram` kit key) creates `<name>_tri`; `index(span, text, { trigram: true })` writes its row, `searchTrigram(expression, limit?, scope?)` finds substrings inside tokens, and `clearIndex`, `purgeOwner`, `purgeSource` and `orphanRatio` cover both tables. Default behaviour is unchanged.

### Patch Changes

- 6e78e9d: `SpanFtsTables` opened without the `trigram` option no longer reuses a span id still held by an existing trigram twin, so a later `searchTrigram` cannot match a new span on a purged span's text.

## 0.5.0

### Minor Changes

- c58d555: `SpanFtsTables` and `spanFtsTablesDdl` take `contentlessDelete`, which creates the FTS table with `contentless_delete=1` so purges remove FTS rows instead of stranding them. It needs SQLite 3.43 or later and throws a clear error on an older build. `purgeOwner` deletes FTS rows when the option is on, and the new `purgeSource(sourceId)` removes every span of one source. Default tables behave exactly as before.

### Patch Changes

- 6c3c967: Migration SQL now interpolates `MIGRATION_TABLE_NAME` everywhere (TP-1310), and `appliedVersions` reads through the same reader as the name check instead of repeating the create-and-query step.
- c1f9297: Type the prepared statements and parse JSON columns with a checked object reader instead of casts; a non-object `attrs` or `meta` column now throws.

## 0.4.0

### Minor Changes

- 1f7de27: `WatermarkTable.advance`, `rewind` and `markStatus` now return `boolean`: `true` when a row matched, `false` (with nothing written) for a source key that was never `ensure`d. They still do not throw. The docs now describe the entity table as current state with soft expiry rather than interval bi-temporal, and document `SpanFtsTables.search`'s `scope` argument and `SpanScope`.

## 0.3.3

### Patch Changes

- ea96b66: Run `EdgeTable.supersede` and `SpanFtsTables.index` each in one transaction, so a failed insert no longer leaves a retracted edge with no replacement or a span row with no FTS row.
- f886302: `SpanFtsTables.index` now re-inserts the FTS row of a span whose row `clearIndex` removed, so `clearIndex` followed by re-indexing every surviving span rebuilds the index instead of leaving it empty. session-graph documents why `resetIndex` still deletes the span table.

## 0.3.2

### Patch Changes

- 3a4d4ed: Build README example paths from `os.homedir()`; Node never expands a literal `~`.

## 0.3.1

### Patch Changes

- 825b8b2: Refuse a migration whose recorded name differs from the declared name.

  `runMigrations` now compares the `name` of an already-applied version against the
  name recorded in `_migration` and throws `MigrationIdentityError` when they differ,
  instead of silently treating the version as applied. A migration that declares no
  name, or one whose recorded name is null, is never compared.

## 0.3.0

### Minor Changes

- e204012: Add an opt-in forward-schema guard. `openDatabase(path, { schemaVersion })` and
  `assertSchemaVersion(db, knownVersion)` throw `SchemaTooNewError`, naming both versions,
  when a database is stamped past the highest migration the runtime knows, instead of
  proceeding into a schema that has already moved on.

## 0.2.1

### Patch Changes

- 11b94a2: Add bounded Codex execution, rollout discovery/decoding, and opt-in mixed-harness
  session ingestion with format-aware search excerpts and error readback. Preserve
  legacy Claude rows and references through additive conversation aliases. Prevent
  orphaned contentless FTS row IDs from leaking stale terms after source replacement.
  Recognize native shell missing-file diagnostics in error clustering.

## 0.2.0

### Minor Changes

- 8153dd8: `SpanFtsTables.search` accepts an optional `SpanScope`, so one span table holding several
  entity classes can be queried one class at a time.

  Ranking one pooled query over a mixed span table returns whichever class is largest and
  nothing else. Measured on active-work's graph: 92,713 transcript spans against 1,569 note
  spans, 59 to 1. A separate ranked list per class fixes it, and that needs a way to ask for
  one class.

  `ownerPrefix` and `fields` are both needed, not either. active-work keys both a mined
  transcript and a workspace session record under `session:`, separable only by field —
  `body` is the record, `prompt` and the `tool_*` fields are the transcript. A prefix-only
  filter would put 92,713 transcript spans into the records' list and look like it was
  working.

  `ownerPrefix` compiles to a half-open range rather than `LIKE` or `GLOB`, so the existing
  owner index applies and `note:` cannot bleed into `notebook:`. One prepared statement is
  cached per scope shape. Measured over 102,768 spans, a scoped query costs what an unscoped
  one costs: 3-10ms, worst case on the rarest class, because SQLite walks the match list to
  find its few hits.

  `limit` applies after the scope, so a scoped search returns its own top-N rather than
  whatever survives the filter out of a global top-N. Omitting `scope` is unchanged.

## 0.1.0

### Minor Changes

- aa5f694: Build the store kit: `openDatabase`, a transactional `_migration` runner, the `<kind>:<id>`
  ref grammar, and composable table factories with prepared helpers for interval bi-temporal
  edges and entities, snapshot-scoped entities, content-addressed cache blobs, contentless
  FTS5 spans, and per-source watermarks. `kitMigration` installs a selection as version 1.
