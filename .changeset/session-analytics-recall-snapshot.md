---
"@titan-design/session-analytics": minor
---

`@titan-design/session-analytics/recall` gains `buildSnapshot(ports, lineage, cut)`, which lists what an agent must not lose when its context is replaced (spawned agents, pull requests, replies owed, owner questions, decisions, owner messages, claims, tasks, branches and the inbox cursor), each item with a citation, and `renderSnapshot(snapshot, { maxChars })`, which fits it into 9,000 characters by default and says how many older items it dropped.
