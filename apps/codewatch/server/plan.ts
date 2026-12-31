import type { QueryResolver } from "@titan-design/code-read";
import { CONTRACT } from "@titan-design/code-read/query";
import { CALLS, NO_FILTERS, overviewMetrics } from "../src/data/calls.js";

export interface PlannedCall {
  command: string;
  args: unknown;
}

/** What each page asks for on first paint, plus every finding; anything else is answered by the resolver. */
export function firstPaintCalls(snapshot: number, resolve: QueryResolver): PlannedCall[] {
  const describe = resolve("api.describe", CALLS.describe());
  const counts = resolve("findings.list", { snapshot, limit: 500 });
  if (!describe.ok || !counts.ok) throw new Error("The dataset cannot answer api.describe or findings.list");
  const metrics = overviewMetrics(CONTRACT["api.describe"].result.parse(describe.data).metrics).map((m) => m.name);
  const findings = CONTRACT["findings.list"].result.parse(counts.data).rows;
  return [
    { command: "api.describe", args: CALLS.describe() },
    { command: "findings.list", args: CALLS.findingCounts(snapshot) },
    { command: "hierarchy.get", args: CALLS.overviewTree(snapshot, metrics) },
    { command: "findings.list", args: CALLS.findingsPage(snapshot, NO_FILTERS, "severity", 0) },
    ...findings.map((f) => ({ command: "finding.get", args: CALLS.finding(snapshot, f.id) })),
  ];
}
