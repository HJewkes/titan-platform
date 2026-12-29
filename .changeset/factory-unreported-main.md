---
"@titan-design/factory": patch
---

Shepherd no longer tells the seat that main is unread, or watches main for a day, after each merge in a repo whose base branch nothing reports on. When every workflow starts only by hand or from a pull request, and neither the merge, the base branch's tips since, nor the tips before it carry a check run or status, `sh-main-ci` settles at its first limit as `none` with `unreported: true` and the reason. Anything unproven or unreadable keeps the notice and the late watch.
