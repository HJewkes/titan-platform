---
"@titan-design/corpus-query": minor
---

`corpus-query cost` reads `cost.json` with the schema the workflow writes it with, so a row with an unknown stage or no `cliCostUsd` fails instead of printing a report. `--runs-dir <dir>` is replaced by `--data-dir <dir>`, the directory that holds `runs/`. `costFilePath`, `readUsageEntries` and the cost report's `UsageEntry` type are removed.
