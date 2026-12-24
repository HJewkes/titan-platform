---
"@titan-design/explainer": patch
---

A beat marked `plate: true` with a supplied plate behind it now counts as filled. Late-fill, content-fill and stage-empty skip it, because those gates measure the page DOM, which cannot see the full-frame plate. `explainer render` takes `--plate <video>` or `--plate-beats <map.json>`. The render stage's config takes a `plate` too. Both mark each covered beat `plate: true` and pass the plate to `renderVideo`. `explainer plate-cues` takes the same flags and checks plate lengths: it exits 1 on a plate that ends before its beat, or a cue past the plate's end (TP-6930).
