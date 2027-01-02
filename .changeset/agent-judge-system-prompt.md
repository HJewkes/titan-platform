---
"@titan-design/agent": minor
"@titan-design/explainer": patch
---

A `createJudgeHarness` call can now carry a `system` prompt, kept apart from the text being judged, and a `maxInputTokens` limit. Claude gets `system` as its system prompt; Codex gets it as developer instructions, through the new `native.developerInstructions` option. `schema` is now optional: without one a Claude judge replies with plain text and a Codex judge refuses the call. A custom `JudgeHarness` must therefore handle a call with no schema. The explainer's own `JudgeCall` and `JudgeHarness` types still require one.

`runAgent` now throws a `TypeError` when `maxInputTokens` is given to the SDK harness, which used to ignore it (TP-7289).
