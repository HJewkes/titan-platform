# @titan-design/text-ingest

## 0.1.0

### Minor Changes

- 6c03f5e: Add `@titan-design/text-ingest` with `cleanTranscript`, which returns the byte ranges of a transcript to keep and the spans removed as sponsor-cut, filler, repeat or near-duplicate (TP-6355).

### Patch Changes

- b0b5783: `cleanTranscript` deletes less real content. "you know" is a filler only when punctuation sets it off on both sides, "had had" and "that that" are kept, and a repeat is no longer reported across a blank line. Unpunctuated transcripts now keep "you know".
- ae7635c: `cleanTranscript` now throws a `RangeError` for a `cutRanges` entry that is not an integer range within the source's UTF-8 bytes, and for a `nearDuplicateThreshold` outside `(0, 1]`.
