---
"@titan-design/factory": minor
---

Open one owner `approve-merge` gate when the adversary's `MERGE` reads `Authority: widened` and so cannot release its own `g10-adversary` hold. The gate quotes what the adversary says widens, and the owner's approve releases the hold at that head. While it waits, the run keeps no merge-order reservation and updates no stale-green branch. `sh-g10-release` now records why it refused, and `shepherd timeline` prints a refused release as `refused`.
