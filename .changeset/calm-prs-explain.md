---
"@titan-design/github": patch
---

Correct the README's `openPr` row: any existing PR for the head branch, including a closed, unmerged one, skips as `exists`, so no new PR is opened. Behaviour is unchanged.
