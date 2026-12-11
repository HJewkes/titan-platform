# speech-keyword: use this when

You need on-device keyword spotting on 16 kHz float audio (`keywordSpotter` takes plain phrases, tokenises them with the model's own SentencePiece model and returns hits that carry the phrase), or speaker embeddings for a same-speaker check (`speakerEmbedder`, `cosine`, `enrol`). Both run over the optional `sherpa-onnx-node` addon, imported lazily. For transcripts and transcript scoring use `speech-stt`; for scoring a replay run use `media-replay`.
