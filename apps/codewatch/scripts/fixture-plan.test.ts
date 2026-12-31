// Mutation caught: `total >= PAGE_SIZE` in tableCalls records a second page that holds no row.
import { describe, expect, it } from "vitest";
import type { SnapshotInfo } from "@titan-design/code-read";
import { errorEnvelope, successEnvelope } from "@titan-design/rpc-protocol";
import { PAGE_SIZE } from "../src/data/page-size.js";
import { drillCalls, readFindings, tableCalls, timelineCalls, type FindingsPage } from "./fixture-plan.js";

const argsOf = (calls: ReadonlyArray<{ args: unknown }>): Array<Record<string, unknown>> =>
  calls.map((call) => call.args as Record<string, unknown>);

const page = (overrides: Partial<FindingsPage> = {}): FindingsPage => ({ rows: [], total: 0, ...overrides });

const worstNode = (kind: string, id: string, name: string): FindingsPage =>
  page({ rows: [{ id: "f1", node: { id, kind, name } }], total: 1 });

const filtered = (calls: ReturnType<typeof tableCalls>, key: "rule" | "severity"): unknown[] =>
  argsOf(calls).flatMap((args) => ((args[key] as string[]).length > 0 ? [args[key]] : []));

describe("tableCalls", () => {
  it("records each non-default sort", () => {
    const sorts = argsOf(tableCalls(3, page())).slice(0, 4).map((args) => args.sort);

    expect(sorts).toEqual(["excess", "value", "path", "rule"]);
  });

  it("records a second page only when the findings overflow the first", () => {
    const offsets = (total: number) => argsOf(tableCalls(3, page({ total }))).filter((args) => args.offset !== 0);

    expect(offsets(PAGE_SIZE)).toEqual([]);
    expect(offsets(PAGE_SIZE + 1)).toMatchObject([{ offset: PAGE_SIZE, sort: "severity" }]);
  });

  it("filters by the two most common rules and severities, then by a severity nothing has", () => {
    const facets = { rule: { a: 1, b: 9, c: 5 }, severity: { warning: 2, error: 7 } };

    const calls = tableCalls(3, page({ facets }));

    expect(filtered(calls, "rule")).toEqual([["b"], ["c"]]);
    expect(filtered(calls, "severity")).toEqual([["error"], ["warning"], ["info"]]);
  });

  it("still records the sorts and the empty filter when the counts call failed", () => {
    expect(tableCalls(3, null)).toHaveLength(5);
  });
});

describe("drillCalls", () => {
  it("walks the worst file, its directory and the repo root, then searches its name", () => {
    const calls = drillCalls(3, worstNode("file", "src/a/big.ts", "big.ts"));

    expect(argsOf(calls.filter((call) => call.command === "node.get")).map((args) => args.id)).toEqual(["src/a/big.ts", "src/a/", ""]);
    expect(calls.at(-1)).toMatchObject({ command: "node.resolve", args: { query: "big.ts" } });
  });

  it("takes the repo root as the parent of a top-level node", () => {
    const calls = drillCalls(3, worstNode("directory", "src/", "src"));

    expect(argsOf(calls.filter((call) => call.command === "node.get")).map((args) => args.id)).toEqual(["src/", "", ""]);
  });

  it("asks neighbours only for stored nodes", () => {
    const calls = drillCalls(3, worstNode("file", "src/big.ts", "big.ts"));

    expect(argsOf(calls.filter((call) => call.command === "node.neighbors")).map((args) => args.id)).toEqual(["src/big.ts"]);
  });

  it("records the repo root page when there is no finding", () => {
    const calls = drillCalls(3, page());

    expect(calls.map((call) => call.command)).toEqual(["node.get", "hierarchy.get", "findings.list"]);
    expect(calls[0]!.args).toMatchObject({ snapshot: 3, id: "" });
  });
});

describe("timelineCalls", () => {
  it("lists snapshots, then asks each node at every snapshot oldest first", () => {
    const newestFirst = [{ id: 2 }, { id: 1 }] as SnapshotInfo[];

    const calls = timelineCalls(newestFirst, ["x", "y"]);

    expect(calls.slice(0, 2)).toEqual([
      { command: "snapshot.list", args: {} },
      { command: "snapshot.list", args: { limit: 500 } },
    ]);
    expect(argsOf(calls.slice(2)).map((args) => [args.id, args.snapshot])).toEqual([["x", 1], ["x", 2], ["y", 1], ["y", 2]]);
    expect(newestFirst.map((info) => info.id)).toEqual([2, 1]);
  });
});

describe("readFindings", () => {
  it("reads nothing from a failed envelope", () => {
    expect(readFindings(errorEnvelope("boom", 1))).toBeNull();
  });

  it("parses the rows and total of a successful envelope", () => {
    expect(readFindings(successEnvelope({ snapshotId: 3, rows: [], total: 4 }))).toMatchObject({ rows: [], total: 4 });
  });
});
