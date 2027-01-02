// The committed fixtures are real indexes; the counts here are the ones they were exported with, so silent rot fails.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { CONTRACT } from "@titan-design/code-read/query";
import { parseSnapshot, staticSource, type Snapshot } from "@titan-design/rpc-client";
import { EXIT, type JsonEnvelope } from "@titan-design/rpc-protocol";
import { CALLS, NO_FILTERS } from "../src/data/calls.js";

/** Printed by `pnpm --filter codewatch fixtures`; these move only when the fixtures are rebuilt. */
const PLATFORM = { snapshots: 17, newest: 17, calls: 64, gaps: 10, firstLoc: 14551, lastLoc: 60490 };
const DESIGN = {
  snapshot: 1, calls: 87, findings: 60, pageRows: 25, ruleFacets: { "max-cyclomatic-per-function": 3, "max-file-loc": 57 },
  commit: "028e30b1495ba5f61cf1500415fa5a02a62640bb", dirtyFiles: 4,
};

const Fixture = z.object({
  provenance: z.object({ repo: z.string(), commit: z.string(), dirty: z.boolean(), dirtyFiles: z.number() }),
});

function load(name: string): Snapshot & z.infer<typeof Fixture> {
  const raw: unknown = JSON.parse(readFileSync(path.join(import.meta.dirname, "../fixtures", name), "utf8"));
  return { ...parseSnapshot(raw), ...Fixture.parse(raw) };
}

function answer(snapshot: Snapshot, command: string, args: unknown): Promise<JsonEnvelope<unknown>> {
  return staticSource({ snapshot }).call(command, args);
}

async function data(snapshot: Snapshot, command: string, args: unknown): Promise<unknown> {
  const envelope = await answer(snapshot, command, args);
  if (!envelope.ok) throw new Error(`${command} ${JSON.stringify(args)}: ${envelope.error}`);
  return envelope.data;
}

async function listSnapshots(snapshot: Snapshot) {
  return CONTRACT["snapshot.list"].result.parse(await data(snapshot, "snapshot.list", { limit: 500 })).snapshots;
}

async function findings(snapshot: Snapshot, args: unknown) {
  return CONTRACT["findings.list"].result.parse(await data(snapshot, "findings.list", args));
}

/** takenAt is the commit's date, not the indexing clock, and the newest one is the file's createdAt. */
async function expectPinnedDates(snapshot: Snapshot): Promise<void> {
  const snapshots = await listSnapshots(snapshot);
  const times = snapshots.map((s) => Date.parse(s.takenAt));
  expect(times).toEqual([...times].sort((a, b) => b - a));
  expect(times[0]).toBe(Date.parse(snapshot.createdAt));
}

/** The series a line chart draws: one node's metric at each snapshot, oldest first, null where the node is absent. */
async function timeline(snapshot: Snapshot, nodeId: string, metric: string): Promise<Array<number | null>> {
  const snapshots = await listSnapshots(snapshot);
  const points: Array<number | null> = [];
  for (const info of [...snapshots].reverse()) {
    const envelope = await answer(snapshot, "node.get", CALLS.node(info.id, nodeId));
    points.push(envelope.ok ? (CONTRACT["node.get"].result.parse(envelope.data).metrics.find((m) => m.name === metric)?.value ?? null) : null);
  }
  return points;
}

/** Every recorded call answers; a `node.get` for a node the snapshot predates answers NOINPUT, which is a gap. */
async function replay(snapshot: Snapshot): Promise<{ calls: number; gaps: number }> {
  const source = staticSource({ snapshot });
  let gaps = 0;
  for (const key of Object.keys(snapshot.calls)) {
    const [command, args] = z.tuple([z.string(), z.unknown()]).parse(JSON.parse(key));
    const envelope = await source.call(command, args);
    if (envelope.ok) continue;
    expect(`${command} ${envelope.code}`).toBe(`node.get ${EXIT.NOINPUT}`);
    gaps += 1;
  }
  return { calls: Object.keys(snapshot.calls).length, gaps };
}

describe("titan-platform history fixture", () => {
  const snapshot = load("titan-platform-history.snapshot.json");

  it("holds one snapshot per indexed tag, all from the same indexer", async () => {
    const snapshots = await listSnapshots(snapshot);
    expect(snapshots).toHaveLength(PLATFORM.snapshots);
    expect([...new Set(snapshots.map((s) => s.indexVersion))]).toEqual(["0.15.0"]);
  });

  it("draws the repository's lines of code growing across the whole span", async () => {
    const points = await timeline(snapshot, "", "loc");
    expect(points).toHaveLength(PLATFORM.snapshots);
    expect(points[0]).toBe(PLATFORM.firstLoc);
    expect(points.at(-1)).toBe(PLATFORM.lastLoc);
  });

  it("draws a leading gap for a package added part way through the history", async () => {
    const points = await timeline(snapshot, "packages/messaging/", "loc");
    expect(points.filter((p) => p === null)).toHaveLength(PLATFORM.gaps);
    expect(points.slice(PLATFORM.gaps).every((p) => typeof p === "number")).toBe(true);
  });

  it("has no findings, because the rules it was built with are the ones CI keeps at zero", async () => {
    const counts = await findings(snapshot, CALLS.findingCounts(PLATFORM.newest));
    expect(counts.total).toBe(0);
  });

  it("answers every call it recorded", async () => {
    expect(await replay(snapshot)).toEqual({ calls: PLATFORM.calls, gaps: PLATFORM.gaps });
  });

  it("dates each snapshot by its tag's commit and records where it came from", async () => {
    await expectPinnedDates(snapshot);
    expect(snapshot.provenance.commit).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe("titan-design fixture", () => {
  const snapshot = load("titan-design.snapshot.json");

  it("holds the findings its facets were counted from", async () => {
    const counts = await findings(snapshot, CALLS.findingCounts(DESIGN.snapshot));
    expect(counts.total).toBe(DESIGN.findings);
    expect(counts.facets?.rule).toEqual(DESIGN.ruleFacets);
  });

  it("pages that list twenty-five rows at a time", async () => {
    const page = await findings(snapshot, CALLS.findingsPage(DESIGN.snapshot, NO_FILTERS, "severity", 0));
    expect(page.rows).toHaveLength(DESIGN.pageRows);
    expect(page.total).toBe(DESIGN.findings);
  });

  it("answers every call it recorded", async () => {
    expect(await replay(snapshot)).toEqual({ calls: DESIGN.calls, gaps: 0 });
  });

  it("dates its snapshot by the commit and says the source checkout was dirty", async () => {
    await expectPinnedDates(snapshot);
    expect(snapshot.provenance).toMatchObject({ commit: DESIGN.commit, dirty: true, dirtyFiles: DESIGN.dirtyFiles });
  });
});
