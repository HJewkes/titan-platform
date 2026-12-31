import { z } from "zod";
import { PROFILE_CATEGORIES, type Profile } from "../schema/profile.js";
import type { StyleRule } from "../schema/style-rule.js";

export interface RuffRuleSet {
  select: string[];
  lineLength?: number;
  maxComplexity?: number;
  docstringConvention?: string;
  sectionOrder?: string[];
}

// JSDoc conventions only the ESLint mapping knows; ruff rejects them as pydocstyle conventions.
const JSDOC_CONVENTIONS = new Set(["jsdoc-selective", "jsdoc-all"]);

const RuffExtensionSchema = z.object({ codes: z.array(z.string()) });

function activeRule(profile: Profile, rule: StyleRule | undefined): StyleRule | undefined {
  return rule && rule.confidence >= profile.severityThresholds.info ? rule : undefined;
}

function extensionPrefixes(rule: StyleRule): string[] {
  const ext = RuffExtensionSchema.safeParse(rule.extensions?.ruff);
  return ext.success ? ext.data.codes.map((code) => code.replace(/\d+$/, "")) : [];
}

function extensionSelect(profile: Profile): string[] {
  return PROFILE_CATEGORIES.flatMap((category) => Object.values(profile[category]))
    .filter((rule) => activeRule(profile, rule))
    .flatMap(extensionPrefixes);
}

function applyImportOrder(profile: Profile, rules: RuffRuleSet): void {
  const importOrder = activeRule(profile, profile.structure.importOrder);
  if (!importOrder) return;
  rules.select.push("I");
  if (Array.isArray(importOrder.convention)) rules.sectionOrder = importOrder.convention;
}

function applyFunctionDocs(profile: Profile, rules: RuffRuleSet): void {
  const functionDocs = activeRule(profile, profile.documentation.functionDocs);
  if (!functionDocs) return;
  rules.select.push("D");
  const { convention } = functionDocs;
  if (typeof convention === "string" && !JSDOC_CONVENTIONS.has(convention)) {
    rules.docstringConvention = convention;
  }
}

function applyFunctionMaxLines(profile: Profile, rules: RuffRuleSet): void {
  const convention = activeRule(profile, profile.structure.functionMaxLines)?.convention;
  if (typeof convention !== "number") return;
  rules.select.push("C90");
  rules.maxComplexity = convention;
}

export function buildRuffRuleSet(profile: Profile): RuffRuleSet {
  const rules: RuffRuleSet = { select: extensionSelect(profile) };
  if (Object.values(profile.naming).some((rule) => activeRule(profile, rule))) {
    rules.select.push("N");
  }
  applyImportOrder(profile, rules);
  applyFunctionDocs(profile, rules);
  applyFunctionMaxLines(profile, rules);

  const lineLength = profile.formatting.lineLength?.convention;
  if (typeof lineLength === "number") rules.lineLength = lineLength;

  return { ...rules, select: [...new Set(rules.select)].sort() };
}
