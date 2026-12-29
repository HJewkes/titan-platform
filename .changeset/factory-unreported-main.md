---
"@titan-design/factory": patch
---

Shepherd no longer raises a `main-ci-timeout` owner gate after each merge in a repo whose base branch nothing reports on. When every workflow starts only by hand or from a pull request, and neither the merge nor the commits before it carry a check run or status, `sh-main-ci` settles as `none` with `unreported: true` and the reason. Anything unproven or unreadable keeps the gate.
