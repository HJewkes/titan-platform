---
"@titan-design/memory": minor
---

`curate` no longer folds a rule into a near-duplicate that adds or drops a prohibition, `with`, `without` or `unless`: "Never X without Y" used to reinforce "Never X with Y". A curly-apostrophe "don’t" now counts as a prohibition. The rules are exported as `NEAR_DUP_THRESHOLD`, `restates`, `findRestated` and `matchesBlockedPattern`.
