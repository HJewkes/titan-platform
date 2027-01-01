---
"@titan-design/registry": minor
"@titan-design/active-work": patch
"@titan-design/session-miner": patch
---

Export `ensureGroup` from the registry and use it in both CLIs. The active-work CLI now runs commands through `invokeCommand`, so bad arguments print `Invalid arguments: <path>: <message>` instead of a JSON dump of the zod issues.
