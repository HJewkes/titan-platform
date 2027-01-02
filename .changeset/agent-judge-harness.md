---
"@titan-design/agent": minor
"@titan-design/explainer": patch
---

Add `createJudgeHarness` to `@titan-design/agent`: one fresh, schema-bound model call on Claude (`claude-print`) or Codex, chosen by a `JudgeConfig`. It moves from the explainer unchanged, except that the Codex conversation namespace is now an option. `JudgeConfigSchema`, `JUDGE_PROVIDERS`, `judgeIdentity` and `judgeLabel` move with it. The explainer now imports them and keeps its own namespace (TP-7288).
