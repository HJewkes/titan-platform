# @titan-design/style-analyzer

## 0.1.8

### Patch Changes

- f40c471: The extractors now see forms they missed, so analyzer output changes for code that uses them.

  - Documentation coverage includes decorated Python functions and classes.
  - Complexity measures arrow functions, function expressions and generators bound to a variable. A function's counts leave out the nested functions reported on their own; unnamed callbacks still count toward the function around them.
  - An early `throw` or `raise` counts as a guard clause.
  - A TypeScript `else if` chain no longer adds a nesting level per link.
  - A Python `except X as e` clause reads `X`, so it can count as specific.

- 09d583c: Remove a duplicate JSDoc lookup and dead branches from the documentation and idioms extractors, and document that `Observation.line` is `0` for synthetic observations. No behaviour change.
- 1acd5f5: Tighten style types. `AggregatedFeature.convention` no longer claims `string[]` (arrays are JSON-stringified), `Stability` comes from style-profile, and `RuleEntry` derives from `StyleRule`. Breaking for style-profile: the `ExtractedRule` alias is removed (use `RuleEntry`), and `RuleEntry.convention` and `RuleEntry.stability` are narrower than `unknown` and `string`.
- b937077: Stop exporting file-local helpers that nothing imports (TP-5793).
- 3d19ff3: Stop exporting symbols used only inside their own file; no public API change.
- 9e17e9e: Drop the private `hasJSDoc` wrapper from the documentation extractor. No behaviour change.
- Updated dependencies [f437869]
- Updated dependencies [f1d065e]
- Updated dependencies [1acd5f5]
- Updated dependencies [b937077]
  - @titan-design/style-profile@0.5.0

## 0.1.7

### Patch Changes

- 6f5dbe2: The control-flow, documentation, error-handling, naming and structure extractors take the function-declaration node kind from `@titan-design/code-parser/node-kinds` instead of restating the string. No behaviour change.
- 215623a: Narrow observation categories with a runtime guard instead of casts, and drop two redundant conditions.
- 1dbfbab: Remove the dead bare-category fallback in `lookupStability`, and make `detectLanguages` stop reporting `typescript` for a profile with no naming or structure evidence.
- d905ebb: The complexity extractor takes its cyclomatic and nesting walkers and node-type tables from `@titan-design/code-parser` instead of a local copy. Observation values are unchanged.
- 709ab1e: Type language parameters as unions (`FilterLanguage`, `GrammarLanguage`) and derive `SchemaKind` from zod's `def.type` (TP-1298).
- Updated dependencies [c89daa1]
- Updated dependencies [1dbfbab]
- Updated dependencies [d905ebb]
- Updated dependencies [709ab1e]
- Updated dependencies [00099bd]
- Updated dependencies [565913d]
  - @titan-design/code-parser@0.3.0
  - @titan-design/style-profile@0.4.2

## 0.1.6

### Patch Changes

- caca1a4: Move the shared tree-sitter function and class node-kind table into code-parser, exported from the dependency-free `@titan-design/code-parser/node-kinds` subpath and adding `TS_METHOD_DEFINITION`. code-graph re-exports it unchanged. style-analyzer's complexity extractor builds its function set from those constants instead of restating the strings. No behaviour change.
- Updated dependencies [caca1a4]
  - @titan-design/code-parser@0.2.0

## 0.1.5

### Patch Changes

- b2b440c: Fix misclassifications in the formatting, error-handling and structure extractors.

  - `.editorconfig` parsing reads only the `[*]` section, so a later `[Makefile]` section no longer overrides the project-wide indent style. It skips `;` comments and drops a non-numeric `indent_size`.
  - `extractFromConfig` reads only JSON `.prettierrc` and `.prettierrc.json`; it no longer hands `prettier.config.*` or YAML `.prettierrc.*` files to `JSON.parse`.
  - `custom-error-class` requires a base class whose name ends in `Error` or `Exception`, so `extends ErrorBoundary` no longer counts.
  - `result-type` matches a return-type identifier exactly, so `Promise<SearchResult>` no longer counts.
  - Unprefixed Node builtins such as `fs` and `fs/promises`, and every Python 3.12 stdlib module such as `asyncio`, classify as `builtin` imports.

- Updated dependencies [5b07edd]
  - @titan-design/style-profile@0.4.1

## 0.1.4

### Patch Changes

