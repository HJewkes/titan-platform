---
"@titan-design/text-ingest": patch
---

`cleanTranscript` now throws a `RangeError` for a `cutRanges` entry that is not an integer range within the source's UTF-8 bytes, and for a `nearDuplicateThreshold` outside `(0, 1]`.
