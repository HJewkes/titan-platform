# turn-detect: use this when

<!-- One to three sentences for a reader deciding whether to reuse this or build something new. Feeds CAPABILITIES.md. -->

You need to decide from audio alone whether a speaker has finished their turn: `smartTurn({ modelPath })` loads the Smart Turn v3 ONNX classifier once, and `predict(samples16k)` scores the last 8 s of 16 kHz audio to `{ probability, complete }`, with the Whisper log-mel front end built in TypeScript over transformers.js and onnxruntime-node as optional peers. It decides nothing about silence: pair it with a voice-activity detector that says when to ask, and use `speech-stt` for transcripts.
