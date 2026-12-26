# titan-docs

## 0.1.0

### Minor Changes

- d973a31: Add titan-docs, the docs site on react-ui: `pnpm --filter titan-docs build` prerenders a shell page to `dist/site/index.html` and the browser hydrates it.

### Patch Changes

- d66ba31: Raise `@titan-design/react-ui` to ^0.24.0. The console's round prose takes its `[text](url)` links from `MarkdownProse`'s own safe-URL policy instead of local linkers, and external links carry react-ui's "Opens in a new window" description.
