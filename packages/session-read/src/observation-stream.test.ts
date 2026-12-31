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

function descriptor(overrides: Partial<SessionSourceDescriptor> = {}): SessionSourceDescriptor {
  return {
    sourceId: "source-1",
    harness: "codex",
    format: "codex-rollout",
    namespace: "host-a",
    path: "/synthetic/session.jsonl",
    conversation: { harness: "codex", namespace: "host-a", nativeId: "thread-1" },
    provenance: { kind: "codex-rollout", sessionTreeId: "tree-1" },
    ...overrides,
  } as SessionSourceDescriptor;
}

/** Emits each located line's evidence as an observation, so the test sees exactly what the stream fed it. */
const echoDecoder: SessionFormatDecoder<never> = {
  async decode(request, emit) {
    for await (const line of request.lines) await emit({ ...line.evidence, raw: line.raw } as unknown as NormalizedSessionObservation);
    return { resumeBoundary: request.resume.emitFrom, checkpoint: null };
  },
} as SessionFormatDecoder<never>;

async function collect(options: ReadSessionObservationOptions = {}, decoder = echoDecoder) {
  const observations: Array<Record<string, unknown>> = [];
  let result: SessionObservationReadResult | undefined;
  for await (const observation of streamObservations(source, decoder, options, (done) => (result = done))) {
    observations.push(observation as unknown as Record<string, unknown>);
  }
  return { observations, result };
}

describe("streamObservations", () => {
  it("feeds the decoder every line with its byte position and hash", async () => {
    const { observations, result } = await collect();

    expect(observations).toEqual(
      LINES.map((raw, i) => ({ sourceId: "source-1", byteOffset: i * LINE_BYTES, byteLength: raw.length, contentHash: hashLine(raw), lineNumber: i + 1, nativeOrdinal: null, raw })),
    );
    expect(result).toMatchObject({ startByteOffset: 0, restartedFromZero: false });
  });

  it("stops after the line that reaches untilByteOffset", async () => {
    const { observations } = await collect({ untilByteOffset: 2 * LINE_BYTES });

    expect(observations.map((o) => o.raw)).toEqual(LINES.slice(0, 2));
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
    const failing = { decode: () => Promise.reject(new Error("bad record")) } as unknown as SessionFormatDecoder<never>;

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

const locator = (overrides: Partial<SessionSourceDescriptor> = {}): SourceTextLocator =>
  ({ source: descriptor(overrides), evidence: { line: { sourceId: "source-1" } } }) as unknown as SourceTextLocator;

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
    const other = descriptor({ provenance: { kind: "codex-rollout", sessionTreeId: "tree-2" } as SessionSourceDescriptor["provenance"] });

    expect(resolveSource(locator(), [other])).toBeNull();
  });

  it("refuses a locator whose line belongs to another source", () => {
    expect(resolveSource(locator({ sourceId: "source-2" }))).toBeNull();
  });
});

describe("selectedText", () => {
  const record = { payload: { content: [{ text: "first" }, { text: "x".repeat(SPAN_TEXT_CAP + 1) }] } };

  it("reads the text under a path of keys and indexes", () => {
    expect(selectedText(record, { path: ["payload", "content", 0] })).toBe("first");
  });

  it("caps the one leaf picked by textIndex", () => {
    expect(selectedText(record, { path: ["payload", "content"], textIndex: 1 })).toHaveLength(SPAN_TEXT_CAP);
  });

  it("answers null when the path or the leaf is missing", () => {
    expect(selectedText(record, { path: ["payload", "absent"] })).toBeNull();
    expect(selectedText(record, { path: ["payload", "content"], textIndex: 9 })).toBeNull();
  });
});
