---
"@titan-design/active-work": patch
---

The worker roll-up reads a report's status with `parseReport` from session-analytics. A bold or lower-case `Status:` line now counts as concerns, and a `Status:` line below the first non-empty line no longer does.
