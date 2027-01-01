---
"@titan-design/titan": patch
---

`titan host doctor` looks up its `~/projects`, `~/.agent-chat` and `~/.config` inventory rows under `TITAN_PROJECTS_ROOT`, `AGENT_CHAT_HOME` and `XDG_CONFIG_HOME` when those are set.
