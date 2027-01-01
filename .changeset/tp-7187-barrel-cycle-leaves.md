---
"@titan-design/code-graph": patch
---

Resolve barrels in a re-export cycle to every leaf in partition quality, whatever order they are visited in. A barrel reached from another barrel by two paths now contributes its leaves once.
