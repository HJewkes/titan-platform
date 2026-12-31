---
"@titan-design/worktree": minor
"@titan-design/agent-dispatch": patch
---

`WorktreeAllocation.ref` is now a typed `WorktreeRef`, and its `assigned` and `reused` flags are booleans, not the string `'true'`. Code that compared them to `'true'` must test them as booleans.

`release` leaves an assigned tree for a boolean `true` as well as for the stored string `'true'`. Before, a ref with a boolean `true` was treated as unassigned, so a release could remove the shared tree.

`agent-dispatch` keeps writing set flags as `'true'` in its allocation ref, so journals are unchanged.
