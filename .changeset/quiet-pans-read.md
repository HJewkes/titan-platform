---
"@titan-design/daemon": patch
---

`/rpc` and `/mcp` now read request bodies with one parser. A whitespace-only `/mcp` body is treated like an empty one: the MCP transport answers 400 with JSON-RPC error `-32700`, where it used to get the `Invalid JSON body` envelope (code 64). `/rpc` behaves as before.
