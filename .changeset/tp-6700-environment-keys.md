---
"@titan-design/service-supervisor": patch
---

`renderSystemdUserService` and `renderLaunchAgentPlist` now throw on an environment key that is not a valid variable name (`[A-Za-z_][A-Za-z0-9_]*`).
