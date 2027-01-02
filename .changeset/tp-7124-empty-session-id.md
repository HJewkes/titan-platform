---
"@titan-design/session-read": patch
---

`readLiveClaudeSessions` treats a pid file whose `sessionId` is an empty string as unreadable: it rejects with `UnreadablePidFileError`, or leaves the file out under `onUnreadable: "skip"`.
