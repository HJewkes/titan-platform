---
"@titan-design/registry": minor
"@titan-design/daemon": patch
"@titan-design/factory": patch
---

A command can declare `mcp: false` to stay off the MCP surface: the daemon neither lists it nor runs it over MCP, while the CLI and `/rpc` still serve it. `factory.land` and `autoresearch.start` now declare it, so agents are no longer offered them as tools.
