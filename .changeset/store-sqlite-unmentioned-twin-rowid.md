---
"@titan-design/store-sqlite": patch
---

`SpanFtsTables` opened without the `trigram` option no longer reuses a span id still held by an existing trigram twin, so a later `searchTrigram` cannot match a new span on a purged span's text.
