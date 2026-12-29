---
"@titan-design/factory": patch
---

An attestation row may name its PR's head branch (`attestations/<branch>.json`, each `/` written `~`) instead of the PR number, so it can be committed before the PR is opened. Shepherd's claim reader accepts both forms; PR-number files keep working.
