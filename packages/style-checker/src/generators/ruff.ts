import { buildRuffRuleSet, type Profile } from "@titan-design/style-profile";

export interface RuffConfig {
  lint?: {
    select?: string[];
    ignore?: string[];
    fixable?: string[];
    "per-file-ignores"?: Record<string, string[]>;
    mccabe?: { "max-complexity"?: number };
    pydocstyle?: { convention?: string };
    isort?: {
      "known-first-party"?: string[];
      "section-order"?: string[];
    };
  };
  "line-length"?: number;
  preview?: boolean;
}

export function generateRuffConfig(profile: Profile): RuffConfig {
  const rules = buildRuffRuleSet(profile);
  const lint: NonNullable<RuffConfig["lint"]> = { select: rules.select };
  const config: RuffConfig = { lint };

  if (rules.sectionOrder) lint.isort = { "section-order": rules.sectionOrder };
  if (rules.docstringConvention !== undefined) {
    lint.pydocstyle = { convention: rules.docstringConvention };
  }
  if (rules.maxComplexity !== undefined) lint.mccabe = { "max-complexity": rules.maxComplexity };
  if (rules.lineLength !== undefined) config["line-length"] = rules.lineLength;

  return config;
}
