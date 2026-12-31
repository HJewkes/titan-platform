---
"@titan-design/autoresearch": minor
"@titan-design/workflow": patch
"@titan-design/factory": minor
---

Keep an autoresearch run resumable and closable (TP-7151). A release that fails is recorded on its `ar-release` step as `{failed}` instead of failing the step, so the idea keeps its verdict and a replay reads the failure; `ReleasedSchema` is now a union of `{released}` and `{failed}`. The factory removes an idea tree that holds uncommitted files, with a warning that counts them, and logs a release that fails. A workflow owner whose lease lapsed keeps its run when no other runtime claimed it, so a stalled host no longer drops a run nobody took. New verb `titan-factory autoresearch close <runId> --reason <text>` ends an unfinished run whose lease nobody holds.
