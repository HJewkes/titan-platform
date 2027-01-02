---
'@titan-design/active-work': patch
---

`task add` and `task edit` now refuse an unknown `--kind` in a root with no `categories.yml`. The accepted kinds are correctness, security, feature, refactor, test-only, unknown, epic, bug, chore, upkeep and design. cos and area stay unchecked there.
