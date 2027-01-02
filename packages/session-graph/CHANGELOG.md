# @titan-design/session-graph

## 0.20.0

### Minor Changes

- bbe129b: Restore the `built_on` relation (pr --built_on--> branch). The `pr_create` event's command half now carries `headRef` and `base`, read from `gh pr create --head`/`-H` and `--base`/`-B`, or from the checked-out branch when no head is named and nothing in the command switches it; `RELATIONS.BUILT_ON` documents the relation. session-graph migration 16 stores the head, base and call time on `pr_create_observation`, and `reconcile` writes one live `built_on` edge per create whose result named a PR, with the base in `attrs` and a `builtOn` count. A failed create writes no edge. Rows indexed before migration 16 gain edges on the next rebuild.
- 9665eca: Materialize per-session cost in a `session_cost` table (migration 18). `rollupSessions` rewrites the rows for the sessions it rolls up, and for every session holding a copy of one of their requests. Purging a transcript or backfilling its audit facet does the same for the sessions it affects, and replacing the price table re-derives every row.
- 4eb5c07: session-graph now owns the drain ingest: `ingestDrain(graph, { limit })` clusters tool-result errors into recurring failure templates and returns a `DrainSummary`, `listTemplates(graph, limit)` reads them, and `DRAIN_TEMPLATE_MIGRATION` and `DRAIN_SCREENED_MIGRATION` carry the template, occurrence, clusterer_snapshot and drain_screened tables at versions 2000 and 2002. It adds a dependency on `@titan-design/cluster`. session-miner's `drain.ingest` and `drain.templates` commands become thin wrappers over them.
- f5c87b7: `session_origin` gains a nullable `execution_phase` column (migration 17, "origin execution phase"), and `ResolvedOrigin` carries `executionPhase`. A launcher's resolver sets it to the phase its execution ledger records for the session, so a session's outcome is queryable without reading the transcript.
- 209305e: Add `sessionsTouchingFiles` to session-graph (TP-5453 P11b-1). It lists the sessions with a live `touched`
  edge to any of the given repo-relative files since a time, newest first and capped. Each row has the
  session's cwd, title, the matching file refs and the initiatives its task edges name. `context.brief` in
  active-work uses it to add a recent-sessions section for the files an assignment names. The section covers
  the last 14 days, holds at most 4 lines and stays within 500 bytes. It lists a session only when the agent
  view shows its initiative, so sessions in owner-only initiatives, or in no initiative, never appear.
