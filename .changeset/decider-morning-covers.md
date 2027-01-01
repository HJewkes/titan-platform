---
"@titan-design/decider": patch
---

The Morning source sets `covers` to the number of ids on an answer line, so one answer to several items is stored as `bulk` instead of as per-item evidence. `MorningCounts` gains `bulk`, the count of joined rows the ledger stores as `bulk`.
