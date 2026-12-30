---
"@titan-design/style-profile": minor
"@titan-design/style-checker": minor
---

The exported `eslint.config.js` now loads under ESLint 9 on TypeScript and JavaScript files: it registers its parser and plugins and sets `files`. The export and style-checker's `generateEslintConfig` share one rule mapping, the new `buildEslintRuleSet`, so the export gains the naming, function-length, file-name and JSDoc rules, and the checker gains rules named in `extensions.eslint`. `buildFileNamingRule` and `buildImportOrderRule` no longer emit options that `unicorn/filename-case` and `perfectionist/sort-imports` reject.
