---
"@titan-design/pm": patch
---

`readInitiativeTasks` in `@titan-design/pm/node` now throws on a slug that is empty, is `.`, or contains `..`, `/` or `\`, before it touches the filesystem. Such a slug could read outside the active root.
