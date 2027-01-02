# @titan-design/corpus-query

## 0.2.0

### Minor Changes

- b5549b6: `corpus-query cost` reads `cost.json` with the schema the workflow writes it with, so a row with an unknown stage or no `cliCostUsd` fails instead of printing a report. `--runs-dir <dir>` is replaced by `--data-dir <dir>`, the directory that holds `runs/`. `costFilePath`, `readUsageEntries` and the cost report's `UsageEntry` type are removed.

### Patch Changes

- b73c802: Throw from `readPassage` when a corpus file was truncated or edited after indexing, instead of returning padded or wrong text.
- e5bc26e: Stop exporting file-local symbols in apps and products (TP-5821).
- Updated dependencies [5698b3f]
- Updated dependencies [3fe2120]
- Updated dependencies [3d4a32b]
- Updated dependencies [81668be]
- Updated dependencies [8a69e02]
- Updated dependencies [beff4cb]
- Updated dependencies [bd68bea]
- Updated dependencies [5d0fbc4]
- Updated dependencies [1b4950a]
- Updated dependencies [67dd3fc]
- Updated dependencies [c55981b]
- Updated dependencies [a87852f]
- Updated dependencies [6e78e9d]
- Updated dependencies [a829037]
- Updated dependencies [d8db889]
- Updated dependencies [cd0690f]
- Updated dependencies [b937077]
- Updated dependencies [e5d8d29]
- Updated dependencies [37bd17f]
- Updated dependencies [3d19ff3]
- Updated dependencies [f2f05b4]
- Updated dependencies [d6e2083]
- Updated dependencies [de5c481]
- Updated dependencies [efa6e58]
- Updated dependencies [f34bb79]
  - @titan-design/agent@0.8.0
  - @titan-design/agent-protocol@0.11.0
  - @titan-design/app-paths@0.2.0
  - @titan-design/store-sqlite@0.6.0
  - @titan-design/workflow@0.15.1
  - @titan-design/evidence@0.6.0
  - @titan-design/hitl@0.10.2

## 0.1.1

### Patch Changes

- Updated dependencies [8485c89]
  - @titan-design/workflow@0.15.0
  - @titan-design/hitl@0.10.1

## 0.1.0

### Minor Changes

- c547253: Add the pure judge core: a byte-stable judge prefix carrying the owner rulings, token-budget batches with the canary last, and verdict verification that checks each quote against the passage it was reported for, caps quotes at 25 words and scores the canary.
- a74a596: Add exhaustive AND-of-ORs passage retrieval with merged paragraph windows and stable passage ids, and the zero-model `corpus-query hits` command.
- a9b5528: Add the corpus-query product scaffold: the CorpusLayout port with archive and plain layouts, header and story-order parsing, and a contentless paragraph span index behind `corpus-query index`.
- 4ea511b: Add `corpus-query ask` and `corpus-query resume`: separate compile and answer workflow runs, screen on haiku and confirm on sonnet through bare `claude-print` calls, a warm call before each wave, one sonnet redo before a batch is recorded unjudged, grow to a fixed point under a round cap, confirm per book, and a per-call `cost.json`.

### Patch Changes

- 4bcf084: Let the confirm judge exclude a passage with `included: false`, record the resolved model id in `cost.json`, score canaries by whether they claim a match, reserve a confirm share of the budget and count in-flight calls against it, and tell the confirm judge to row the earliest passage of a win.
- b2cc743: Keep a failed judge attempt's spend in `cost.json` even when a crash left it out of the run journal, and reject out-of-range `ask` flags (`--rounds`, `--concurrency`, `--budget-usd`) with an error naming the flag.
- b2cc743: Cut judge cost: prompt caching off for judge calls, a failed screen batch is redone on haiku before the sonnet fallback, and batch messages label passages `P1`…`Pn` instead of full passage ids.
- 10ffeb0: Re-describe unchanged files when the layout changes, so a layout switch updates their ids and metadata instead of keeping the old ones.
- c378bfb: Add the merge, Discord and markdown render, and cost report: dedupe verified rows, split dense Discord messages on row boundaries, and price a run's usage against the baseline.
- 2dd7bab: Add a `youtube` layout: `.md` transcripts with YAML front matter, the video id as ref, `[mm:ss]` paragraph anchors read by `paragraphAnchor`, and `.score.json` / `.digest.md` siblings indexed under the same ref.
- e66733b: Archive chapter ids keep their zero-padding, so `chapter_01` and `chapter_1` index as separate chapters instead of failing on the UNIQUE constraint. Ids of padded paths change (`series/1/1` becomes `series/01/01`); re-index with a fresh database.
- Updated dependencies [ff061ba]
- Updated dependencies [9386796]
- Updated dependencies [e8159b1]
- Updated dependencies [cca108a]
- Updated dependencies [4ea511b]
- Updated dependencies [2917ad8]
- Updated dependencies [211db45]
- Updated dependencies [eaa03c2]
- Updated dependencies [2256a3b]
- Updated dependencies [b3f677b]
- Updated dependencies [13f4ff8]
- Updated dependencies [84d962e]
- Updated dependencies [6c2df6a]
- Updated dependencies [fcc909b]
- Updated dependencies [c58d555]
- Updated dependencies [6c3c967]
- Updated dependencies [d9029a5]
- Updated dependencies [286b626]
- Updated dependencies [67aa361]
- Updated dependencies [ceb951c]
- Updated dependencies [0648eab]
- Updated dependencies [9b42150]
- Updated dependencies [a1a1adc]
- Updated dependencies [9614680]
- Updated dependencies [c1f9297]
- Updated dependencies [646f4d7]
- Updated dependencies [77c8373]
- Updated dependencies [5e34e3d]
- Updated dependencies [869014a]
- Updated dependencies [869014a]
- Updated dependencies [d46cbce]
- Updated dependencies [ae64085]
- Updated dependencies [1b0c46a]
- Updated dependencies [1bc6431]
- Updated dependencies [342c6ba]
- Updated dependencies [342c6ba]
- Updated dependencies [0100482]
- Updated dependencies [4a2495f]
- Updated dependencies [8641981]
- Updated dependencies [0229ba6]
- Updated dependencies [8bfa004]
- Updated dependencies [ee64f09]
- Updated dependencies [2165cec]
- Updated dependencies [50fd2a5]
  - @titan-design/agent@0.7.0
  - @titan-design/agent-protocol@0.10.0
  - @titan-design/evidence@0.5.0
  - @titan-design/workflow@0.14.0
  - @titan-design/hitl@0.10.0
  - @titan-design/store-sqlite@0.5.0
