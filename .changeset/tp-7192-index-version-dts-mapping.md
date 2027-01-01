---
"@titan-design/code-graph": patch
---

`INDEX_VERSION` moves to 0.39.0, so an index built before built declaration files were mapped to source through the tsconfig layout (TP-6023) is rebuilt in full instead of keeping the old edges for unchanged files in non-`dist` layouts.
