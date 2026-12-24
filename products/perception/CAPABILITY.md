# perception: use this when

<!-- One to three sentences for a reader deciding whether to reuse this or build something new. Feeds CAPABILITIES.md. -->

You need the perception test corpus: generated speech, turn, noise, quiet and box-motion video clips with exact labels, built from rule files under `corpus/spec/` and stored by sha256 (`titan-perception corpus build|verify|push|fetch`). The manifest and clip schemas, the blob store and the SNR and gap DSP are `media-replay`; text to speech is `speech-tts`.
