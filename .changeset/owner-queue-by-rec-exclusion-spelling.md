---
"@titan-design/owner-queue": patch
---

`byRecPolicySchema` spells each exclusion value the way `byRecFactsSchema` spells the fact it is matched against, so `D01`, `G10` and `./.github/` parse to `D1`, `g10` and `.github`. A `source`, `class` or `path` value that no fact can hold now fails the parse.
