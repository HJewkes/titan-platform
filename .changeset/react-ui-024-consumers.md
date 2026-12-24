---
"titan-console": patch
"codewatch": patch
"titan-docs": patch
"@titan-design/explainer": patch
---

Raise `@titan-design/react-ui` to ^0.24.0. The console's round prose takes its `[text](url)` links from `MarkdownProse`'s own safe-URL policy instead of local linkers, and external links carry react-ui's "Opens in a new window" description.
