---
"@titan-design/factory": minor
---

An unread main after a merge opens no `main-ci-timeout` owner gate. Shepherd tells the repo's seat (`sh-main-notice`), cleans up, and judges main again for 24 hours (`sh-main-ci-late`). A late green redeploys, unfreezes and lets a release follow; a late red tells the seat, freezes the repo and starts the fix. Runs already recorded on the gate replay it. A red at a commit the live freeze's red already contains no longer replaces that red.
