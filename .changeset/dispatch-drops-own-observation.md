---
"@titan-design/agent-dispatch": minor
---

Release and sweep hand dispatch's ignored-file policy to `@titan-design/worktree` instead of re-reading each tree.

Breaking: the `unsavedWork` function and `UnsavedWork` type are no longer exported; call `inspectForRelease`. A release refusal for uncommitted work now reads `uncommitted or untracked changes in <tree>`. An ignored `.api-extractor-temp/` that git cannot list now blocks release, as it already blocked park.
