---
"@titan-design/code-graph": patch
---

Import, symbol-reference and call edges into a workspace package now reach its source when it builds outside `dist/` or ships `.d.mts`/`.d.cts` types. The mapping follows the package tsconfig's `outDir`/`rootDir`, the same one entry seeding uses.
