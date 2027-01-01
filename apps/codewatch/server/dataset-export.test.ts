// Mutation caught: climbing only one parent (`if` for `while` in fileOf) loses the text of a method's finding.
import { describe, expect, it } from "vitest";
import type { LiveSource } from "@titan-design/code-read";
import { datasetSource, isReportDataset, type ReportDataset } from "../src/data/dataset.js";
import { FIXTURE_SNAPSHOT_ID, fixtureDataset } from "../src/test/fixture.js";
import { encodeDataset } from "./dataset-export.js";

/** A live-looking source over the fixture, with its one finding moved onto a method two levels below src/io.ts. */
function liveSource(overrides: Partial<LiveSource> = {}): LiveSource {
  const dataset = fixtureDataset();
  const data = dataset.snapshots[0]!;
  data.nodes.push(
    { id: "src/io.ts#Reader", kind: "symbol", name: "Reader", parentId: "src/io.ts", attrs: {} },
    { id: "src/io.ts#Reader.read", kind: "symbol", name: "read", parentId: "src/io.ts#Reader", attrs: {} },
  );
  data.findings = [{ ...data.findings[0]!, id: "method", nodeId: "src/io.ts#Reader.read" }];
  dataset.facts = { ...dataset.facts, dataset: "live", capabilities: { ...dataset.facts.capabilities, excerpts: "none" } };
  return { ...datasetSource(dataset), cachedSnapshots: () => [], ...overrides };
}

const encode = (source: LiveSource): ReportDataset => encodeDataset(source, source.snapshots());

describe("encodeDataset", () => {
  it("marks the dataset static with flagged excerpts, keeping the live source's other facts", () => {
    const source = liveSource();

    const { facts } = encode(source);

    expect(facts).toEqual({ ...source.facts(), dataset: "static", capabilities: { ...source.facts().capabilities, excerpts: "flagged" } });
  });

  it("flattens each snapshot's model into JSON that survives a round trip", () => {
    const source = liveSource();
    const model = source.model(FIXTURE_SNAPSHOT_ID);

    const parsed: unknown = JSON.parse(JSON.stringify(encode(source)));
    if (!isReportDataset(parsed)) throw new Error("not a report dataset");
    const [data] = parsed.snapshots;

    expect(data!.snapshot).toEqual(model.snapshot);
    expect(data!.nodes).toEqual([...model.nodes]);
    expect(data!.metrics.loc).toEqual([...model.metrics.get("loc")!]);
    expect(data!.findings).toEqual([...model.findings]);
  });

  it("carries the text of the file that holds a nested symbol's finding", () => {
    const [data] = encode(liveSource()).snapshots;

    expect(Object.keys(data!.files)).toEqual(["src/io.ts"]);
    expect(data!.files["src/io.ts"]).toMatchObject({ contentHash: "h-io", startLine: 1, lineCount: 3 });
  });

  it("leaves out a file whose text the source cannot read", () => {
    const [data] = encode(liveSource({ readSource: () => ({ unavailable: "not-in-export" }) })).snapshots;

    expect(data!.files).toEqual({});
  });

  it("exports no file text from a source that holds none", () => {
    const [data] = encode(liveSource({ readSource: undefined })).snapshots;

    expect(data!.files).toEqual({});
  });
});
