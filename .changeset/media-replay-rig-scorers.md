---
"@titan-design/media-replay": minor
---

Add acoustic loopback scoring: `alignLag` (FFT cross-correlation with sub-sample peak
interpolation), `clockMap` (affine fit of a recording's sample clock against host time),
`echoScore` (ERLE, residual level and speech-like share, split at warm-up) and `bargeInScore`
(missed ducks and stops with Wilson intervals, duck and stop latency, false ducks and stops per
minute with an upper bound).
