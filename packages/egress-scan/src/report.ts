import { ALLOWABLE_RULES } from "./allow.js";
import { RULE_IDS, type RuleId } from "./rules.js";
import { zeroCounts, type Finding, type RuleCounts } from "./scan.js";

export interface ReportSummary {
  readonly allowed: RuleCounts;
  readonly binaryFilesSkipped: number;
  readonly termsLoaded: boolean;
}

function formatFinding(finding: Finding): string {
  const term = finding.category !== undefined ? ` [${finding.category}]` : finding.termIndex === undefined ? "" : ` #${finding.termIndex}`;
  const kind = finding.kind === undefined ? "" : ` ${finding.kind}`;
  return `${finding.location} ${finding.rule}${term}${kind}`;
}

function formatCounts(counts: RuleCounts, rules: readonly RuleId[]): string {
  return rules.map((rule) => `${rule} ${counts[rule]}`).join(", ");
}

/**
 * Formats findings as `<location> <rule>[ [<category>] | #<termIndex>][ <kind>]` lines plus a summary. It takes no
 * scanned text, so it cannot echo a matched line, path fragment or term.
 */
export function formatReport(findings: readonly Finding[], summary: ReportSummary): string[] {
  const found = zeroCounts();
  for (const finding of findings) found[finding.rule]++;
  const plural = findings.length === 1 ? "finding" : "findings";
  return [
    ...findings.map(formatFinding),
    `egress-scan: ${findings.length} ${plural} (${formatCounts(found, RULE_IDS)})`,
    `allowed: ${formatCounts(summary.allowed, ALLOWABLE_RULES)}`,
    `binary files skipped: ${summary.binaryFilesSkipped}`,
    `private term list: ${summary.termsLoaded ? "loaded" : "not loaded, generic rules only"}`,
  ];
}
