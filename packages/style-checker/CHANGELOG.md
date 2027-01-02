# @titan-design/style-checker

## 0.5.0

### Minor Changes

- f1d065e: The exported `eslint.config.js` now loads under ESLint 9 on TypeScript and JavaScript files: it registers its parser and plugins and sets `files`. The export and style-checker's `generateEslintConfig` share one rule mapping, the new `buildEslintRuleSet`, so the export gains the naming, function-length, file-name and JSDoc rules, and the checker gains rules named in `extensions.eslint`. `buildFileNamingRule` and `buildImportOrderRule` no longer emit options that `unicorn/filename-case` and `perfectionist/sort-imports` reject.

### Patch Changes

- f437869: Add `buildRuffRuleSet`, the one profile-to-ruff mapping behind `generateRuffExport` and style-checker's `generateRuffConfig`. The ruff export no longer writes `jsdoc-selective` or `jsdoc-all` as a pydocstyle convention, and selects `C90` only when `functionMaxLines` is numeric. `generateRuffConfig` now also selects the prefix of each `extensions.ruff.codes` entry, and returns `select` sorted.
- b937077: Stop exporting file-local helpers that nothing imports (TP-5793).
- 3d19ff3: Stop exporting symbols used only inside their own file; no public API change.
- 21b8025: An ESLint rule that needs type information, such as `@typescript-eslint/no-floating-promises` named in a profile's `extensions.eslint`, no longer ends the ESLint run. It is left out and listed in `skippedRules`, and the other rules still run.
- Updated dependencies [f437869]
- Updated dependencies [f1d065e]
- Updated dependencies [f40c471]
- Updated dependencies [09d583c]
- Updated dependencies [1acd5f5]
- Updated dependencies [b937077]
- Updated dependencies [3d19ff3]
- Updated dependencies [9e17e9e]
  - @titan-design/style-profile@0.5.0
  - @titan-design/style-analyzer@0.1.8

## 0.4.5

### Patch Changes

- 785dcb7: Parse ESLint, ruff and pyright JSON output with zod and narrow caught errors instead of casting, so a malformed tool report fails at the boundary. Internal typed-lint cleanup; the public API is unchanged.
- d0a21e5: List every wrapped lint tool (ruff, ESLint, pyright, vulture, pydoclint, import-linter) in the package description.
- Updated dependencies [6f5dbe2]
- Updated dependencies [215623a]
- Updated dependencies [1dbfbab]
- Updated dependencies [d905ebb]
- Updated dependencies [709ab1e]
- Updated dependencies [00099bd]
  - @titan-design/style-analyzer@0.1.7
  - @titan-design/style-profile@0.4.2

## 0.4.4

### Patch Changes

- 36746f4: Name the ESLint and ruff temp directories after style-checker instead of codewatch, and share one excerpt helper (with a named 500-character limit) across failure messages and the unified formatter.
- Updated dependencies [b2b440c]
- Updated dependencies [5b07edd]
  - @titan-design/style-analyzer@0.1.5
  - @titan-design/style-profile@0.4.1

## 0.4.3

### Patch Changes

- 23ae9ef: `runRuffAudit` now runs through the shared Python audit runner: with ruff absent it returns no failures and the warning `` ruff not found; install with `pip install ruff`  ``, as the other audit runners do, and `failures[].file` is relative to `cwd` like the diagnostics.
- Updated dependencies [9e66a85]
  - @titan-design/style-analyzer@0.1.4

## 0.4.2

### Patch Changes

- d4c2741: The ESLint generator drops its local `"info"`-to-`"warn"` patch, since style-profile's builders no longer emit `"info"`. Profile-diff deviations take their tier from style-profile's `severityForConfidence`.
- Updated dependencies [71e0d20]
- Updated dependencies [d4c2741]
- Updated dependencies [bbb4821]
- Updated dependencies [d4c2741]
  - @titan-design/style-analyzer@0.1.3
  - @titan-design/style-profile@0.4.0

## 0.4.1

### Patch Changes

- ab5387d: Retry a tool spawn that Node rejects synchronously with ETXTBSY, which can happen when another thread forks while a just-written script is still open.

