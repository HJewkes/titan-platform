---
"@titan-design/factory": patch
---

`titan-factory serve` refuses to start when `$AGENT_CHAT_HOME/factory-host` (else `~/.agent-chat/factory-host`) names another host, or is empty or unreadable. With no file it starts as before.
