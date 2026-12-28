---
"@titan-design/media-replay": minor
---

End-of-turn classifier scoring reads the pipeline's own decisions: `scoreClip` predicts a clip complete from its last `note` with a boolean `attrs.complete` (exported as `classifierDecisions`), never from an `endpoint`, since a fallback timer or the appended tail silence closes every clip. `keywordScore` matches a `wake` that names no phrase against any labelled keyword in its window, and takes `listensFor`: labels of other phrases leave `spoken`, and an unmatched wake inside one is counted in the new `otherPhraseWakes` rather than as a false accept. `ScoreClipOptions.keywordPhrases` passes the list through.
