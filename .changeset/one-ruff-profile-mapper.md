---
"@titan-design/style-profile": minor
"@titan-design/style-checker": patch
---

Add `buildRuffRuleSet`, the one profile-to-ruff mapping behind `generateRuffExport` and style-checker's `generateRuffConfig`. The ruff export no longer writes `jsdoc-selective` or `jsdoc-all` as a pydocstyle convention, and selects `C90` only when `functionMaxLines` is numeric. `generateRuffConfig` now also selects the prefix of each `extensions.ruff.codes` entry, and returns `select` sorted.