## 0.4.0

### Minor Changes

- 8003e54: The ESLint generator now calls `buildNamingConvention` instead of the deprecated `buildNamingConventionRule`, so a naming value typescript-eslint has no format for (e.g. `kebab-case`) is reported in the checker's `skippedRules` output with a reason, instead of being silently dropped. `generateEslintConfig` now returns `{ entries, skippedRules }` instead of a bare array.

### Patch Changes

- Updated dependencies [8003e54]
  - @titan-design/style-profile@0.3.0
  - @titan-design/style-analyzer@0.1.2

## 0.3.1

### Patch Changes

- Updated dependencies [89da3cf]
  - @titan-design/style-profile@0.2.0
  - @titan-design/style-analyzer@0.1.1

## 0.3.0

### Minor Changes

- 3dd426d: Add Tier B Python audit runners: `runVultureAudit`, `runPydoclintAudit`, `runPyrightAudit` (with `AUDIT_PYRIGHT_RULES` and `generatePyrightAuditConfig`), `runImportLinter`, and the pure `countSuppressions`, `findSuppressions` and `suppressionTotals`. Each runner reports stable `<tool>/<rule>` ids and paths relative to `cwd`, and returns an empty result with an install hint in the new optional `RunnerResult.warnings` when its tool is not installed. `ToolName` gains `vulture`, `pydoclint`, `pyright`, `import-linter` and `suppressions`.

## 0.2.0

### Minor Changes

- 1963d4e: Add `AUDIT_RUFF_RULES`, `generateRuffAuditConfig` and `runRuffAudit`, a pinned ruff rule set run with preview on and repo-relative paths. `CheckDiagnostic` gains `endLine`, filled from ruff's `end_location`.

## 0.1.0

### Minor Changes

- 5483ba3: Tool failures now surface, and the ESLint run loads its plugins. Before this, ESLint 9 rejected every generated config (plugin rules with no plugins, no TypeScript parser, and an invalid `info` severity), and the runners read only stdout, so every ESLint-based check returned zero diagnostics as if the code were clean.

  - `orchestrate` returns two new fields, `failures` and `skippedRules`. A failure (`ToolFailure`) is one of `spawn-failed`, `timeout`, `signal`, `exit-code`, `unparseable-output`, `file-not-checked` or `missing-dependency`. Exit codes 0 and 1 are successful runs for both ESLint and ruff; any other code, a signal, or empty or non-JSON output is a failure. A missing `ruff` or `npx`, or non-JSON output, used to make `orchestrate` throw; it now resolves with a failure.
  - The ESLint runner resolves the TypeScript parser and each rule's plugin from the project and imports them by absolute path. A rule whose plugin is not installed is left out and listed in `skippedRules`. Without a TypeScript parser, ESLint is not run and a `missing-dependency` failure names the package. ESLint runs as `npx --no -- eslint`, so npx no longer downloads an ESLint the project lacks.
  - `generateEslintConfig` emits style-profile's `info` tier as `warn`.
  - ESLint parse errors and ignored files, ruff syntax errors, and paths ruff could not read (reported by ruff only on stderr, with exit 0) are `file-not-checked` failures. `parseRuffJsonOutput` leaves out syntax errors: `"code": "invalid-syntax"` (ruff 0.16.8) used to become an ordinary diagnostic in category `other`, and a null `code` (ruff 0.9.10) threw a `TypeError`.

- 5fb8bcd: Add `@titan-design/style-checker`, ported unchanged from codewatch's checker: `generateRuffConfig` and `generateEslintConfig` from a style profile, `orchestrate` to run ruff and ESLint over files, `parseEslintJsonOutput`, `parseRuffJsonOutput` and `formatDiagnostic` to normalize their output, and `diffAgainstProfile` (moved down from codewatch's CLI) to compare style-analyzer observations with a profile.

### Patch Changes

- Updated dependencies [0922be1]
- Updated dependencies [95fc0d6]
- Updated dependencies [94fdafc]
- Updated dependencies [39f1512]
  - @titan-design/style-analyzer@0.1.0
  - @titan-design/style-profile@0.1.0
