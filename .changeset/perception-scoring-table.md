---
"@titan-design/perception": minor
---

Ready the scorer and `bench table` for the PX-11 server runs. Reports gain an end-of-turn classifier score for clip-level `endpoint` labels (accuracy with n and a Wilson 95% interval, precision, recall), keyword recall per wake phrase, and false accepts on clips with no phrase spoken, with hours and the rule-of-three bound. TTS rows get their own columns (first audio p50/p90, RTF, underruns, failures out of n) on one `replies` row per engine. `bench speaker` reports a speaker with no impostor clip as "not measured" in place of NaN, and `--out` writes a report `bench table` reads. `bench/table.json` names a row for every pipeline on main.
