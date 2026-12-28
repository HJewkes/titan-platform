---
"@titan-design/perception": patch
---

Add `rig capture-cost` for the `sox-mic` and `ffmpeg-cam` routes: CPU and RSS of Node plus the capture child, chunk or frame cadence, dropped camera frames, first data after spawn, and the clock behind ffmpeg's `pts_time` when probe clock pairs are given. Frames are counted, never stored. The probe and AEC3 routes are refused as not built yet.
