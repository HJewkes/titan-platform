---
"@titan-design/agent-dispatch": patch
"@titan-design/agent-protocol": patch
---

agent-dispatch's profile value lists now come from `@titan-design/agent-protocol/wire`, a new dependency, instead of being copied, so the profile parser accepts exactly the values the wire does. agent-protocol only gains the comments that describe those lists.
