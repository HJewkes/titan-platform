---
"@titan-design/session-read": minor
---

`toolFamily` now puts `MultiEdit` and `NotebookEdit` in `fs_write`, matching the `file_write` signal. A `queue_op`'s `originServer` is read with `parseChannelTag`, so a channel tag quoted past the scan window no longer sets it. `EXTRACT_VERSION` is now 10, so consumers re-extract once.
