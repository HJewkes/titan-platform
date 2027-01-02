// Mutation caught: `matches.length >= 1` in resolveSource picks one of two sources that claim the same identity.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { prefixHash } from "@titan-design/locator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { NormalizedSessionObservation, SessionFormatDecoder, SessionSourceDescriptor, SourceTextLocator } from "./normalized.js";
import { hashLine, resolveSource, selectedText, streamObservations } from "./observation-stream.js";
import type { ReadSessionObservationOptions, SessionObservationReadResult } from "./session-observations.js";
import { SPAN_TEXT_CAP } from "./text.js";

const LINES = ['{"n":1}', '{"n":2}', '{"n":3}'];
const LINE_BYTES = LINES[0]!.length + 1;

let dir: string;
let source: SessionSourceDescriptor;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "titan-observation-stream-"));
  source = descriptor({ path: path.join(dir, "session.jsonl") });
  writeFileSync(source.path, LINES.map((line) => `${line}\n`).join(""), "utf8");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const TREE: SessionSourceDescriptor["provenance"] = { kind: "codex-rollout", sessionTreeId: "tree-1", historyMode: "paginated" };

function descriptor(overrides: Partial<SessionSourceDescriptor> = {}): SessionSourceDescriptor {
  return {
    sourceId: "source-1",
    harness: "codex",
    format: "codex-rollout",
    formatVersion: null,
    namespace: "host-a",
    path: "/synthetic/session.jsonl",
    conversation: { harness: "codex", namespace: "host-a", nativeId: "thread-1" },
    provenance: TREE,
    ...overrides,
  };
}

/** Emits each located line as an observation, so the test sees exactly what the stream fed it. */
const echoDecoder: SessionFormatDecoder<never> = {
  decoderId: "echo",
  checkpointVersion: "1",
  readText: () => Promise.resolve(null),
  async decode({ source: from, lines, resume }, emit) {
    for await (const line of lines) {
      emit({
        kind: "unknown",
        nativeKind: "line",
        value: line.raw,
        id: { sourceId: from.sourceId, byteOffset: line.evidence.byteOffset, subrecordIndex: 0 },
        conversation: from.conversation,
        historyOrigin: null,
        timestamp: null,
        evidence: { line: line.evidence, subrecord: { index: 0, path: [] } },
      });
    }
    return { resumeBoundary: resume.emitFrom, checkpoint: null };
  },
};

async function collect(options: ReadSessionObservationOptions = {}, decoder = echoDecoder) {
  const observations: NormalizedSessionObservation[] = [];
  let result: SessionObservationReadResult | undefined;
  for await (const observation of streamObservations(source, decoder, options, (done) => (result = done))) {
    observations.push(observation);
  }
  return { observations, result };
}

describe("streamObservations", () => {
  it("feeds the decoder every line with its byte position and hash", async () => {
    const { observations, result } = await collect();

    expect(observations.map((o) => o.evidence.line)).toEqual(
      LINES.map((raw, i) => ({ sourceId: "source-1", byteOffset: i * LINE_BYTES, byteLength: raw.length, contentHash: hashLine(raw), lineNumber: i + 1, nativeOrdinal: null })),
    );
    expect(result).toMatchObject({ startByteOffset: 0, restartedFromZero: false });
  });

  it("stops after the line that reaches untilByteOffset", async () => {
    const { observations } = await collect({ untilByteOffset: 2 * LINE_BYTES });

    expect(observations.map((o) => o.kind === "unknown" && o.value)).toEqual(LINES.slice(0, 2));
  });

  it("resumes from a boundary whose prefix is unchanged", async () => {
    const from = { byteOffset: LINE_BYTES, prefixHash: await prefixHash(source.path, LINE_BYTES) };

    const { result } = await collect({ from });

    expect(result).toEqual({ startByteOffset: LINE_BYTES, resumeBoundary: from, restartedFromZero: false });
  });

  it("restarts from zero when the prefix was rewritten", async () => {
    const { result } = await collect({ from: { byteOffset: LINE_BYTES, prefixHash: "stale" } });

    expect(result).toMatchObject({ startByteOffset: 0, restartedFromZero: true });
  });

  it("surfaces a decoder failure to the consumer", async () => {
    const failing: SessionFormatDecoder<never> = { ...echoDecoder, decode: () => Promise.reject(new Error("bad record")) };

    await expect(collect({}, failing)).rejects.toThrow("bad record");
  });

  it("lets a consumer stop early without waiting for the rest", async () => {
    const seen: unknown[] = [];
    for await (const observation of streamObservations(source, echoDecoder, {})) {
      seen.push(observation);
      break;
    }

    expect(seen).toHaveLength(1);
  });
});

const select = (path: readonly (string | number)[], textIndex?: number): SourceTextLocator["selector"] => ({ kind: "subrecord-text", path, textIndex });

const locator = (overrides: Partial<SessionSourceDescriptor> = {}): SourceTextLocator => ({
  source: descriptor(overrides),
  evidence: {
    line: { sourceId: "source-1", byteOffset: 0, byteLength: 1, contentHash: "h", lineNumber: 1, nativeOrdinal: null },
    subrecord: { index: 0, path: [] },
  },
  selector: select([]),
});

describe("resolveSource", () => {
  it("follows a source that moved, matching on identity alone", () => {
    const moved = descriptor({ path: "/synthetic/archive/session.jsonl" });

    expect(resolveSource(locator(), [moved])).toBe(moved);
  });

  it("uses the locator's own snapshot without fresh sources", () => {
    const own = locator();

    expect(resolveSource(own)).toBe(own.source);
  });

  it("refuses an ambiguous identity", () => {
    expect(resolveSource(locator(), [descriptor(), descriptor({ path: "/synthetic/copy.jsonl" })])).toBeNull();
  });

  it("refuses a source from another session tree", () => {
    const other = descriptor({ provenance: { kind: "codex-rollout", sessionTreeId: "tree-2", historyMode: "paginated" } });

    expect(resolveSource(locator(), [other])).toBeNull();
  });

  it("refuses a locator whose line belongs to another source", () => {
    expect(resolveSource(locator({ sourceId: "source-2" }))).toBeNull();
  });
});

describe("selectedText", () => {
  const record = { payload: { content: [{ text: "first" }, { text: "x".repeat(SPAN_TEXT_CAP + 1) }] } };

  it("reads the text under a path of keys and indexes", () => {
    expect(selectedText(record, select(["payload", "content", 0]))).toBe("first");
  });

  it("caps the one leaf picked by textIndex", () => {
    expect(selectedText(record, select(["payload", "content"], 1))).toHaveLength(SPAN_TEXT_CAP);
  });

  it("answers null when the path or the leaf is missing", () => {
    expect(selectedText(record, select(["payload", "absent"]))).toBeNull();
    expect(selectedText(record, select(["payload", "content"], 9))).toBeNull();
  });
});
