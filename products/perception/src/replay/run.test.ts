import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { Clip, Emit, ReplayEvent } from "@titan-design/media-replay";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { runCli } from "../cli.js";
import { fakeFfmpeg, fakeSpeech } from "../corpus/fixtures.test-helpers.js";
import type { ReplayCliDeps } from "./cli.js";
import { memoryLoader, RATE, syntheticClip, toneTurns } from "./fixtures.test-helpers.js";
import { eventsByClip } from "./log.js";
import { loadPipeline, pipelineNames, turnRoles } from "./pipelines/index.js";
import { buildReport, reportMarkdown } from "./report.js";
import { replayClips } from "./run.js";
import { scoreSets } from "./score.js";

const DURATION_US = 3_000_000;
const ReportFile = z.object({ mode: z.string(), pipeline: z.string(), params: z.object({ id: z.string() }).optional(), rows: z.array(z.unknown()) });
const PhraseReport = z.object({ rows: z.array(z.object({ keyword: z.object({ phrases: z.array(z.object({ phrase: z.string() })) }) })) });
const TailEvent = z.object({ attrs: z.record(z.string(), z.unknown()).optional() });

function twoTurnClip(gapUs: number): { clip: Clip; samples: Float32Array } {
  const turns = [
    { t0_us: 300_000, t1_us: 1_000_000, end: "pause" as const },
    { t0_us: 1_000_000 + gapUs, t1_us: 1_800_000 + gapUs, end: "complete" as const },
  ];
  const clip = syntheticClip({ id: "gen-turns/two", set: "gen-turns", durationUs: DURATION_US, labels: { turns } });
  return { clip, samples: toneTurns(turns, DURATION_US) };
}

async function replayEnergy(clips: readonly { clip: Clip; samples: Float32Array }[]): Promise<ReplayEvent[]> {
  return replayClips({
    clips: clips.map((c) => c.clip),
    load: memoryLoader(new Map(clips.map((c) => [c.clip.id, { audio: { samples: c.samples, sampleRate: RATE } }]))),
    pipeline: loadPipeline("energy-endpointer"),
    realtime: false,
  });
}

describe("replay run with the energy endpointer", () => {
  it("closes the complete turn of a two-turn clip and not the 400 ms pause", async () => {
    const two = twoTurnClip(400_000);

    const events = await replayEnergy([two]);
    const [row] = scoreSets([two.clip], eventsByClip(events), []);

    expect(row).toMatchObject({ set: "gen-turns", origin: "generated", clips: 1, endOfTurnRecall: 1, earlyCloses: 0, pauses: 1 });
    expect(row!.latencyMs.n).toBe(1);
  });

  it("counts an early close when the pause is longer than its 700 ms silence", async () => {
    const two = twoTurnClip(900_000);

    const [row] = scoreSets([two.clip], eventsByClip(await replayEnergy([two])), []);

    expect(row).toMatchObject({ endOfTurnRecall: 1, earlyCloses: 1, pauses: 1 });
  });

  it("reports generated and human clips in separate rows, never pooled", async () => {
    const generated = twoTurnClip(400_000);
    const human = { clip: { ...twoTurnClip(400_000).clip, id: "human/two", set: "human-turns", source: syntheticClip({ id: "h", set: "h", durationUs: 1, labels: {}, human: true }).source }, samples: generated.samples };

    const rows = scoreSets([generated.clip, human.clip], eventsByClip(await replayEnergy([generated, human])), []);

    expect(rows.map((r) => [r.set, r.origin, r.clips])).toEqual([
      ["gen-turns", "generated", 1],
      ["human-turns", "human", 1],
    ]);
  });
});

describe("replay report", () => {
  const meta = { pipeline: "p", mode: "realtime" as const, machine: "m", gitSha: "s", manifestSha256: "h" };
  const frame = (latenessMs: number): ReplayEvent => ({ kind: "frame", clip_t_us: 0, host_ns: "1", attrs: { track: "audio", lateness_ns: String(latenessMs * 1_000_000) } });

  it("flags a run whose frame lateness p99 is over 5 ms as not real-time", () => {
    const late = buildReport(meta, [], Array.from({ length: 100 }, () => frame(6)));
    const onTime = buildReport(meta, [], Array.from({ length: 100 }, () => frame(1)));

    expect(late.realtimeOk).toBe(false);
    expect(reportMarkdown(late)).toContain("**not real-time**");
    expect(onTime.realtimeOk).toBe(true);
  });
});

function cliDeps(tracks: Map<string, Float32Array>, lines: string[]): ReplayCliDeps {
  return {
    write: (line) => lines.push(line),
    env: {},
    stdout: new PassThrough(),
    gitSha: () => Promise.resolve("0".repeat(40)),
    loader: () => memoryLoader(new Map([...tracks].map(([id, samples]) => [id, { audio: { samples, sampleRate: RATE } }]))),
    pipeline: loadPipeline,
  };
}

