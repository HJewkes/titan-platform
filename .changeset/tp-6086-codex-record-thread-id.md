---
'@titan-design/session-read': patch
---

`readCodexObservations` rejects any rollout record whose `thread_id` names another thread with `foreign_native_session`, as `readRecentSessionTurns` already did. A rollout with a foreign-thread `token_usage_record` is no longer counted toward this conversation.
