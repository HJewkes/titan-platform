---
"@titan-design/factory": patch
---

`context-audit` keys Bash tool results by the command that ran, using session-read's `commandHeads`, so `cd dir && pnpm test` is reported as `bash:pnpm test` instead of `bash:cd`. Some rows get finer, such as `bash:gh pr checks` instead of `bash:gh pr`.
