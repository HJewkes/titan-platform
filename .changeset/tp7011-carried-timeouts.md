---
"@titan-design/factory": patch
---

The 120 s deploy health watch no longer rolls a build back for a `ci-wait` that began before the restart and ran out its own timer (TP-7011). Serve's `/health` lists those runs as `carriedTimeouts` and its own timers as `ciWaitBounds`; the watch reports a listed run instead of counting it only when its timer was no shorter than the one the old serve published. A deadline that was long past at the restart, or had not come yet, counts. A wait that began after the restart, one whose last read threw, a run with no known step start, and every other failure still count.
