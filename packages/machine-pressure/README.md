# @titan-design/machine-pressure

One machine load, memory and PSI read, with the stop rule that says when to start nothing.

Tier 0 of the titan-platform DAG. May import only packages in the same tier or
below; the `package-layers` rule in `.codewatch/check.json` enforces this in CI.

- `readMachine()`: load1, load5, usable cores, memory pressure level and free memory percent.
- `readLoad5()`: the five-minute load alone.
- `stopReason(readings, limits)`: the breach to log, or `undefined` when clear.

The thresholds belong to the caller.

Private to the workspace: the factory and yt-scout consume it.
