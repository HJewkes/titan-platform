---
"@titan-design/agent": minor
---

The `claude-print` harness no longer lets `claude -p` expand a file mention such as `@/abs/path` or `@notes.txt` in the prompt into that file's contents. Each `@` that could start a mention is sent as U+FF20, the full-width at sign, and turned back into `@` in the reply. This changes the bytes sent for every prompt that holds such an `@`, and it cannot be turned off. The new optional `maxInputTokens` fails a call whose fresh and cached input tokens exceed it or were not reported (TP-7289).
