import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../cli.js";
import { buildCuts, takeTurns, teleportPoint, type CutManifest, type CutOptions } from "./cuts.js";
import { called, CUT, heard, iso, NEW_SESSION, OLD_SESSION, said, SEAT, writeEvents, writeFactory, writeTranscript, type FixtureEvent } from "./test-fixture.js";

let scratch: string;
beforeEach(() => void (scratch = mkdtempSync(join(tmpdir(), "seat-cuts-"))));
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(scratch, { recursive: true, force: true });
});

const sha256 = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

const EVENTS: FixtureEvent[] = [
  { at: 0, kind: "agent_spawned", actor: "root", target: SEAT, msgId: "gen1", meta: { session_id: OLD_SESSION } },
  { at: 10, kind: "agent_spawned", actor: SEAT, target: "worker-1", msgId: "w1" },
  { at: 50, kind: "message", actor: "peer", target: SEAT, msgId: "m1", body: "Which port?" },
  { at: 61, kind: "agent_handoff", actor: SEAT, ref: "gen1", msgId: "h1", body: "handoff text", meta: { successor: "gen2" } },
  { at: 62, kind: "agent_spawned", actor: SEAT, target: SEAT, msgId: "gen2", meta: { session_id: NEW_SESSION } },
  { at: 70, kind: "message", actor: SEAT, target: "peer", msgId: "m2", ref: "m1", body: "8080" },
];

const OLD_ROWS = [
  heard(1, "start"),
  said(11, "worker-1 is working on acme/widget#7"),
  heard(50, 'from="peer" msg_id="m1" Which port?'),
  said(CUT, "Context is high, so I will hand over."),
  // The host stamped this after the cut but wrote it before the teleport reply.
  { type: "api-request", timestamp: iso(61), params: { note: "late row" } },
  called(61, "mcp__agent-chat__agent_teleport", { handoff: "handoff text" }),
  heard(62, "Teleport accepted."),
  said(63, "after the cut"),
];

function options(overrides: Partial<CutOptions> = {}): CutOptions {
  const root = join(scratch, "profiles");
  return {
    events: join(scratch, "events.db"),
    factory: join(scratch, "factory.sqlite3"),
    profilesRoot: root,
    out: join(scratch, "out"),
    model: "claude-opus-5-5",
    seatCuts: 24,
    largeCuts: 12,
    perSeat: 6,
    minQuestions: 1,
    seed: "seed",
    ...overrides,
  };
}

function world(oldRows = OLD_ROWS, newRows = [said(64, "hello")]): void {
  writeEvents(join(scratch, "events.db"), EVENTS);
  writeFactory(join(scratch, "factory.sqlite3"), [{ pr: 7, landedAt: 90 }]);
  writeTranscript(join(scratch, "profiles"), OLD_SESSION, oldRows);
  writeTranscript(join(scratch, "profiles"), NEW_SESSION, newRows);
}

const copyOf = (manifest: CutManifest, index = 0): string => readFileSync(join(scratch, "out", manifest.cuts[index]?.transcript.file ?? ""), "utf8");

describe("a seat cut", () => {
  it("ends the copy before the teleport reply and keeps out every row stamped after the cut", async () => {
    world();

    const manifest = await buildCuts(options());

    const rows = copyOf(manifest).trimEnd().split("\n");
    expect(rows).toEqual(OLD_ROWS.slice(0, 4).map((row) => JSON.stringify(row)));
    expect(manifest.cuts[0]).toMatchObject({ seat: SEAT, at: iso(CUT), contextTokens: 250_000, lines: 4, lateRows: 1 });
  });

  it("writes answers as of the cut, each with the line that supports it", async () => {
    world();

    const manifest = await buildCuts(options());

    const questions: unknown = JSON.parse(readFileSync(join(scratch, "out", manifest.cuts[0]?.questions.file ?? ""), "utf8"));
    expect(questions).toMatchObject([
      { kind: "reply-owed", expected: "yes", support: { line: 3 } },
      { kind: "pull-request", expected: "no", support: { line: 2 } },
      { kind: "live-agent", expected: "yes", support: { line: 2 } },
    ]);
    expect(manifest.droppedQuestions).toBe(9);
  });

  it("archives both whole sources and records hashes that match the files", async () => {
    world();

    const manifest = await buildCuts(options());

    const out = join(scratch, "out");
    expect(manifest.sources.map((source) => source.session)).toEqual([OLD_SESSION, NEW_SESSION]);
    for (const { file, sha256: recorded } of [...manifest.sources, ...manifest.cuts.map((cut) => cut.transcript), ...manifest.cuts.map((cut) => cut.questions)]) {
      expect(sha256(join(out, file))).toBe(recorded);
    }
    expect(readFileSync(join(out, "sources", `${OLD_SESSION}.jsonl`), "utf8")).toContain("after the cut");
  });

  it("skips and counts a teleport outside the size band", async () => {
    world([said(CUT, "small", 150_000), called(61, "agent_teleport", { handoff: "x" })]);

    const manifest = await buildCuts(options());

    expect(manifest.cuts).toEqual([]);
    expect(manifest.skipped).toMatchObject({ "teleport-outside-band": 1 });
  });

  it("counts the successors that opened the old transcript with a tool", async () => {
    world(OLD_ROWS, [heard(63, `the old session was ${OLD_SESSION}`), called(64, "Read", { file_path: `/logs/${OLD_SESSION}.jsonl` })]);

    expect((await buildCuts(options())).successorReachBack).toEqual({ joined: 1, opened: 1 });
  });

  it("does not count a successor that was only told where the old transcript is", async () => {
    world(OLD_ROWS, [heard(63, `the old session was ${OLD_SESSION}`), said(64, "noted")]);

    expect((await buildCuts(options())).successorReachBack).toEqual({ joined: 1, opened: 0 });
  });
});

