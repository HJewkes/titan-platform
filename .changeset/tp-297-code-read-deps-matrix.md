---
"@titan-design/code-read": minor
---

Add `deps.matrix` (contract 0.1.9): the direct children of a directory, package, or the repo and the import edges between them, weighted by file-level edge count, with a delta per pair against an optional baseline. `node.neighbors` still refuses a directory, and its error now names `deps.matrix`.
