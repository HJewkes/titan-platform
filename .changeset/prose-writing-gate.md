---
"@titan-design/prose": minor
"@titan-design/explainer": patch
---

Move the explainer's writing gate, hallmark patterns, prose score and calibration into `@titan-design/prose`: `scoreWriting`, `writingGateRows`, `textHallmarkRows`, `formatWritingReport`, `calibrateWriting` and the shipped `writing-gate.json` and `writing-check.json`. No threshold, status or score changes. The built explainer's rewrite stage now finds the calibration table; before, its path pointed outside the package and the reported-only `writing` check could not run (TP-7288).
