# codewatch

## 0.0.22

### Patch Changes

- d66ba31: Raise `@titan-design/react-ui` to ^0.24.0. The console's round prose takes its `[text](url)` links from `MarkdownProse`'s own safe-URL policy instead of local linkers, and external links carry react-ui's "Opens in a new window" description.
- d4e73b5: Clear the typed-lint baseline: replace type assertions with schema parsing and narrowing (TP-2206).
- e5bc26e: Stop exporting file-local symbols in apps and products (TP-5821).
- Updated dependencies [6b652a8]
- Updated dependencies [17f0773]
- Updated dependencies [b937077]
- Updated dependencies [3d19ff3]
  - @titan-design/react-app@0.3.0
  - @titan-design/code-read@0.4.0
  - @titan-design/rpc-client@0.4.3

## 0.0.21

### Patch Changes

- cf0a951: Share one default priorities query, drop the identity provenance lookup, and retitle the heading "codewatch".
- 84e09b3: Retitle the report page to "codewatch" and freeze the shared default priorities query.
- Updated dependencies [49f729c]
- Updated dependencies [60c867c]
- Updated dependencies [0b40e0f]
- Updated dependencies [5fd32b6]
- Updated dependencies [5edd38d]
- Updated dependencies [9b42150]
- Updated dependencies [05895cd]
- Updated dependencies [661cf66]
- Updated dependencies [9b2057c]
  - @titan-design/code-read@0.3.5
  - @titan-design/react-app@0.2.0
  - @titan-design/rpc-protocol@0.4.0
  - @titan-design/rpc-client@0.4.2

## 0.0.20

### Patch Changes

- Updated dependencies [a914535]
  - @titan-design/rpc-client@0.4.1
  - @titan-design/react-app@0.1.4
  - @titan-design/code-read@0.3.4

## 0.0.19

### Patch Changes

- @titan-design/code-read@0.3.3

## 0.0.18

### Patch Changes

- @titan-design/code-read@0.3.2

## 0.0.17

### Patch Changes

- Updated dependencies [948d6de]
  - @titan-design/rpc-client@0.4.0
  - @titan-design/code-read@0.3.1
  - @titan-design/react-app@0.1.3

## 0.0.16

### Patch Changes

- 224485e: Export the reason vocabularies as const tuples: `EXCERPT_MISSING` (with `ExcerptMissing`, which now types `SourceRead.unavailable`) and `MISSING_REASONS` (which types `Missing`). Export `FindingSort`, the `findings.list` sort enum, and `SYNTHESIZED_KINDS` with `isStoredKind`, so a consumer can tell which nodes `node.neighbors` accepts. codewatch derives its sort keys and its stored-kind check from these instead of restating them.
- 6fe8c70: Split DataTable into header and body row pieces so it passes max-function-lines without a suppression.
- Updated dependencies [25ac9ce]
- Updated dependencies [f4b785f]
- Updated dependencies [fb488c6]
- Updated dependencies [f88ac00]
- Updated dependencies [224485e]
- Updated dependencies [37c2689]
- Updated dependencies [3c5b114]
  - @titan-design/code-read@0.3.0
  - @titan-design/react-app@0.1.2
  - @titan-design/rpc-client@0.3.0
  - @titan-design/rpc-protocol@0.3.0

## 0.0.15

### Patch Changes

- Updated dependencies [58813f1]
- Updated dependencies [14c4299]
  - @titan-design/code-read@0.2.1
  - @titan-design/react-app@0.1.1
  - @titan-design/rpc-client@0.2.0

## 0.0.14

### Patch Changes

- Updated dependencies [1743211]
- Updated dependencies [b4f9472]
- Updated dependencies [425a4b8]
- Updated dependencies [689c518]
- Updated dependencies [7682bd6]
- Updated dependencies [d7fa488]
- Updated dependencies [3a2dfcc]
- Updated dependencies [6fd00e8]
  - @titan-design/code-read@0.2.0
  - @titan-design/react-app@0.1.1
  - @titan-design/rpc-client@0.2.0

## 0.0.13

### Patch Changes

- f5729ea: Rename the app from `apps/code-report` to `apps/codewatch` (workspace package `codewatch`) and move it to `@titan-design/react-ui` ^0.21. No behaviour change: the dataset format, `CODE_REPORT_*` environment variables and temp directory names stay as they were.
  - @titan-design/code-read@0.1.10
  - @titan-design/react-app@0.1.1
  - @titan-design/rpc-client@0.2.0

## 0.0.12

### Patch Changes

- @titan-design/code-read@0.1.9

## 0.0.11

### Patch Changes

- @titan-design/code-read@0.1.8

## 0.0.10

### Patch Changes

- 6f77fa1: Documentation only. The factory README names the two registered workflows, the `serve` and `land` verbs, the current package list and both gate policies, and links the new usage guides. The code-report README corrects the index time and links its usage guide.
  - @titan-design/react-app@0.1.1
  - @titan-design/rpc-client@0.2.0

## 0.0.9

### Patch Changes

- 522d55d: Replace a real home path with a placeholder in the titan-design snapshot fixture.

## 0.0.8

### Patch Changes

- Updated dependencies [dede06c]
  - @titan-design/rpc-protocol@0.2.0
  - @titan-design/rpc-client@0.2.0
  - @titan-design/code-read@0.1.7
  - @titan-design/react-app@0.1.1

## 0.0.7

### Patch Changes

- @titan-design/code-read@0.1.6

## 0.0.6

### Patch Changes

- @titan-design/code-read@0.1.5

## 0.0.5

### Patch Changes

- Updated dependencies [6623be9]
  - @titan-design/code-read@0.1.4

## 0.0.4

### Patch Changes

- @titan-design/code-read@0.1.3

## 0.0.3

### Patch Changes

- @titan-design/code-read@0.1.2

## 0.0.2

### Patch Changes

- @titan-design/code-read@0.1.1

## 0.0.1

### Patch Changes

- Updated dependencies [cb3b7e2]
- Updated dependencies [e3128f0]
- Updated dependencies [f2c70e0]
- Updated dependencies [62bbaeb]
- Updated dependencies [3816475]
- Updated dependencies [c893e50]
  - @titan-design/rpc-protocol@0.1.0
  - @titan-design/rpc-client@0.1.0
  - @titan-design/react-app@0.1.0
  - @titan-design/code-read@0.1.0
