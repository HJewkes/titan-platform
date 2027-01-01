// Mutation caught: asking `findings.list` for `limit: 1` records only one finding's detail.
import { describe, expect, it } from "vitest";
import { createQueryResolver, type QueryResolver } from "@titan-design/code-read/query";
import { errorEnvelope } from "@titan-design/rpc-protocol";
import { z } from "zod";
import { datasetSource } from "../src/data/dataset.js";
import { FIXTURE_SNAPSHOT_ID, fixtureDataset } from "../src/test/fixture.js";
import { firstPaintCalls } from "./plan.js";

const resolve = createQueryResolver(datasetSource(fixtureDataset()));

const failing = (command: string): QueryResolver => (name, args) => (name === command ? errorEnvelope("boom", 1) : resolve(name, args));

describe("firstPaintCalls", () => {
  it("plans the overview calls, then one finding.get per finding", () => {
    const calls = firstPaintCalls(FIXTURE_SNAPSHOT_ID, resolve);

    expect(calls.slice(0, 4).map((call) => call.command)).toEqual(["api.describe", "findings.list", "hierarchy.get", "findings.list"]);
    const detail = calls.slice(4).map((call) => `${call.command} ${z.object({ id: z.string() }).parse(call.args).id}`);
    expect(detail.sort()).toEqual(fixtureDataset().snapshots[0]!.findings.map((finding) => `finding.get ${finding.id}`).sort());
  });

  it("asks the overview tree only for metrics the catalogue holds", () => {
    const tree = firstPaintCalls(FIXTURE_SNAPSHOT_ID, resolve).find((call) => call.command === "hierarchy.get");

    expect(tree?.args).toMatchObject({ metrics: ["loc"] });
  });

  it("plans only calls the dataset can answer", () => {
    for (const { command, args } of firstPaintCalls(FIXTURE_SNAPSHOT_ID, resolve)) {
      expect(resolve(command, args), command).toMatchObject({ ok: true });
    }
  });

  it.each(["api.describe", "findings.list"])("refuses a dataset that cannot answer %s", (command) => {
    expect(() => firstPaintCalls(FIXTURE_SNAPSHOT_ID, failing(command))).toThrow("cannot answer");
  });
});
