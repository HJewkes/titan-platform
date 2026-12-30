import type { Profile } from "@titan-design/style-profile";
import { buildEslintRuleSet } from "@titan-design/style-profile";
import type { SkippedRule } from "../orchestrator/types.js";

export interface EslintFlatConfigEntry {
  plugins?: Record<string, unknown>;
  rules?: Record<string, unknown>;
  files?: string[];
}

export interface EslintConfigResult {
  entries: EslintFlatConfigEntry[];
  skippedRules: SkippedRule[];
}

export function generateEslintConfig(profile: Profile): EslintConfigResult {
  const entries: EslintFlatConfigEntry[] = [];
  const { rules, skippedRules } = buildEslintRuleSet(profile);

  if (Object.keys(rules).length > 0) {
    entries.push({
      files: ["**/*.ts", "**/*.tsx"],
      rules,
    });
  }

  return { entries, skippedRules };
}
