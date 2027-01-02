---
"@titan-design/media-replay": patch
---

`ClipSchema` now keeps both the audio and video format fields of an `av` clip, rejects a `video` clip with an audio-only format, and rejects word and turn labels whose `t1_us` is before `t0_us`.
