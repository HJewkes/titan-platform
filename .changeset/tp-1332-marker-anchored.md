---
"@titan-design/session-read": minor
---

Remove `InjectedMarker.anchored`. `hasMarker` never read it; the `^` in `open` is what anchors a marker.
