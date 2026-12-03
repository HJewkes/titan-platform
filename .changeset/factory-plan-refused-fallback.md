---
"@titan-design/factory": patch
---

Fall back to a repo's configured status contexts when the rules read comes back marked `planRefused`. The GitHub wire answers the free-plan 403 as no rules and never throws, so the earlier fallback on a thrown 403 never fired in production.
