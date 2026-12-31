---
"@titan-design/factory": minor
---

`pnpm registry:closure` now decides on a change's own edit to a fact step's import closure. `closure.lock.json` holds `{ body, schemaHash, declaredBump }` per step, so main moving a closure conflicts with no open pull request. An attestation is a `{ step, delta }` row in `attestations/<step>-<delta12>.json`, written by `pnpm registry:closure --attest <step>` and valid before the pull request opens. Closure rows can no longer be added, a delta that cannot be computed fails the check, and a workspace dependency that starts or stops resolving to the workspace moves the steps that import through it.
