---
"@titan-design/perception": patch
---

Add the `probe-bypass`, `probe-vp` and `aec3` routes to `rig capture-cost`: CPU and RSS of Node plus the probe, mic callback cadence (frames per callback, arrival and `mHostTime` intervals), dropped samples from index gaps, AEC3 ms per 10 ms frame, and the clock behind `mHostTime` from the run's own clock pairs. The `ffmpeg-cam` route now runs `audio-probe clocks` beside ffmpeg when `--probe` is given (`--clocks` still overrides), and every route records `pmset -g therm` before and after. `--device` is needed only by the sox and ffmpeg routes.
