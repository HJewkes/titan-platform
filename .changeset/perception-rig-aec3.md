---
"@titan-design/perception": minor
---

Add the `rig` command group with `rig aec3-offline --take <dir>`, which re-runs WebRTC AEC3 (`@ennuicastr/webrtcaec3.js` 0.3.0, WASM, BSD-3-Clause) over a stored take's mic and reference and writes the cleaned stream beside them. The AEC3 adapter rebuffers any chunk size to 10 ms periods, analyses render before processing capture for each period, caps how far render runs ahead, and reports underflows and ms per frame.