- b6ede10: Export `prepareSessionCostRollup` from session-graph. The active-work session miner uses it to write `session_cost` rows for sessions whose requests are restored from preserved rows after a full refresh.
- cfa99c8: A refresh or rebuild whose refresh lock is lost now stops before its next write. `refreshCorpus`, `indexTranscript`, `backfillFacets`, `rollupYielding`, `enrichTasks`, `enrichPrs` and `resolveOrigins` take an `AbortSignal` that ends the work with no further write, not even the rollup that follows a throwing yield. `indexTranscript` now commits a transcript's rows and its watermark in one transaction, so a pass stopped partway never counts the same bytes twice.
- 7acf411: `why <path>:<line>[-<end>]` runs `git blame -L` at HEAD and maps each commit to its PR (the squash subject's `(#n)`), the tasks behind it and the sessions that did the work, printing the rung that found each: `trailer`, `pr-subject`, `pr-task`, `refs`, `session-ran`. An `Agent-Session:` trailer is read first. Sessions and tasks in an initiative the caller may not see are counted in `hidden`, never named. session-graph exports the walk as `commitLineage` (TP-2771).

### Patch Changes

- eabd299: Treat prompts in a transcript with no `promptSource` and an `sdk-cli` entrypoint as headless sdk prompts, so older spawned-agent briefs stay out of prompt spans unless `indexSdkPrompts` is set. Lines that carry a `promptSource` keep their classification.
- 5e3af03: Derive the in-flight execution phases from `@titan-design/agent-protocol` instead of listing them again. No behaviour change.
- 56f2438: A session whose stored `execution_phase` is still in flight is no longer offered to the origin resolver once a resolution lands 30 days or more after its last activity, so a ledger row stuck in `recovery_required` stops being asked about on every pass. It is offered again if its transcript grows.
- b937077: Stop exporting file-local helpers that nothing imports (TP-5793).
- 3c56719: `syncPrices` no longer rewrites `price` or rebuilds `session_cost` when the stored table already equals the one passed in. `applyDelta` now writes `session_cost` in the same transaction as the `request` rows, so a pass stopped before its rollup leaves no stale cost.
- Updated dependencies [81668be]
- Updated dependencies [0de5073]
- Updated dependencies [beff4cb]
- Updated dependencies [bd68bea]
- Updated dependencies [f012a1b]
- Updated dependencies [bbe129b]
- Updated dependencies [5d0fbc4]
- Updated dependencies [0ca161b]
- Updated dependencies [20266a3]
- Updated dependencies [a56d49d]
- Updated dependencies [67dd3fc]
- Updated dependencies [c55981b]
- Updated dependencies [a87852f]
- Updated dependencies [6e78e9d]
- Updated dependencies [664b7b0]
- Updated dependencies [3f7a333]
- Updated dependencies [b937077]
- Updated dependencies [83ed2aa]
- Updated dependencies [d6e2083]
- Updated dependencies [ae5eb48]
- Updated dependencies [88a2e58]
- Updated dependencies [2b28874]
- Updated dependencies [7165390]
- Updated dependencies [4ab63eb]
- Updated dependencies [d458ecb]
- Updated dependencies [97c8e19]
- Updated dependencies [4d9dae4]
- Updated dependencies [d22146a]
- Updated dependencies [edd49e2]
  - @titan-design/agent-protocol@0.11.0
  - @titan-design/session-read@0.18.0
  - @titan-design/store-sqlite@0.6.0
  - @titan-design/cluster@0.3.1

## 0.19.0

### Minor Changes

- e8fbf15: `session_origin` gains eleven `route_*` text columns (mode, source, prior, reason, requested, wanted, workflow, table, facts, candidate, candidate wanted) and `ResolvedOrigin` gains the matching `route*` fields, so a spawn's routing decision can be joined to its outcome. Migration 15 adds them to an existing database.
- 8c67d72: Add `spawn-meta` to `TaskLinkSource`, linked at confidence 1, for task ids a spawn record carries directly.
- 49fa132: Full and `--full` index passes no longer hold the event loop for seconds (TP-4175). `refreshCorpus` and `indexTranscript` take a `yieldPoint`. With one, each transcript's delta is applied by the new `applyDeltaYielding` in bounded steps inside one transaction held open across the yields, so it still commits or rolls back whole. The rollup runs one session per transaction with a yield after each. Without a `yieldPoint`, nothing changes. session-analytics adds `staleEpisodeSessionsYielding`, which pages the backlog sweep by session and returns the same list as `staleEpisodeSessions`. active-work's full pass passes its `yieldPoint` to both. On a fixture of 500 transcripts, the longest synchronous chunk of a `--full` rebuild drops from 2380 ms to 141 ms.
- 59b27e3: session-graph exports `rollupYielding`, the session-by-session rollup with a yield after each that `refreshCorpus` runs when given a `yieldPoint` (TP-4261). active-work's delta pass and unfinished-turn sweep use it in place of their own copy.
- 1bc6431: Add the `@titan-design/agent-protocol/source-schema` subpath: `SessionSourceDescriptorSchema`, `SourceTextLocatorSchema` and `UsageMeasurementSchema`, loose zod schemas for stored source descriptors, text locators and usage measurements. Keys a newer writer added survive a parse; `lifecycle-schema` now reads usage through the same schema.

  `session-graph` parses its stored columns with them. `readIndexedText` returns null for a malformed stored descriptor or locator list instead of throwing or reading through it. `normalizedUsage` skips a usage row that does not parse and reports it through a new `warn` option (default `console.warn`), so the remaining rows still sum. `zod` is now a peer dependency of `session-graph`.

- 52673e6: `prsNeedingOutcome` returns `PrDue` rows (`PrKey` plus `band`, `state` and `checkedAt`), ordered by band
  (`unchecked`, `recheck`, `backfill`), then least recently checked, then `pr_ref`. `PrResolver` now receives
  `PrDue[]`, so a resolver can throttle without reading the `pr` table. New exported types `PrDue` and
  `PrOutcomeBand`.
- 78ae7d9: Stop writing tool spans, context blocks and unchanged state echoes by default (TP-880).

  session-read: `ReadOptions` gains `toolSpans` and `contextBlocks` (default true), passed to `LineReader` as an optional `EmitPolicy`. A fact from an echo line (`ai-title`, `custom-title`, `agent-name`, `mode`, `permission-mode`, `cost-state`) carries `state: { key, value }`; `atis-latch`, `bridge-session` and `last-prompt` emit no fact. `EXTRACT_VERSION` is 9.

  session-graph: `IndexOptions` gains `indexToolSpans` and `contextBlocks` (default false); `refreshCorpus` forwards `contextBlocks` to `backfillFacets`. Migration 14 replaces `session_state` with `echo_state`, keyed per transcript, and an echo fact is stored only when its value changed. `turn.thinking_ms` now counts the gap from a tool result past a skipped echo.

  session-miner and active-work keep storing tool spans and context blocks; active-work does so on both its full and delta passes.

### Patch Changes

- b672645: Type the prepared statements and read stored JSON columns through checked readers instead of casts.
- Updated dependencies [211db45]
- Updated dependencies [f896485]
- Updated dependencies [ed29ec2]
- Updated dependencies [1ac2768]
- Updated dependencies [5a67a0b]
- Updated dependencies [cfdfb64]
- Updated dependencies [ff6fb95]
- Updated dependencies [c58d555]
- Updated dependencies [6c3c967]
- Updated dependencies [7813c1f]
- Updated dependencies [6525ba7]
- Updated dependencies [f77d79d]
- Updated dependencies [9b42150]
- Updated dependencies [8436f35]
- Updated dependencies [9614680]
- Updated dependencies [cd8a1ce]
- Updated dependencies [c1f9297]
- Updated dependencies [646f4d7]
- Updated dependencies [5f2b39f]
- Updated dependencies [52dc7f3]
- Updated dependencies [d46cbce]
- Updated dependencies [ae64085]
- Updated dependencies [1bc6431]
- Updated dependencies [342c6ba]
- Updated dependencies [342c6ba]
- Updated dependencies [0100482]
- Updated dependencies [78ae7d9]
  - @titan-design/agent-protocol@0.10.0
  - @titan-design/session-read@0.17.0
  - @titan-design/store-sqlite@0.5.0
  - @titan-design/locator@0.2.2

## 0.18.0

### Minor Changes

- 9914239: Add explicit source-port normalized indexing and semantic readback while retaining the Codex compatibility entry, atomic staging and existing omitted-port behavior.

### Patch Changes

- Updated dependencies [9914239]
- Updated dependencies [9914239]
- Updated dependencies [9914239]
- Updated dependencies [9914239]
- Updated dependencies [9914239]
- Updated dependencies [9914239]
  - @titan-design/agent-protocol@0.9.0
  - @titan-design/session-read@0.16.1

## 0.17.1

### Patch Changes

- Updated dependencies [41fce70]
  - @titan-design/session-read@0.16.0

## 0.17.0

### Minor Changes

- 28df3a2: Price a long-prompt tier. `PriceInput` takes an optional `longPrompt` (`abovePromptTokens` plus the five rates), which `syncPrices` and `reconcilePrices` store in six new nullable `price` columns; `reconcilePrices` counts a changed tier as an update. Migration 13 (`PRICE_LONG_PROMPT_MIGRATION_NAME`) adds the columns and recreates `request_cost` so a request whose `context_tokens` is strictly above the threshold prices every component, output included, at the long rates. A row with no tier prices exactly as before.

### Patch Changes

- Updated dependencies [a79cffd]
- Updated dependencies [adfec4b]
- Updated dependencies [c2d805b]
- Updated dependencies [ba8f25e]
  - @titan-design/agent-protocol@0.8.0
  - @titan-design/session-read@0.15.0

## 0.16.2

### Patch Changes

- 7b9335c: session-read keeps an agent-chat channel tag's `broadcast="true"` attribute as `Inbound.broadcast` (false for a direct message, null without a channel tag) and bumps `EXTRACT_VERSION` to 8, so `backfillFacets` re-extracts stored inbound rows. session-graph adds `inbound.broadcast` in migration 12 and writes it. session-analytics wake episodes read the flag for the `broadcast` sender kind, so a direct message a forked session copied is no longer a broadcast; msg_id fan-out remains the fallback for rows extracted before version 8.
- Updated dependencies [7b9335c]
  - @titan-design/session-read@0.14.0

## 0.16.1

### Patch Changes

- Updated dependencies [ea3d34c]
  - @titan-design/agent-protocol@0.7.0
  - @titan-design/session-read@0.13.2

## 0.16.0

### Minor Changes

- aeedb5d: `session_origin` stores an experiment arm and follow-up counts: `ResolvedOrigin` gains `experimentId`, `experimentArm`, `predecessor` and `followupKinds`, written to new columns by the `origin experiment arm` migration (`ORIGIN_EXPERIMENT_MIGRATION_NAME`). An arm table for one experiment is one query over `session_origin`.

## 0.15.1

### Patch Changes

- Updated dependencies [7c73654]
  - @titan-design/session-read@0.13.0

## 0.15.0

### Minor Changes

- 3bf2ac3: Index transcripts mirrored from another host as children of the same session. session-read's `claudeTranscriptRoots` adds a root for each `<dir>/<account>/projects` named by `CLAUDE_TRANSCRIPT_MIRRORS` (`<host>=<dir>` entries), and `TranscriptRoot` and `DiscoveredTranscript` gain an optional `host`. When a session has facts in more than one transcript, session-graph's rollup recounts `turn_count`, `commit_count` and `push_count` without counting any copy twice. `purgeTranscript` on one copy keeps the shared session row, moves rows the other copy also holds to its lines, recounts the session and returns the ids it handed off, and the new `SIGNAL_COPY_RANK` export ranks the copies of a `session_signal` row. session-analytics episodes read each signal once.

### Patch Changes

- Updated dependencies [3bf2ac3]
  - @titan-design/session-read@0.12.0

## 0.14.0

### Minor Changes

- a5cfd4c: Add normalized readers: `hasNormalizedTables`, `countNormalizedSessions`, `countNormalizedEvents`, `normalizedSourcePath`, `normalizedConversationDetail` and `normalizedErrorFacts`. Every normalized reader, including `normalizedSessions` and `normalizedUsage`, now treats the tables as present only when both `normalized_event` and `normalized_source` exist. `normalizedConversationDetail` counts each turn's distinct tool calls in one grouped query.

### Patch Changes

- d31b4fe: Drop the unused `@titan-design/cluster` dependency. `applyAssets` now binds named parameters through the same binder as the audit apply path, so a boolean field in an asset row is coerced instead of throwing.
- e4700f5: Document migration 10, the `request_cost` model-id boundary, in the README and the reference page.
- 5b59475: `enrichTasks`, `enrichPrs` and `resolveOrigins` now soft-fail only the caller's resolver. A write error in the graph's own store propagates out of `refreshCorpus` instead of being reported as `failed: true`.
- f34ae27: `indexCodexSource` now quarantines a source only for bad file contents (a parse error or a `SessionIdentityError`) and rethrows store and programming errors, matching the Claude path, so a SQLite failure during the swap no longer records the source as quarantined.
- 1aed39d: session-read now exports `expandHome(file, homeDir?)`, which expands both a bare `~` and `~/…`; `toAbsolutePath` uses it, so a stored bare `~` path now resolves. session-graph drops its private copy and imports this one.
- 388d791: Review nits: code-graph gains `excludeRoles` barrel and fixture test cases and a virtual-source index test that fails on any direct filesystem read; the session-graph price-prefix doc now names the combined `-YYYYMMDD[..]` form.
- Updated dependencies [7345a13]
- Updated dependencies [f4b073d]
- Updated dependencies [f34ae27]
- Updated dependencies [495e6f8]
- Updated dependencies [74f9f51]
- Updated dependencies [a8faac4]
- Updated dependencies [1aed39d]
- Updated dependencies [1fd9652]
- Updated dependencies [deb35d0]
- Updated dependencies [295acf8]
- Updated dependencies [1f7de27]
- Updated dependencies [59ba612]
- Updated dependencies [ff6ff86]
- Updated dependencies [ff6ff86]
- Updated dependencies [c466784]
  - @titan-design/agent-protocol@0.6.0
  - @titan-design/session-read@0.11.0
  - @titan-design/store-sqlite@0.4.0

## 0.13.2

### Patch Changes

- Updated dependencies [6a2c0f8]
  - @titan-design/session-read@0.10.0

## 0.13.1

### Patch Changes

- f886302: `SpanFtsTables.index` now re-inserts the FTS row of a span whose row `clearIndex` removed, so `clearIndex` followed by re-indexing every surviving span rebuilds the index instead of leaving it empty. session-graph documents why `resetIndex` still deletes the span table.
- 790f304: Correct the docs that called the schema safe to drop and re-derive: migrations must preserve `fact` and `session` rows, and several tables are not derived from transcripts.
- Updated dependencies [18e081a]
- Updated dependencies [1b83b86]
- Updated dependencies [ea96b66]
- Updated dependencies [218cbac]
- Updated dependencies [f886302]
- Updated dependencies [fe76ae0]
- Updated dependencies [411b4f0]
- Updated dependencies [d10a591]
  - @titan-design/session-read@0.9.0
  - @titan-design/cluster@0.1.3
  - @titan-design/store-sqlite@0.3.3
  - @titan-design/agent-protocol@0.5.0

## 0.13.0

### Minor Changes

- c67ee7a: Migration 9 stops storing bulk classes. A graph no longer has an `artifact` table, and the `normalized_*` tables exist only when `openSessionGraph` is given `normalized: true` (they are dropped only while empty, so a graph that holds rows keeps them). This changes the default: callers that read or write the Codex path must pass `normalized: true`. `resetIndex` clears only the tables that exist, `markMissing` no longer reads `normalized_source` when it is absent, and `refreshCorpus` accepts `present` source keys that count as existing without being visited. Adds `session_state`, `ensureNormalizedSchema` and `derivedTables`.
- b7a44ca: Migration 10 recreates the `request_cost` view so a price row matches only at a model-id boundary: the model equals the prefix, or the prefix is followed by `[..]` or by `-YYYYMMDD` with an optional `[..]`. This is the rule session-analytics `findPrice` already applies. An unlisted `claude-opus-5-9` now reads `priced = 0` and shows under the cost report's `unpricedModels`, instead of being billed at the `claude-opus-5` rate.

### Patch Changes

- ed058da: `refreshCorpus` expands a leading `~/` (or a bare `~`) in a stored source key before checking whether the file still exists, so transcripts keyed under the home directory no longer flip to missing. A new `homeDir` option overrides the OS home directory.
- 3a4d4ed: Build README example paths from `os.homedir()`; Node never expands a literal `~`.
- 30e1fdf: Expand a leading `~/` in a legacy source key before `readIndexedText` reads its spans; the new optional `homeDir` option defaults to the real home directory.
- Updated dependencies [3a4d4ed]
  - @titan-design/store-sqlite@0.3.2

## 0.12.1

### Patch Changes

- Updated dependencies [fe11f1b]
  - @titan-design/agent-protocol@0.4.0
  - @titan-design/session-read@0.8.1

## 0.12.0

### Minor Changes

- 394bfae: `reconcilePrices` upserts a price table into a graph without deleting other rows: it adds missing models, updates changed rates and stamps the table version. `titan-miner` calls it with session-analytics' `PRICE_TABLE` whenever it opens the graph, so `titan-miner refresh` fixes a graph that still prices `claude-opus-5-5` at Opus 5 rates.
- 0a9d26c: `openSessionGraph(path, { readonly: true })` opens a graph another process owns without migrating it, and throws `SessionGraphNotMigratedError` when it lacks a session-graph migration. The session miner reads such a graph with `--graph <file>` (`TITAN_MINER_GRAPH`), and its own migrations move from 1000-1002 to 2000-2002 so they no longer collide with active-work's band at 1001. A miner database migrated at the old numbers re-applies the new ones idempotently.

### Patch Changes

- Updated dependencies [88bf9f7]
- Updated dependencies [c583709]
- Updated dependencies [f3f843d]
  - @titan-design/session-read@0.8.0

## 0.11.0

### Minor Changes

- 661244b: Prompt spans no longer index injected context (TP-108). A user line that session-read classifies as not typed by a human (hook and bootstrap output, peer channel messages, task notifications, compaction summaries) indexes no prompt span. A line whose `promptSource` is `sdk` (spawned agents, and `claude -p` runs) indexes no prompt span unless the caller passes `indexSdkPrompts: true`. Typed prompts lose system reminders, channel and hook blocks, command framing and output echoes when those blocks sit on their own lines, and framed agent-chat spawn briefs are dropped whole. `readIndexedText` strips prompt excerpts the same way. `stripInjected`, `isInjectedCause` and `isUntypedPrompt` are exported. Structural rows are unchanged; run `resetIndex` to rebuild an existing index under the new rule.

### Patch Changes

- Updated dependencies [661244b]
- Updated dependencies [0bf3f20]
  - @titan-design/session-read@0.7.0

## 0.10.0

### Minor Changes

- 5c53f2e: Store and project the task a spawn record assigned. `ResolvedOrigin` gains optional `taskIds` and `taskSource` (typed `TaskLinkSource`). Migration 7, `origin task link` (exported as `ORIGIN_TASK_LINK_MIGRATION_NAME`), adds the matching `session_origin` columns and changes no existing row. `sessionsNeedingOrigin` now also offers a row whose `task_source` is null. A resolver that sets `taskIds` always stores a source, or `none` (`NO_TASK_LINK`) when it found no id, so the row is not offered again. The origin upsert now updates only the columns it names instead of replacing the row. A resolver that omits `taskIds` leaves a stored task link as it was; a task-aware resolver should return an entry for every session it examined, with empty `taskIds` when nothing links, or the session is offered again. Each linked id projects a `task` row and a `ran` edge with `attrs.via = "origin"`; a re-resolution that drops an id expires only that origin-made edge. A transcript that asserts a `ran` edge the origin made first supersedes it without `via`, so origin expiry never removes a transcript's claim.
- c7d5b1a: Count review rounds over agent-chat verdicts and forge reviews under one rule. `ResolvedPr` gains optional `reviews` (`ResolvedReview`), which replace the PR's forge rows in `pr_review`; `review_rounds_gh` is then counted by the rule against the sent or stored commit times. New `projectReviewRounds` (run by `refreshCorpus` after `enrichPrs`) resolves each chat verdict's `pr_ref` by exact repo, repo hint, the sender's family links, then the sender's working directory repo, and writes `review_rounds_chat` and `review_rounds`. A changes-requested review counts when a later commit answered it, once per head across reviewers and surfaces; an approval never counts. Chat verdicts count only from senders whose profile passes the new `isReviewerProfile` refresh option (default `reviewer` or `*-reviewer`). `RefreshSummary` gains `reviews: { resolved, unresolved, invalidTimes }`. A review whose time does not parse is ignored; a PR with any unparseable commit time is treated as having unknown commit times. Chat row keys now take their ordinal from the `review_verdict` event; an event from an older session-read with no ordinal takes the next index its tool use has not used in that call. With a count-only resolver, `review_rounds` is an upper bound. Also exports `countRounds`, which returns null when a commit time does not parse.
- 26f97c0: Store review verdicts parsed from agent-chat messages. Migration 8, `review verdicts` (exported as `REVIEW_VERDICT_MIGRATION_NAME`), adds the `pr_review` table (`REVIEW_TABLE`, `REVIEW_DDL`) and the `pr` columns `review_rounds_gh`, `review_rounds_chat` and `commit_times`; it copies `review_rounds` into `review_rounds_gh` and re-queues every PR for the outcome resolver once. `applyDelta` writes one chat row per `review_verdict` event, keyed `chat:<tool_use_id>:<n>`, holding only parsed fields; `purgeTranscript` and `resetIndex` clear them. `ResolvedPr` gains optional `commitTimes`, stored as a JSON array; an omitted field leaves the stored value. `prsNeedingOutcome` also offers a merged PR whose `commit_times` is null, ordered after never-checked and open PRs. A resolver's `reviewRounds` now also sets `review_rounds_gh`.

### Patch Changes

- Updated dependencies [b8a5614]
- Updated dependencies [15eaffa]
- Updated dependencies [2983591]
- Updated dependencies [b1e1c70]
- Updated dependencies [d019c72]
- Updated dependencies [c7d5b1a]
- Updated dependencies [d0ce38a]
- Updated dependencies [d0ce38a]
  - @titan-design/agent-protocol@0.3.0
  - @titan-design/session-read@0.6.0

## 0.9.1

### Patch Changes

- Updated dependencies [ca56251]
- Updated dependencies [18527b6]
- Updated dependencies [3f935f3]
- Updated dependencies [4761f82]
  - @titan-design/agent-protocol@0.2.0
  - @titan-design/session-read@0.5.1

## 0.9.0

### Minor Changes

- 5b4f9de: Add `start_transcript_id`/`end_transcript_id` to the `episode` table (migration 6, "episode transcript ids") and thread `transcript_id` through `session-analytics`'s episode input so a session resumed across two transcripts still segments in time order instead of falling back to byte offsets that reset with the new file.

## 0.8.1

### Patch Changes

- 6cfbe00: `RECONCILE_PR_MERGES` no longer overwrites `merged_at` once a PR's outcome has been forge-checked (TP-310); a transcript sighting time can no longer clobber a forge-accurate merge time on a later rollup pass.

## 0.8.0

### Minor Changes

- 527b81e: Add a `resolvePrs` option to `refreshCorpus` that fills PR state, merged_at, closed_at and review_rounds from a caller's forge after reconcile, never downgrading a merged PR. `ResolvedTask` gains `estimate`, stored in `task.estimate`. Add `replaceEpisodes`, the writer of the `episode` table, which replaces one heuristic's rows for one session. Document migration 5 and `syncPrices`.
- da2f8d9: Add `syncPrices(graph, rows, { tableVersion, source })`, which replaces every `price` row in one transaction so `request_cost` never reads a half-written table. `PriceInput` matches session-analytics' `PriceRow`, so `PRICE_TABLE` passes straight through without session-graph depending on session-analytics.

## 0.7.0

### Minor Changes

- 0877916: Add migration 5, "origin, episodes, prices": the `session_origin`, `session_external_event`, `episode` and `price` tables, plus the `request_dedup`, `request_cost` and `context_contribution` views. Every cost query should read `request_dedup`, never `request`, so fan-out copies of one request count once.

  Add the `OriginResolver` seam. Pass `resolveOrigins` to `refreshCorpus` and, once per pass, it is asked about every session with no origin row or one older than the session's `ended_at`. Each resolved origin with a parent becomes a `spawned` edge and a `subagent` row (`agent:<originSystem>:<agentId>`), so existing subagent queries cover launcher-spawned workers. A resolver that throws is reported in `RefreshSummary.origins` and never fails the pass. `resetIndex` clears the origin tables and episodes; `purgeTranscript` drops a rewritten session's episodes.

## 0.6.0

### Minor Changes

- 1e41479: Add the audit rollup and recompute `session_model_usage` from the `request` table (TP-266).

  `rollupSessions` now fills the rollup-owned audit columns for touched sessions, in the same transaction and batch loop as the turn rollup: `request.seq_in_session`, `gap_ms`, `ctx_delta` and the `wake_*` columns, `inbound.queued_ms`, `compaction.mid_loop` and `turn.wake_cause`.

  **Behaviour change: usage totals roughly halve.** `applyDelta` no longer accumulates usage line by line. One API response is written as several assistant lines, and each line used to add its usage again, so token counts and `request_count` were inflated. `session_model_usage` is now recomputed from `request`, which holds one row per request ID. Sessions with no request rows, such as those whose transcripts are gone, keep their old rows until they are re-indexed.

- 79a855d: Add migration 4, "audit tables", and write session-read's audit events into it (TP-265).

  The migration creates `request`, `tool_call`, `inbound`, `context_block`, `compaction`, `queue_op`, `session_signal`, `cost_state_observation` and `transcript_facet`, and adds `session.account`, `turn.wake_cause`, `task.estimate`, `pr.review_rounds`, `pr.closed_at` and `pr.outcome_checked_at`. Each `ADD COLUMN` is guarded, so the migration also succeeds on a database that already has some of those columns.

  `applyDelta` now writes the audit rows in the same transaction as everything else. It stores one `request` row per `(transcript_id, request_id)` with the smallest byte offset and timestamp and the largest value of each token column. It takes an optional fourth argument, `{ account }`, and `indexTranscript` passes the discovered transcript's account into `session.account`. `purgeTranscript` and `resetIndex` clear the new tables. `AUDIT_TABLES`, `FACET_TABLE` and `AUDIT_MIGRATION_NAME` are exported.

  `session_signal`'s primary key is `(transcript_id, byte_offset, block_index, signal)`: a single tool block can emit more than one signal (for example a Bash block that both commits and pushes), and the signal name is what disambiguates those rows.

- 1a47098: Backfill the audit facet of transcripts indexed before migration 4 (TP-267).

  `backfillFacets(graph, transcripts, { limit, version })` re-reads each stale transcript from byte 0 to its watermark and replaces its rows in the eight audit tables, newest `file_mtime` first, 40 per call by default. It never writes the legacy tables, and it skips `missing` and `quarantined` transcripts. `refreshCorpus` calls it after indexing, rolls up the sessions it touched, and reports `facetsBackfilled` and `facetBacklog`; its new `facetLimit` option sets the per-pass cap. A read from byte 0 records the facet at the current `EXTRACT_VERSION`, while an append to a transcript whose facet is stale leaves the facet for the backfill.

  `applyAudit`, `AUDIT_DDL`, `AUDIT_FACET`, `DEFAULT_FACET_LIMIT` and the `RefreshOptions`, `BackfillOptions` and `BackfillSummary` types are now exported.

### Patch Changes

- 1035eb1: Test-only: update a `DiscoveredTranscript` fixture in `refresh.test.ts` for the new required `account` field (TP-259). No source or behavior change.
- Updated dependencies [825b8b2]
- Updated dependencies [38903dd]
- Updated dependencies [283d7e1]
- Updated dependencies [1035eb1]
- Updated dependencies [a49eb2d]
  - @titan-design/store-sqlite@0.3.1
  - @titan-design/session-read@0.5.0

## 0.5.0

### Minor Changes

- e204012: `openSessionGraph` accepts an optional `schemaVersion`: the highest migration version the
  caller owns, checked before any migration runs. A product layering its own tables on the
  graph passes its own top version, since this package's migrations are one band of a shared
  database rather than the top of it.

### Patch Changes

- Updated dependencies [e204012]
  - @titan-design/store-sqlite@0.3.0

## 0.4.1

### Patch Changes

- Updated dependencies [1334f34]
  - @titan-design/session-read@0.4.0

## 0.4.0

### Minor Changes

- 11b94a2: Add bounded Codex execution, rollout discovery/decoding, and opt-in mixed-harness
  session ingestion with format-aware search excerpts and error readback. Preserve
  legacy Claude rows and references through additive conversation aliases. Prevent
  orphaned contentless FTS row IDs from leaking stale terms after source replacement.
  Recognize native shell missing-file diagnostics in error clustering.

### Patch Changes

- 81b60ee: Add graph-free Claude/Codex observation dispatch, source lookup, bounded recent-turn reads and session summaries. Share usage folding with graph queries and preserve native denial evidence separately from generic tool errors.
- Updated dependencies [11b94a2]
- Updated dependencies [81b60ee]
- Updated dependencies [25391fa]
- Updated dependencies [3bde552]
  - @titan-design/session-read@0.3.0
  - @titan-design/store-sqlite@0.2.1
  - @titan-design/cluster@0.1.2
  - @titan-design/locator@0.2.1
  - @titan-design/agent-protocol@0.1.0

## 0.3.2

### Patch Changes

- 0bdae32: Detect a rotation that did not shrink the file, and purge when the extractor rewinds itself.

  `resumePoint` now treats "same length as the watermark, but a newer mtime" as grounds to
  hash the prefix without being asked, since transcripts only grow. The cost lands on the
  few files that look wrong rather than on every file every pass, which is what makes
  `verifyHash` too expensive to leave on. `TranscriptEntry` gains an optional `mtime`;
  omitting it keeps the previous behaviour exactly.

  `indexTranscript` now honours `extractTranscript`'s `restartedFromZero`. The extractor
  re-hashes the prefix it was asked to skip and restarts from byte 0 when the bytes moved,
  and that answer was being discarded: the whole file replayed onto rows that were never
  removed, which is the accumulation `purgeTranscript` exists to prevent, reached by a
  different road.

- Updated dependencies [49360c2]
- Updated dependencies [8153dd8]
- Updated dependencies [0bdae32]
  - @titan-design/cluster@0.1.1
  - @titan-design/store-sqlite@0.2.0
  - @titan-design/locator@0.2.0
  - @titan-design/session-read@0.2.1

## 0.3.1

### Patch Changes

- a69ca96: Purge a rewritten transcript's derived rows before re-reading it from byte 0, and restore
  a `missing` transcript to `ok` when its file comes back.

  A rewind previously left the old rows in place: `session.turn_count`, the
  `session_model_usage` token buckets and the commit/push counts summed onto what was
  already there, and facts the rewrite removed persisted on their unique index. Separately,
  a transcript that vanished and returned unchanged took the `unchanged` fast path, so
  `advance()` — the only writer of status `ok` — never ran and the row stayed `missing`
  forever. Quarantined rows are deliberately still not cleared.

## 0.3.0

### Minor Changes

- aac3473: Add an optional `TaskResolver` seam to the refresh pass. A caller may pass `resolveTasks`
  to fill task `title`, `initiative` and present `status` from its own store; with no
  resolver the graph is unchanged and still rebuilds from transcripts alone. The resolver is
  called once per pass with every task id, its stated fields take precedence over
  transcript-derived ones while omitted fields keep them, and a resolver that throws costs
  that pass its enrichment only, reported as `summary.tasks.failed` with the `error` message.

## 0.2.0

### Minor Changes

- fc7b58e: Derive task status from transcript content. `parseTaskIntents` reads every
  `active-work`/`aw` task invocation in a compound command, not just one anchored at the
  start of the line, and reports the status the `done` and explicit `edit … status` forms
  state. Task events carry that status, the folder lets a closing mention upgrade an earlier
  read, and the graph writes it with a COALESCE that a later bare mention cannot erase.

### Patch Changes

- Updated dependencies [fc7b58e]
  - @titan-design/session-read@0.2.0

## 0.1.0

### Minor Changes

- fdb3339: Build the session activity graph on the store kit: `openSessionGraph` with kit + domain
  migrations, `applyDelta` (transactional writer with chunk-safe upserts and phase collapse),
  `rollupSessions` and `reconcile` (recompute-never-accumulate), `indexTranscript` /
  `refreshCorpus` with watermark resume, rewrite rewind, quarantine, and missing-source marking.

### Patch Changes

- d33d861: Extract Claude Code transcript reading from active-work's session miner as a storage-free
  event stream: `LineReader` (stateless per line, byte-offset locators), the `SessionEvent`
  union, `EventFolder` with chunk-boundary-safe merge rules, `readTranscriptEvents` /
  `extractTranscript` with prefix-hash resume, bash intent parsing, repo attribution, and
  transcript discovery including subagent sidechains. `session-graph` is stamped as a placeholder.
- Updated dependencies [fbf473b]
- Updated dependencies [d33d861]
- Updated dependencies [aa5f694]
  - @titan-design/locator@0.1.0
  - @titan-design/cluster@0.1.0
  - @titan-design/session-read@0.1.0
  - @titan-design/store-sqlite@0.1.0
