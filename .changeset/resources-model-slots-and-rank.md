---
"@titan-design/factory": minor
---

Under `shepherd.backPressure.model: "resources"`, a shadow wake no longer stops a lane at `laneOpenPrs`: its free slots are what the cap of 8 unmerged PRs per repo leaves, and merges waiting on an owner switch-on step hold nothing. Each open PR in the lane takes 0.5 off its tasks' rank scores, shown as `why.openPrs` and in `--explain`. Absent, or `"landing"`, keeps today's slots and scores.
