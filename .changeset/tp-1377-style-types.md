---
"@titan-design/style-analyzer": patch
"@titan-design/style-profile": patch
---

Tighten style types. `AggregatedFeature.convention` no longer claims `string[]` (arrays are JSON-stringified), `Stability` comes from style-profile, and `RuleEntry` derives from `StyleRule`. The unused `ExtractedRule` alias is removed; use `RuleEntry`.
