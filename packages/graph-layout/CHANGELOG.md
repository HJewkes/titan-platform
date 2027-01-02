# @titan-design/graph-layout

## 0.3.0

### Minor Changes

- f9e8d81: Export `packageRootOf`, the directory of the package `packageOf` names for a file, so callers that need a package box's root path share the rule the repo map uses for its directory labels.
- aabd6cb: `emitRepoMap` takes an optional `context` ({ actors, externals, links }). When given, the map gains a level-0 `context` level: a `sys` box around every package, with the actors and externals outside it as top-level boxes and each link drawn as a level-0 protocol arrow. Without it the map and its sha are unchanged.

### Patch Changes

- 566e671: `emitRepoMap` now rejects, naming the id, an actor or external id used twice, an actor or external id that matches a file, and a `from`/`to` context link given twice.
- Updated dependencies [beff4cb]
- Updated dependencies [336296b]
- Updated dependencies [45c8371]
- Updated dependencies [66eef82]
- Updated dependencies [838103e]
- Updated dependencies [29b3b5f]
- Updated dependencies [d37aad7]
- Updated dependencies [9814bf3]
- Updated dependencies [904fabb]
- Updated dependencies [a4bba3a]
- Updated dependencies [9564175]
- Updated dependencies [b937077]
- Updated dependencies [3d19ff3]
- Updated dependencies [aa619b4]
- Updated dependencies [39c5bfb]
- Updated dependencies [01794e9]
- Updated dependencies [4b9ee2e]
- Updated dependencies [e8085a5]
- Updated dependencies [3d63aad]
  - @titan-design/code-graph@0.20.0

## 0.2.0

### Minor Changes

- 538c0f7: code-graph adds `extractProtocolEdges`, which reads HTTP routes, SSE streams and MCP tools from source text and links each to the files that call it, plus a `NO_PROTOCOL_SOURCE` diagnostic when a repo declares none. graph-layout's `emitRepoMap` takes those edges as `protocolEdges` and draws one labelled one-way `protocol` arrow per container pair, or labels the container import arrows "imports only" when there is no arrow to draw.

### Patch Changes

- 1b1ce99: Offset the route of an edge from a group to one of its own descendants by that group's position, so it starts on the group's border instead of landing in the parent's frame.
- a773f6a: `computeCompoundLayout` no longer hands a group-to-itself edge to ELK. The edge stays in the output without a route.
- 86b7703: Document that consumers must install zod ^4, the peer dependency of code-graph.
- Updated dependencies [59b9c44]
- Updated dependencies [67eec51]
- Updated dependencies [381d771]
- Updated dependencies [31bb9da]
- Updated dependencies [6901057]
- Updated dependencies [e5528b6]
- Updated dependencies [a2a5565]
- Updated dependencies [7492819]
- Updated dependencies [54d25fc]
- Updated dependencies [c89daa1]
- Updated dependencies [7a34209]
- Updated dependencies [3e0deea]
- Updated dependencies [7792f8b]
- Updated dependencies [98c0177]
- Updated dependencies [6d48afe]
- Updated dependencies [6683a46]
- Updated dependencies [ae8141d]
- Updated dependencies [9b42150]
- Updated dependencies [0cc47b8]
- Updated dependencies [9e475ec]
- Updated dependencies [fe5a2c5]
- Updated dependencies [49dfd8c]
- Updated dependencies [4ba0aa3]
- Updated dependencies [a230498]
- Updated dependencies [d905ebb]
- Updated dependencies [709ab1e]
- Updated dependencies [fe806c0]
- Updated dependencies [538c0f7]
- Updated dependencies [8e66971]
- Updated dependencies [565913d]
- Updated dependencies [30d9837]
- Updated dependencies [a306c70]
  - @titan-design/code-graph@0.19.0

## 0.1.0

### Minor Changes

- dcc6957: Add `@titan-design/graph-layout`, extracted from codewatch's renderer: `collapseToPackages`, `collapseToDirectories`, `focusPackage`, `packagesInSnapshot`, `computeLayout`, `computeCompoundLayout`, the ELK option sets and `GroupOf`. Both layouts sort their input by id and round coordinates to 0.5 px, so any input order gives the same layout.
- 9009fb3: `computeCompoundLayout` returns every group's absolute box on `groups` and routes edges whose ends are group ids in the same ELK pass, so every level of a map reads one layout. Add `routeToPathD(route)`, the `LaidOutGroup` and `CompoundLayoutResult` types, and pin `elkjs` to 0.10.2 (TP-2810).
- 3cc0993: `packageOf` gives each `products/<name>` and `apps/<name>` its own package instead of one `products` or `apps` package, so `collapseToPackages`, `focusPackage` and `packagesInSnapshot` split them too. Export `packageOf`, and add `labelBoxSizing(labels, metrics)`, which sizes boxes to their labels so a collapsed level can be laid out at the size it is shown (TP-2816).
- 9010664: Add `placePills(scene, pins, config)`: a top-left box for each pin's pill beside its anchor box, inside the frame above a caller-given keep-out line, clear of every listed obstacle and every earlier pill, in rank-then-id order. A pill with no clear spot is returned in `dropped` (TP-2976).
- e1b38f5: Add `emitRepoMap`, which lays a file-level snapshot out as one `repo-map/v1` map: package, directory and file boxes in one frame, routed edges at every level with weights, `+N more` pruning, 44 px label sizing and a sha over the inputs and the elkjs version. It rejects instead of falling back to a grid. Add `computeCompoundLayoutStrict`, the compound layout without the fallback, with optional group header bands.

### Patch Changes

- Updated dependencies [178ad42]
- Updated dependencies [c33b063]
- Updated dependencies [a8be5f4]
- Updated dependencies [b5d304f]
- Updated dependencies [7a3800a]
- Updated dependencies [5716d14]
- Updated dependencies [d084831]
- Updated dependencies [03a8d23]
- Updated dependencies [5cd4f1b]
- Updated dependencies [adaf424]
  - @titan-design/code-graph@0.18.0
