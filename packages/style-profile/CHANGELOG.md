# @titan-design/style-profile

## 0.5.0

### Minor Changes

- f437869: Add `buildRuffRuleSet`, the one profile-to-ruff mapping behind `generateRuffExport` and style-checker's `generateRuffConfig`. The ruff export no longer writes `jsdoc-selective` or `jsdoc-all` as a pydocstyle convention, and selects `C90` only when `functionMaxLines` is numeric. `generateRuffConfig` now also selects the prefix of each `extensions.ruff.codes` entry, and returns `select` sorted.
- f1d065e: The exported `eslint.config.js` now loads under ESLint 9 on TypeScript and JavaScript files: it registers its parser and plugins and sets `files`. The export and style-checker's `generateEslintConfig` share one rule mapping, the new `buildEslintRuleSet`, so the export gains the naming, function-length, file-name and JSDoc rules, and the checker gains rules named in `extensions.eslint`. `buildFileNamingRule` and `buildImportOrderRule` no longer emit options that `unicorn/filename-case` and `perfectionist/sort-imports` reject.
- 1acd5f5: Tighten style types. `AggregatedFeature.convention` no longer claims `string[]` (arrays are JSON-stringified), `Stability` comes from style-profile, and `RuleEntry` derives from `StyleRule`. Breaking for style-profile: the `ExtractedRule` alias is removed (use `RuleEntry`), and `RuleEntry.convention` and `RuleEntry.stability` are narrower than `unknown` and `string`.

### Patch Changes

- b937077: Stop exporting file-local helpers that nothing imports (TP-5793).

## 0.4.2

### Patch Changes

- 1dbfbab: Remove the dead bare-category fallback in `lookupStability`, and make `detectLanguages` stop reporting `typescript` for a profile with no naming or structure evidence.
- 00099bd: Narrow exporter inputs instead of asserting types, so typed lint reports nothing for this package.

## 0.4.1

### Patch Changes

- 5b07edd: The `.editorconfig` exporter now leaves out formatting rules whose confidence is below `severityThresholds.info`, like the other exporters.

## 0.4.0

### Minor Changes

- bbb4821: The `hooks` export now emits Claude Code's event-keyed hooks shape (`hooks.PostToolUse[].hooks[]` with `type: "command"`) and runs `codewatch check --fix` on the file path read from the hook's stdin JSON, replacing a flat array that Claude Code never loaded and a `codewatch diff --fix` call the CLI does not accept. `exportProfile(profile, "hooks")` writes the fragment to `.claude/codewatch-hooks.json` instead of overwriting `.claude/settings.json`; merge it into your settings as the README describes. This changes the public return shape of `generateHooksConfig` and of the hooks export: an event-keyed hooks fragment written to `.claude/codewatch-hooks.json`.
- d4c2741: Add `severityForConfidence`, the one confidence-to-tier ladder, and `toEslintLevel`, which maps the info tier to `"warn"`. The `build*Rule` builders and `toEslintSeverity` no longer emit `"info"`, which ESLint rejects. The ESLint export now writes an info-tier import order as a warning instead of dropping it. The template helpers and Claude rules exporter read the tier thresholds from the profile instead of literal fallbacks.

## 0.3.0

### Minor Changes

- 8003e54: `buildNamingConvention` now scopes the `constants` naming rule to top-level `const` declarations (typescript-eslint `modifiers: ["const", "global"]`) instead of the bare `variable` selector it shared with `variables`. Previously, whichever of `variables`/`constants` happened to iterate last in the profile's naming object silently won for every variable, because typescript-eslint applies the last matching selector; a `constants` rule could shadow the `variables` rule for all variables, or vice versa, depending on key order. The two rules now coexist regardless of profile key order.

## 0.2.0

### Minor Changes

- 89da3cf: Map profile naming values to typescript-eslint's naming-convention formats (UPPER_SNAKE_CASE and SCREAMING_SNAKE become UPPER_CASE) so the generated rule no longer makes ESLint reject its config. A naming value with no typescript-eslint format is left out of the rule and reported by the new `buildNamingConvention(profile)` as a skipped rule with a reason; `buildNamingConventionRule` keeps its signature. Also exports `toTsEslintFormat`.

## 0.1.0

### Minor Changes

- 39f1512: New package, ported unchanged from codewatch's `@codewatch/profile` (TP-131). A zod schema
  for a code-style profile, profile read, write and migration, and exporters that turn one
  profile into `eslint.config.js`, `ruff.toml`, `.editorconfig`, a markdown style guide,
  Claude rules, Claude hooks, and a Claude skill rendered from the Handlebars templates
  shipped in `templates/`.
