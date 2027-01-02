# @titan-design/yt-scout

## 0.1.3

### Patch Changes

- e5d8d29: Export `consoleInboxDir` and `scorecardStorePath` from app-paths and use them in place of the per-product copies (TP-5809). The console inbox spool now expands a leading `~` in `TITAN_CONSOLE_STATE` in yt-scout, and the factory's eligibility check expands a `~` in `TITAN_SCORECARD_STORE`; the other resolutions are unchanged.
- e5bc26e: Stop exporting file-local symbols in apps and products (TP-5821).
- 79ed477: A daily reply now adds its verdict as gold to an existing score case instead of replacing the case (TP-5951). Daily replies also accept the `wrong-ts` verdict.
- 72f6034: A daily reply now keeps the gold total an existing score case already holds, since a reply carries none (TP-7166).
- Updated dependencies [5698b3f]
- Updated dependencies [3fe2120]
- Updated dependencies [3d4a32b]
- Updated dependencies [8a69e02]
- Updated dependencies [beff4cb]
- Updated dependencies [078ae3a]
- Updated dependencies [9353f86]
- Updated dependencies [beac1f4]
- Updated dependencies [7ab2732]
- Updated dependencies [0f685b4]
- Updated dependencies [e0773f4]
- Updated dependencies [8cca58d]
- Updated dependencies [8231dca]
- Updated dependencies [d77960e]
- Updated dependencies [dcfbadd]
- Updated dependencies [67dd3fc]
- Updated dependencies [c55981b]
- Updated dependencies [a87852f]
- Updated dependencies [6e78e9d]
- Updated dependencies [a829037]
- Updated dependencies [cd0690f]
- Updated dependencies [b937077]
- Updated dependencies [e5d8d29]
- Updated dependencies [3d19ff3]
- Updated dependencies [f2f05b4]
- Updated dependencies [22c5ed3]
  - @titan-design/agent@0.8.0
  - @titan-design/app-paths@0.2.0
  - @titan-design/store-sqlite@0.6.0
  - @titan-design/owner-queue@0.9.0

## 0.1.2

### Patch Changes

- Updated dependencies [5346139]
  - @titan-design/owner-queue@0.8.0

## 0.1.1

### Patch Changes

- Updated dependencies [1f5ed48]
  - @titan-design/owner-queue@0.7.0

## 0.1.0

### Minor Changes

- 218bce9: Add `titan-yt-scout detect [--dry-run]` (TP-4377, Y-15 slice S2). It polls each source's RSS feed, falls back to a yt-dlp flat listing with a `fallback` step row when RSS fails, keeps only matching search hits, skips ids already in `videos`, and files shorts, live, upcoming and over-long videos under their filtered state.
- aba431d: Add the digest step (TP-4380, Y-15 slice S5): for a card at or over the threshold, retrieve earlier passages and existing tasks through the `corpus-query` and `active-work` CLIs, make one bare headless Opus call with the `digest.v1` template, and write `<id>.digest.md` beside the transcript. At most three digests are written a day; a card under the threshold makes no call.
- 8f34b23: Add the eval loop (TP-4383, Y-15 slice S9): `titan-yt-scout flag` records an owner verdict as a case holding input shas, `eval replay --model` prints threshold-side agreement, mean absolute difference and cost, and `eval audit` re-scores a weekly sample on a stronger model.
- e81daef: Add `products/yt-scout`, the scheduled AI-video scout (TP-4372, Y-15 slice S1). `titan-yt-scout config check` validates the owner's watch list against a strict schema and names the line of each problem; `titan-yt-scout seen import` loads the pre-scout inventory, scores, watch-later picks and transcript ids into the SQLite `videos` table, and a rerun adds nothing. Detect, transcribe and score are typed seams for later slices.
- 315e569: Add `titan-yt-scout score <id>` (TP-4379, Y-15 slice S4): one bare headless Sonnet call scores a transcript against the rubric into a `ScoreCard`, drops techniques whose `ts` is not a transcript anchor (filing a `ts_invalid` eval case), and appends a step row with cost, `prompt_sha` and `input_sha`.
- dacaa86: Add `titan-yt-scout transcribe` (TP-4378, Y-15 slice S3). It runs extract.py one video at a time with a persistent circuit breaker on HTTP 429, the no-captions and live retry schedule, and a Whisper gate on queue length and load.

### Patch Changes

- 922cfe8: Make the digest step robust (TP-4440): the daily cap skips a malformed row line instead of throwing, and the task retriever runs `active-work search --json` and reads the envelope's `data.hits`.
- Updated dependencies [ff061ba]
- Updated dependencies [9386796]
- Updated dependencies [e8159b1]
- Updated dependencies [cca108a]
- Updated dependencies [4ea511b]
- Updated dependencies [2917ad8]
- Updated dependencies [d666020]
- Updated dependencies [211db45]
- Updated dependencies [a5f2f40]
- Updated dependencies [2c20516]
- Updated dependencies [5993fba]
- Updated dependencies [5cd2a5a]
- Updated dependencies [cda1b03]
- Updated dependencies [7835f1b]
- Updated dependencies [c58d555]
- Updated dependencies [6c3c967]
- Updated dependencies [286b626]
- Updated dependencies [9b42150]
- Updated dependencies [e172135]
- Updated dependencies [c1f9297]
- Updated dependencies [5e34e3d]
- Updated dependencies [869014a]
- Updated dependencies [6d79a8b]
- Updated dependencies [36e0a48]
- Updated dependencies [20c93ed]
  - @titan-design/agent@0.7.0
  - @titan-design/owner-queue@0.6.0
  - @titan-design/store-sqlite@0.5.0
