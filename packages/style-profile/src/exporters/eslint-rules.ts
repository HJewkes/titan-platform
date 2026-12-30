import { z } from "zod";
import {
  PROFILE_CATEGORIES,
  type Profile,
  type SeverityThresholds,
  type Severity,
} from "../schema/profile.js";
import { severityForConfidence, toEslintLevel } from "../schema/severity.js";
import type { StyleRule } from "../schema/style-rule.js";

type EmittedEslintSeverity = "error" | "warn";

export function toEslintSeverity(
  confidence: number,
  thresholds: SeverityThresholds,
): EmittedEslintSeverity | null {
  const level = toEslintLevel(severityForConfidence(confidence, thresholds));
  return level === "off" ? null : level;
}

export function severityRank(s: Severity): number {
  return s === "error" ? 3 : s === "warn" ? 2 : 1;
}

// Key order is significant: typescript-eslint's last-matching-selector-wins rule needs "variables" before "constants".
const NAMING_SELECTORS: Record<string, string> = {
  variables: "variable",
  functions: "function",
  types: "typeLike",
  constants: "variable",
};

// Scopes "constants" to top-level const declarations, so it doesn't shadow the "variables" rule for every const.
const NAMING_MODIFIERS: Partial<Record<string, string[]>> = {
  constants: ["const", "global"],
};

const NAMING_RULE = "@typescript-eslint/naming-convention";

const EslintExtensionSchema = z.object({
  rule: z.string().optional(),
  options: z.array(z.unknown()).optional(),
});

function eslintExtension(rule: StyleRule): z.infer<typeof EslintExtensionSchema> {
  const parsed = EslintExtensionSchema.safeParse(rule.extensions?.eslint);
  return parsed.success ? parsed.data : {};
}

function namingExtensionOptions(rule: StyleRule): unknown[] | undefined {
  const { rule: name = NAMING_RULE, options } = eslintExtension(rule);
  return name === NAMING_RULE ? options : undefined;
}

// Keys are profile vocabulary (style-analyzer emits SCREAMING_SNAKE); values are typescript-eslint's format enum.
const TS_ESLINT_FORMATS: Record<string, string> = {
  camelCase: "camelCase",
  strictCamelCase: "strictCamelCase",
  PascalCase: "PascalCase",
  StrictPascalCase: "StrictPascalCase",
  snake_case: "snake_case",
  UPPER_CASE: "UPPER_CASE",
  UPPER_SNAKE_CASE: "UPPER_CASE",
  SCREAMING_SNAKE: "UPPER_CASE",
  SCREAMING_SNAKE_CASE: "UPPER_CASE",
};

/** Same shape as style-checker's SkippedRule, so a consumer can forward it unchanged. */
export interface EslintSkippedRule {
  tool: "eslint";
  rule: string;
  plugin: string;
  reason: string;
}

export interface NamingConventionResult {
  rule: [string, unknown] | null;
  skippedRules: EslintSkippedRule[];
}

export interface EslintRuleSet {
  rules: Record<string, unknown>;
  skippedRules: EslintSkippedRule[];
}

export function toTsEslintFormat(convention: string): string | null {
  return TS_ESLINT_FORMATS[convention] ?? null;
}

function skippedNaming(key: string, convention: unknown): EslintSkippedRule {
  return {
    tool: "eslint",
    rule: NAMING_RULE,
    plugin: "@typescript-eslint",
    reason: `naming.${key} convention ${JSON.stringify(convention)} has no typescript-eslint naming-convention format`,
  };
}

function namingSelectors(
  key: string,
  rule: StyleRule,
  selectorName: string,
  skipped: EslintSkippedRule[],
): unknown[] {
  const eslintOptions = namingExtensionOptions(rule);
  if (eslintOptions) return eslintOptions;
  const format = typeof rule.convention === "string" ? toTsEslintFormat(rule.convention) : null;
  if (!format) {
    skipped.push(skippedNaming(key, rule.convention));
    return [];
  }
  const modifiers = NAMING_MODIFIERS[key];
  return [{ selector: selectorName, format: [format], ...(modifiers ? { modifiers } : {}) }];
}

// Profile keys with no selector of their own can still add selectors through a naming-convention extension.
function extraNamingRules(profile: Profile): StyleRule[] {
  return PROFILE_CATEGORIES.flatMap((category) =>
    Object.entries(profile[category])
      .filter(([key]) => category !== "naming" || !(key in NAMING_SELECTORS))
      .map(([, rule]) => rule)
      .filter((rule) => eslintExtension(rule).rule === NAMING_RULE),
  );
}

export function buildNamingConvention(profile: Profile): NamingConventionResult {
  const selectors: unknown[] = [];
  const skippedRules: EslintSkippedRule[] = [];
  let maxSeverity: EmittedEslintSeverity | null = null;

  const add = (rule: StyleRule, toSelectors: () => unknown[]): void => {
    const severity = toEslintSeverity(rule.confidence, profile.severityThresholds);
    if (!severity) return;
    const ruleSelectors = toSelectors();
    if (ruleSelectors.length === 0) return;
    selectors.push(...ruleSelectors);
    if (!maxSeverity || severityRank(severity) > severityRank(maxSeverity)) maxSeverity = severity;
  };

  for (const [key, selectorName] of Object.entries(NAMING_SELECTORS)) {
    const rule = profile.naming[key];
    if (rule) add(rule, () => namingSelectors(key, rule, selectorName, skippedRules));
  }
  for (const rule of extraNamingRules(profile)) add(rule, () => namingExtensionOptions(rule) ?? []);

  if (selectors.length === 0 || !maxSeverity) return { rule: null, skippedRules };
  return { rule: [NAMING_RULE, [maxSeverity, ...selectors]], skippedRules };
}

