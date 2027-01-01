---
"@titan-design/text-ingest": patch
---

`cleanTranscript` deletes less real content. "you know" is a filler only when punctuation sets it off on both sides, "had had" and "that that" are kept, and a repeat is no longer reported across a blank line. Unpunctuated transcripts now keep "you know".
