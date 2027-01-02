---
"@titan-design/evals": minor
---

Add `titan-evals seat-continuity cuts`, which builds the private cases for the compaction against teleport experiment
from recorded seats. It opens agent-chat's event log and the factory database read-only, copies each source transcript
into the output first, and writes a transcript copy that ends at the cut, up to 12 yes/no questions answered as of the
cut with the line that supports each, and a manifest with seats, context sizes and hashes.
