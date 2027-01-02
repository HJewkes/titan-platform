---
"@titan-design/evals": minor
---

Add scorecard aggregation: `aggregateScorecard` turns one variant's scored trials into a `titan.scorecard/v1`, and `pairedDelta` compares two scorecards case by case, challenger first. Every interval now carries `confidence`, metric and deterministic checks keep separate rows, and infra trials are counted but never scored. The check engine API is exported from the package entry.