export function buildNamingConventionRule(
  profile: Profile,
): [string, unknown] | null {
  return buildNamingConvention(profile).rule;
}

const IMPORT_ORDER_RULE = "perfectionist/sort-imports";

// Keys are profile vocabulary; values are perfectionist's groups. It throws on any other name, "relative" included.
const IMPORT_GROUPS: Record<string, string | string[]> = {
  builtin: "builtin",
  external: "external",
  internal: "internal",
  relative: ["parent", "sibling", "index"],
  parent: "parent",
  sibling: "sibling",
  index: "index",
  type: "type",
  "side-effect": "side-effect",
  style: "style",
};

function importOrderGroups(profile: Profile): string[] {
  const convention = profile.structure.importOrder?.convention;
  return Array.isArray(convention) ? convention : ["builtin", "external", "internal", "relative"];
}

function skippedImportGroups(profile: Profile): EslintSkippedRule[] {
  const importOrder = profile.structure.importOrder;
  if (!importOrder || !toEslintSeverity(importOrder.confidence, profile.severityThresholds)) return [];
  return importOrderGroups(profile)
    .filter((group) => !Object.hasOwn(IMPORT_GROUPS, group))
    .map((group) => ({
      tool: "eslint",
      rule: IMPORT_ORDER_RULE,
      plugin: "perfectionist",
      reason: `structure.importOrder group ${JSON.stringify(group)} has no perfectionist group`,
    }));
}

export function buildImportOrderRule(
  profile: Profile,
): [string, unknown] | null {
  const importOrder = profile.structure.importOrder;
  if (!importOrder) return null;
  const severity = toEslintSeverity(importOrder.confidence, profile.severityThresholds);
  if (!severity) return null;

  const groups = importOrderGroups(profile)
    .filter((group) => Object.hasOwn(IMPORT_GROUPS, group))
    .map((group) => IMPORT_GROUPS[group]);
  if (groups.length === 0) return null;

  return [IMPORT_ORDER_RULE, [severity, { type: "natural", groups }]];
}

export function buildFunctionLengthRule(
  profile: Profile,
): [string, unknown] | null {
  const maxLines = profile.structure.functionMaxLines;
  if (!maxLines) return null;
  const severity = toEslintSeverity(maxLines.confidence, profile.severityThresholds);
  if (!severity) return null;
  if (typeof maxLines.convention !== "number") return null;

  return ["max-lines-per-function", [severity, { max: maxLines.convention }]];
}

export function buildFileNamingRule(
  profile: Profile,
): [string, unknown] | null {
  const files = profile.naming.files;
  if (!files) return null;
  const severity = toEslintSeverity(files.confidence, profile.severityThresholds);
  if (!severity) return null;
  if (typeof files.convention !== "string") return null;

  const caseMap: Record<string, string> = {
    "kebab-case": "kebabCase",
    camelCase: "camelCase",
    PascalCase: "pascalCase",
    snake_case: "snakeCase",
  };

  return [
    "unicorn/filename-case",
    [severity, { cases: { [caseMap[files.convention] ?? "kebabCase"]: true } }],
  ];
}

export function buildJsdocRules(
  profile: Profile,
): Array<[string, unknown]> {
  const rules: Array<[string, unknown]> = [];
  const docs = profile.documentation;

  const functionDocs = docs.functionDocs;
  if (!functionDocs) return rules;

  const severity = toEslintSeverity(functionDocs.confidence, profile.severityThresholds);
  if (!severity) return rules;

  if (functionDocs.convention === "jsdoc-selective") {
    rules.push(["jsdoc/require-jsdoc", [severity, { publicOnly: true }]]);
  } else if (functionDocs.convention === "jsdoc-all") {
    rules.push(["jsdoc/require-jsdoc", [severity]]);
  }

  return rules;
}

function extensionRules(profile: Profile): Array<[string, unknown]> {
  const rules: Array<[string, unknown]> = [];
  for (const category of PROFILE_CATEGORIES) {
    for (const styleRule of Object.values(profile[category])) {
      const { rule, options = [] } = eslintExtension(styleRule);
      const severity = toEslintSeverity(styleRule.confidence, profile.severityThresholds);
      // buildNamingConvention has already merged every naming-convention extension.
      if (!rule || rule === NAMING_RULE || !severity) continue;
      rules.push([rule, options.length > 0 ? [severity, ...options] : severity]);
    }
  }
  return rules;
}

/** The one profile-to-ESLint mapping, shared by `generateEslintExport` and style-checker's `generateEslintConfig`. */
export function buildEslintRuleSet(profile: Profile): EslintRuleSet {
  const naming = buildNamingConvention(profile);
  const derived = [
    naming.rule,
    buildImportOrderRule(profile),
    buildFunctionLengthRule(profile),
    buildFileNamingRule(profile),
    ...buildJsdocRules(profile),
  ].filter((rule) => rule !== null);
  // Extensions come last: an explicit ESLint rule beats the one derived from a convention.
  const rules = Object.fromEntries([...derived, ...extensionRules(profile)]);
  const skippedRules = [...naming.skippedRules, ...skippedImportGroups(profile)];
  return { rules, skippedRules };
}
