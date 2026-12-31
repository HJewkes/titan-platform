---
"@titan-design/autoresearch": minor
"titan-console": patch
---

Export the read-model reader schemas, `ArRunViewSchema` and `ArRunSummarySchema`, from the new zod-only subpath
`@titan-design/autoresearch/reader-schemas`, and have the console parse with them (TP-5918).
