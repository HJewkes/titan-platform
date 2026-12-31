---
"@titan-design/github": patch
---

`putFile` can replace a file over 1 MB. It compares the blob sha from the contents entry instead of failing because the content is not inlined.
