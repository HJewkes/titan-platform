---
"@titan-design/factory": patch
---

Shepherd's post-merge cleanup keeps a merged PR's head branch when it heads another open PR, so a re-created branch is no longer deleted out from under that PR. The step records `head-open` with a caveat naming the PR.
