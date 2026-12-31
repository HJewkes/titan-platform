---
"@titan-design/session-layout": minor
---

New marks store: `openMarksStore(file)` keeps group, order, star, colour, note and tags per config dir and session id in SQLite, safe for several processes at once, and lists recently closed sessions newest first. `sessionPredecessors` reads which session a `/branch`, fork or `/clear` came from, so marks are carried onto the new session id once.
