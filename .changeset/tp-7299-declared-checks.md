---
"@titan-design/evals": minor
---

Evaluate the checks the committed suites declare: a closing line in `output.regex`, `trace.file_read`, and `command` with `in`, `verdict`, `gate` and `{runId}`. A command that outlives its time limit gets SIGTERM and then SIGKILL, along with its child processes.
