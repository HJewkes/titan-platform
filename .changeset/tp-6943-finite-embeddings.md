---
"@titan-design/speech-keyword": patch
---

`cosine` and `enrol` now throw on a NaN or Infinity component in an embedding, instead of returning a NaN score or enrolment.
