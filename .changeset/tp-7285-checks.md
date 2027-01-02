---
"@titan-design/evals": patch
---

Add the check engine: `evaluateChecks` scores a trial record, or any plain record of the same shape, against a suite's metric checks and seven deterministic check types. A check that throws, is not implemented or reads something the record does not hold is an `error`, never a pass. A trial resumed after a crash is now recorded as `partial`, and an attempt that launched a session is marked `launched`, so spend, calls and attempts the host never saw are an `error` too.
