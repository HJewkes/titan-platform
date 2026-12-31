---
"@titan-design/factory": patch
---

Count the root `package.json` and `pnpm-lock.yaml` as build config in Shepherd's stale-green check, so a main delta of only those re-checks a PR before it lands.
