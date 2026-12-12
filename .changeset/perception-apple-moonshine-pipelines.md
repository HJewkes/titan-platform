---
"@titan-design/perception": minor
---

Add the `apple-batch` replay pipeline (Apple SpeechTranscriber through `dc-apple-transcribe`, one process per Silero v6.3 segment, macOS only) and the `moonshine` pipeline (Moonshine small streaming through `@moonshine-ai/moonshine-wasm`, decoded in a worker thread, latency only), with their bench rows and pins for the Moonshine small streaming model files.
