# @titan-design/speech-keyword

## 0.1.0

### Minor Changes

- 533d2ad: New private package over the optional `sherpa-onnx-node` peer: `keywordSpotter` streams 16 kHz audio and returns hits that carry the phrase, taking plain phrases and tokenising them with the model's own SentencePiece model (`tokeniseKeywords`); `speakerEmbedder` returns one embedding per utterance; `cosine` and `enrol` (the mean of L2-normalised embeddings) score a voice against an enrolment.

### Patch Changes

- f238505: `cosine` and `enrol` now throw on a NaN or Infinity component in an embedding, instead of returning a NaN score or enrolment.
