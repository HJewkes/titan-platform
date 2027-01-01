---
"titan-console": patch
---

The console self-update and bootstrap locks take over a stale lock by renaming it, so two runs that find the same dead holder no longer both proceed.