describe("titan-perception replay", () => {
  it("runs a set, writes the log and report, and re-scores the log to the same row", async () => {
    const dir = mkdtempSync(join(tmpdir(), "replay-cli-"));
    const two = twoTurnClip(400_000);
    const manifest = join(dir, "manifest.json");
    writeFileSync(manifest, JSON.stringify({ version: 1, clips: [two.clip] }));
    const lines: string[] = [];
    const corpus = { write: () => undefined, run: fakeFfmpeg, speechSteps: () => Promise.resolve(fakeSpeech()), env: {} };
    const deps = cliDeps(new Map([[two.clip.id, two.samples]]), lines);
    const out = join(dir, "run");

    const ran = await runCli(["replay", "run", "--set", "gen-turns", "--pipeline", "energy-endpointer", "--manifest", manifest, "--out", out], deps.write, deps.write, corpus, deps);
    const scored = await runCli(["replay", "score", "--log", join(out, "events.jsonl"), "--manifest", manifest, "--out", join(dir, "score")], deps.write, deps.write, corpus, deps);

    expect([ran, scored]).toEqual([0, 0]);
    const report = ReportFile.parse(JSON.parse(readFileSync(join(out, "report.json"), "utf8")));
    const rescored = ReportFile.parse(JSON.parse(readFileSync(join(dir, "score", "report.json"), "utf8")));
    expect(report.mode).toBe("fast");
    expect(report.rows).toMatchObject([{ set: "gen-turns", endOfTurnRecall: 1, earlyCloses: 0 }]);
    expect(rescored.rows).toEqual(report.rows);
  });

  it("re-scores a kept log under the pipeline, params row and mode it was run with", async () => {
    const dir = mkdtempSync(join(tmpdir(), "replay-rescore-"));
    const two = twoTurnClip(400_000);
    const manifest = join(dir, "manifest.json");
    writeFileSync(manifest, JSON.stringify({ version: 1, clips: [two.clip] }));
    const deps = cliDeps(new Map([[two.clip.id, two.samples]]), []);
    const corpus = { write: () => undefined, run: fakeFfmpeg, speechSteps: () => Promise.resolve(fakeSpeech()), env: {} };
    const run = ["replay", "run", "--set", "gen-turns", "--pipeline", "energy-endpointer", "--manifest", manifest, "--out", join(dir, "run")];
    const score = ["replay", "score", "--log", join(dir, "run", "events.jsonl"), "--manifest", manifest, "--out", join(dir, "score")];
    const identity = ["--pipeline", "energy-endpointer", "--params", "energy-700", "--mode", "fast"];

    try {
      expect(await runCli(run, deps.write, deps.write, corpus, deps)).toBe(0);
      expect(await runCli([...score, ...identity], deps.write, deps.write, corpus, deps)).toBe(0);
      const rescored = ReportFile.parse(JSON.parse(readFileSync(join(dir, "score", "report.json"), "utf8")));
      expect(rescored).toMatchObject({ pipeline: "energy-endpointer", mode: "fast", params: { id: "energy-700" } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  async function tailFrames(extra: readonly string[]): Promise<number> {
    const dir = mkdtempSync(join(tmpdir(), "replay-tail-"));
    const two = twoTurnClip(400_000);
    const manifest = join(dir, "manifest.json");
    writeFileSync(manifest, JSON.stringify({ version: 1, clips: [two.clip] }));
    const deps = { ...cliDeps(new Map([[two.clip.id, two.samples]]), []), pipeline: () => loadPipeline("energy-endpointer") };
    const corpus = { write: () => undefined, run: fakeFfmpeg, speechSteps: () => Promise.resolve(fakeSpeech()), env: {} };
    const out = join(dir, "run");

    try {
      expect(await runCli(["replay", "run", "--set", "gen-turns", "--manifest", manifest, "--out", out, ...extra], deps.write, deps.write, corpus, deps)).toBe(0);
      const events = readFileSync(join(out, "events.jsonl"), "utf8").trim().split("\n").map((line) => TailEvent.parse(JSON.parse(line)));
      return events.filter((e) => e.attrs?.tail === true).length;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("appends the params row's tail silence, so smart-turn's 3.0 s fallback can fire inside it", async () => {
    const frames = await tailFrames(["--pipeline", "smart-turn", "--params", "smart-turn-200"]);

    expect(frames * 20_000).toBe(4_000_000);
  });

  it("lets --tail-ms override the row, and keeps 1.5 s for a run that asks for neither", async () => {
    const flagged = await tailFrames(["--pipeline", "smart-turn", "--params", "smart-turn-200", "--tail-ms", "2000"]);
    const plain = await tailFrames(["--pipeline", "energy-endpointer", "--params", "energy-700"]);

    expect([flagged * 20_000, plain * 20_000]).toEqual([2_000_000, 1_500_000]);
  });

  it("disposes a pipeline whose model fails to get ready, so no sidecar outlives the failed run", async () => {
    const dir = mkdtempSync(join(tmpdir(), "replay-ready-"));
    const two = twoTurnClip(400_000);
    const manifest = join(dir, "manifest.json");
    writeFileSync(manifest, JSON.stringify({ version: 1, clips: [two.clip] }));
    let disposed = 0;
    const failing = () => ({ ...loadPipeline("energy-endpointer"), ready: Promise.reject(new Error("model process exited")), dispose: () => Promise.resolve(void (disposed += 1)) });
    const deps = { ...cliDeps(new Map([[two.clip.id, two.samples]]), []), pipeline: failing };
    const corpus = { write: () => undefined, run: fakeFfmpeg, speechSteps: () => Promise.resolve(fakeSpeech()), env: {} };

    try {
      const code = await runCli(["replay", "run", "--set", "gen-turns", "--pipeline", "energy-endpointer", "--manifest", manifest, "--out", join(dir, "run")], deps.write, deps.write, corpus, deps);
      expect([code, disposed]).toEqual([1, 1]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("lists per-phrase recall for only the params row's own phrases", async () => {
    const dir = mkdtempSync(join(tmpdir(), "replay-phrases-"));
    const keywordClip = (id: string, phrase: string) =>
      syntheticClip({ id, set: "gen-keyword", durationUs: 1_000_000, labels: { events: [{ t_us: 200_000, kind: "keyword", attrs: { phrase } }] } });
    const clips = [keywordClip("gen-keyword/a/coach", "coach"), keywordClip("gen-keyword/a/hey-coach", "hey coach")];
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ version: 1, clips }));
    const wakeOnCoach = { create: (emit: Emit) => ({ push: () => undefined, flush: () => emit("wake", { phrase: "coach" }) }), dispose: () => Promise.resolve() };
    const deps = { ...cliDeps(new Map(clips.map((c) => [c.id, new Float32Array(RATE)])), []), pipeline: () => wakeOnCoach };
    const corpus = { write: () => undefined, run: fakeFfmpeg, speechSteps: () => Promise.resolve(fakeSpeech()), env: {} };
    const args = ["replay", "run", "--set", "gen-keyword", "--pipeline", "kws", "--params", "kws-coach-t25", "--manifest", join(dir, "manifest.json"), "--out", join(dir, "run")];

    try {
      expect(await runCli(args, deps.write, deps.write, corpus, deps)).toBe(0);
      const report = PhraseReport.parse(JSON.parse(readFileSync(join(dir, "run", "report.json"), "utf8")));
      expect(report.rows.map((r) => r.keyword.phrases.map((p) => p.phrase))).toEqual([["coach"]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("replay run with a pipeline that reserves clips", () => {
  it("never replays or scores a clip the pipeline calibrates on", async () => {
    const dir = mkdtempSync(join(tmpdir(), "replay-reserved-"));
    const clip = (id: string) => syntheticClip({ id, set: "gen-keyword", durationUs: 1_000_000, labels: { events: [] } });
    const clips = [clip("gen-keyword/k01/calibration"), clip("gen-keyword/k05/scored")];
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ version: 1, clips }));
    const seen: string[] = [];
    const reserving = {
      create: (emit: Emit) => ({ push: () => undefined, flush: () => emit("wake", {}) }),
      dispose: () => Promise.resolve(),
      reserves: (c: Clip) => c.id.startsWith("gen-keyword/k01/"),
    };
    const deps = { ...cliDeps(new Map(clips.map((c) => [c.id, new Float32Array(RATE)])), seen), pipeline: () => reserving };
    const corpus = { write: () => undefined, run: fakeFfmpeg, speechSteps: () => Promise.resolve(fakeSpeech()), env: {} };
    const args = ["replay", "run", "--set", "gen-keyword", "--pipeline", "always-listening", "--manifest", join(dir, "manifest.json"), "--out", join(dir, "run")];

    try {
      expect(await runCli(args, deps.write, deps.write, corpus, deps)).toBe(0);
      expect(readFileSync(join(dir, "run", "clips.txt"), "utf8")).toBe("gen-keyword/k05/scored\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("pipeline turn roles", () => {
  it("names the turn roles of every pipeline, with only smart-turn a classifier", () => {
    const roles = pipelineNames().map((name) => [name, turnRoles(name)] as const);

    expect(roles.filter(([, r]) => r === undefined)).toEqual([]);
    expect(roles.filter(([, r]) => r?.classifier).map(([name]) => name)).toEqual(["smart-turn"]);
    expect(turnRoles("silence-timer")).toEqual({ endpointer: true, classifier: false });
  });

  it("makes sherpa-stt an endpointer only on the Silero segmenter, the one way it emits endpoint events", () => {
    expect(turnRoles("sherpa-stt", { endpoint: "segmenter" })?.endpointer).toBe(true);
    expect(turnRoles("sherpa-stt", { endpoint: "sherpa" })?.endpointer).toBe(false);
  });
});
