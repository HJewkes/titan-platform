---
"@titan-design/frame-capture": minor
---

Export `retryScreenshot(shot)`: it runs `shot` once more, after 150 ms, when Chromium answers "Unable to capture screenshot", and throws any other error at once. `screenshotFrame` now uses it.
