---
"@titan-design/code-graph": patch
---

Fix incremental reuse keeping a stale edge when a repository-root file imports a directory such as `"."` and a higher-priority `index.*` file is added. Reuse now resolves through the extractor's candidate order.
