---
"@titan-design/factory": patch
---

Under `shepherd.visualGate: async`, a merge allow no longer says a visual baseline check passed. Nothing reads that check under `async`, so the evidence names only the changed visual files and that they are reviewed after the merge. An absent key still gates a visual path to the owner.
