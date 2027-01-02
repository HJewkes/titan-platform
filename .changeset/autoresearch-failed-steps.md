---
"@titan-design/workflow": minor
"@titan-design/autoresearch": minor
"@titan-design/factory": patch
---

Record every failed autoresearch step so a resumed run replays past it (TP-7152). `dispatch` takes `recordFailure: true`: a step that fails is recorded as `StepResult.failure` with its error, class and cost, and a replay throws the same `StepFailedError` rather than running the step live. Autoresearch sets it on every dispatch step, and a stopped idea's outcome carries the failure text as `error`. A spawn or resume that agent-chat refuses for now, such as `machine_predicted_cpu`, stops the idea as `retry-later:<code>`; the idea is queued again for the next round and counts toward neither the ideas-evaluated nor the rounds-without-gain stop (TP-7314). An idea tree is named for the head it is cut from, so an idea tried again after the ratchet moved starts at the new head rather than on its old branch.
