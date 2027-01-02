# prose: use this when

<!-- One to three sentences for a reader deciding whether to reuse this or build something new. Feeds CAPABILITIES.md. -->

You hold English prose and want coded, model-free measures of how it reads: `spokenText` parses it, `REGISTER_MEASURES` and `WRITING_MEASURES` give each feature's value (number mentions, pronouns, sentence mean and spread, contractions, lists of three, colon reveals, "Y, not X" tails, stock phrases, local burstiness), `REGISTER_BANDS` and `WRITING_BANDS` hold the human range for narration, and `numberSpans`, `triadSpans`, `phraseSpans` and `deviceSpans` return where each match sits. The bands come from spoken explainer scripts, so they do not describe reports or chat. Whether a line can be said aloud belongs to speech-vet; statistics over scores belong to evidence.
For a verdict on narration, `scoreWriting` scores a text against the shipped calibration table and the writing gate (`writingGateRows`, `textHallmarkRows`), `formatWritingReport` prints it, and `calibrateWriting` rebuilds the table from a labelled corpus.
