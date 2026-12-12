---
"@titan-design/media-replay": patch
---

`keywordScore` no longer drops a keyword label with no phrase from `spoken` when `listensFor` is set (it was read as the phrase "undefined"); such a label is answered by any wake.
