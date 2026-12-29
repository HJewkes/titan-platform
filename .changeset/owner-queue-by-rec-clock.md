---
"@titan-design/owner-queue": minor
---

Add the observed-silence clock. `observeSilence` takes the last record and one complete pass over the owner's queue and says since when the owner has been silent on each question; an outage, a gapped spell, an unreadable record or a restore restarts the wait. `readRestores` (in `/withdraw`) gives the latest restore of each deposit and throws on a log line it cannot read.
