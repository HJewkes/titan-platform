---
"@titan-design/perception": minor
---

New product `perception` (bin `titan-perception`). `corpus build --set core` generates the speech, turn, noise, quiet and box-motion video clips from the rule files in `corpus/spec/`, stores them by sha256 and reports each rebuilt clip as reproduced, drifted, changed, skipped or removed. `corpus verify`, `corpus push` and `corpus fetch` check the blobs and sync them over ssh.