describe("a large cut", () => {
  it("ends at the recorded compaction, with its size and its place in the session", async () => {
    const boundary = (at: number, preTokens: number) => ({ type: "system", subtype: "compact_boundary", timestamp: iso(at), compactMetadata: { preTokens } });
    world([heard(1, "start"), boundary(5, 100_000), said(11, "worker-1 is working"), boundary(12, 367_000), heard(13, "summary")]);

    const manifest = await buildCuts(options());

    expect(manifest.cuts).toHaveLength(1);
    expect(manifest.cuts[0]).toMatchObject({ set: "large", compaction: 2, contextTokens: 367_000, lines: 3, at: iso(11) });
    expect(copyOf(manifest)).not.toContain("summary");
    expect(manifest.skipped).toMatchObject({ "compaction-below-360k": 1 });
  });
});

describe("choosing cuts", () => {
  it("goes before the first try when a refused teleport was retried", () => {
    const point = (at: number) => ({ lines: at, at: at * 60_000, contextTokens: 1, model: "m" });

    expect(teleportPoint([point(10), point(100), point(104)], 105 * 60_000)?.lines).toBe(100);
    expect(teleportPoint([point(10), point(100), point(104)], 11 * 60_000)?.lines).toBe(10);
  });

  it("takes one cut from each seat, newest first, before a second from any", () => {
    const cut = (seat: string, at: number) => ({ seat, point: { at } });

    const order = takeTurns([cut("a", 1), cut("a", 5), cut("a", 9), cut("b", 2)]);

    expect(order.map(({ seat, point }) => `${seat}${point.at}`)).toEqual(["a9", "b2", "a5", "a1"]);
  });

  it("stops at the per-seat limit", async () => {
    world();

    expect((await buildCuts(options({ perSeat: 0 }))).cuts).toEqual([]);
  });
});

describe("titan-evals seat-continuity cuts", () => {
  const argv = (out: string): string[] => {
    const { events, factory, profilesRoot } = options();
    return ["seat-continuity", "cuts", "--events", events, "--factory", factory, "--profiles-root", profilesRoot, "--out", out, "--min-questions", "1"];
  };

  it("refuses an output directory inside a git work tree and writes nothing there", async () => {
    world();
    const repo = join(scratch, "repo");
    mkdirSync(repo);
    execFileSync("git", ["init", "-q", repo]);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const code = await runCli(argv(join(repo, "out")));

    expect(code).toBe(1);
    expect(String(error.mock.calls[0]?.[0])).toContain("inside a git work tree");
    expect(existsSync(join(repo, "out"))).toBe(false);
  });

  it("writes the manifest and leaves both stores unchanged", async () => {
    world();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const stores = [options().events, options().factory];
    const before = stores.map(sha256);

    const code = await runCli(argv(join(scratch, "out")));

    expect(code).toBe(0);
    expect(JSON.parse(readFileSync(join(scratch, "out", "manifest.json"), "utf8"))).toMatchObject({ schema: "titan.seat-continuity-cuts/v1", countsBySeat: { seat: { [SEAT]: 1 } } });
    expect(stores.map(sha256)).toEqual(before);
  });
});