- 9e66a85: Fix two source formatting heuristics. Statements and blocks closing a block body no longer count as missing trailing commas, so ordinary trailing-comma code reports `trailingCommas: true`. Comment lines no longer feed the indent-size estimate, so a file with a top-level JSDoc block no longer reports `indentSize: 1`.

## 0.1.3

### Patch Changes

- 71e0d20: `AI_ENRICHED_FEATURES` now names the seven feature types the extractors emit (`documentation.comment-placement`, `documentation.inline-comment`, `documentation.jsdoc-tag`, `error-handling.catch-specificity`, `structure.export-style`, `reviewVoice.topicFrequency`, `reviewVoice.keyword`). Before, it named ten types nothing emitted, so `Enricher.enrich` built no jobs on real extractor output.
- d4c2741: `mapSeverity` is now style-profile's `severityForConfidence`, so the analyzer and the exporters share one ladder.
- Updated dependencies [bbb4821]
- Updated dependencies [d4c2741]
  - @titan-design/style-profile@0.4.0

## 0.1.2

### Patch Changes

- Updated dependencies [8003e54]
  - @titan-design/style-profile@0.3.0

## 0.1.1

### Patch Changes

- Updated dependencies [89da3cf]
  - @titan-design/style-profile@0.2.0

## 0.1.0

### Minor Changes

- 0922be1: Add the rest of codewatch's analyzer, ported unchanged: `Aggregator` with
  `computeConfidence`, `mapSeverity` and `lookupStability`; the `Enricher` with
  `AI_ENRICHED_FEATURES` and `needsAiEnrichment`, running against an injected `LlmProvider`;
  and the ingest corpus types. `zod` v4 is now a peer dependency, because style-profile needs
  it at runtime.
- 95fc0d6: New package `@titan-design/style-analyzer` (tier 2), ported unchanged from codewatch's
  analyzer: the nine tree-sitter style extractors (`NamingExtractor`, `StructureExtractor`,
  `ControlFlowExtractor`, `DocumentationExtractor`, `ErrorHandlingExtractor`,
  `FormattingExtractor`, `ComplexityExtractor`, `IdiomsExtractor`, `ReviewVoiceExtractor`),
  `createStyleExtractors`, and the `Observation`, `ObservationCategory`, `StyleExtractor` and
  deprecated `Extractor` types. `web-tree-sitter` is a peer dependency.

### Patch Changes

- 94fdafc: Fix two bugs inherited from codewatch's analyzer. Both change aggregated output.

  - `STABILITY_MAP` is now keyed by the observation types the extractors actually emit
    (TP-172). The old keys used taxonomy spellings such as `naming.variables`,
    `controlFlow.guardClauses` and `errorHandling.tryCatchFrequency`. Thirty of the 49
    emitted types matched no key and fell back to `medium`. Fourteen of them are now `high`,
    so their confidence is `consistency` instead of `consistency * 0.85`, and their severity
    can rise. They are `naming.variable`, `.function`, `.type`, `.constant`, `.enum` and
    `.private-member`; `control-flow.guard-clause`, `.array-method` and `.async-await`;
    `documentation.jsdoc-presence`; and `error-handling.try-catch`, `.result-type`,
    `.exhaustive-switch` and `.assert-never`. The other sixteen keep `medium`: thirteen have
    an explicit `medium` rating now, and three are listed as unrated on purpose. Keys
    that no extractor emits were removed.
  - Python capitals assignments at module scope are now classified as `naming.constant`
    instead of `naming.variable` (TP-173). Module scope means top level, or inside a
    module-level `if`, `elif`, `else`, `try`, `except`, `finally` or `with` block, so
    `try: HAS_LZMA = True / except: HAS_LZMA = False` counts. Annotated and chained
    assignments count too. Class, function and loop bodies do not.
  - In both TypeScript and Python, a single capitalised word of two or more characters now
    counts as a constant name. Examples are `DEBUG = True`, `ERROR = 1` and
    `export const VERSION = "1.0.0"`. These used to be reported as `naming.variable`
    `PascalCase`, and are now `naming.constant` `SCREAMING_SNAKE`. A single letter is left out
    on purpose, because in real code it is a TypeVar or ParamSpec (`T = TypeVar("T")`,
    `P = ParamSpec("P")`), so it stays `naming.variable` `PascalCase`. TypeScript `const` at
    any depth counts, as it already did for `SCREAMING_SNAKE` names.

- Updated dependencies [336120d]
- Updated dependencies [39f1512]
- Updated dependencies [e851dbb]
  - @titan-design/code-parser@0.1.0
  - @titan-design/style-profile@0.1.0
