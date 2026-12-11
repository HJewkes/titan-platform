# speech-vad: use this when

You need a per-frame speech probability from Silero VAD v4 on 16 kHz int16 PCM in 512-sample frames (`createSileroVad({ modelPath })`, recurrent state carried between frames, `reset()` to zero it), or you need to turn a stream of per-frame probabilities and their PCM into utterance buffers with enter/exit hysteresis, hangover, a minimum speech length, a hard cap and pre-roll (`SpeechSegmenter`). The caller fetches the model. For transcription use `speech-stt`; for scoring a VAD run against labelled turns use `media-replay`.
