---
"@titan-design/style-analyzer": patch
"@titan-design/style-profile": minor
---

Tighten style types. `AggregatedFeature.convention` no longer claims `string[]` (arrays are JSON-stringified), `Stability` comes from style-profile, and `RuleEntry` derives from `StyleRule`. Breaking for style-profile: the `ExtractedRule` alias is removed (use `RuleEntry`), and `RuleEntry.convention` and `RuleEntry.stability` are narrower than `unknown` and `string`.
