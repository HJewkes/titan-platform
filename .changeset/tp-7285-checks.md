---
"@titan-design/evals": patch
---

Add the check engine: `evaluateChecks` scores a trial record, or any plain record of the same shape, against a suite's metric checks and seven deterministic check types. A check that throws, is not implemented or reads something the record does not hold is an `error`, never a pass.
