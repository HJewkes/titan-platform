import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeWav } from "@titan-design/speech-tts";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { seededRandom } from "../corpus/noise.js";
import { chirpSignal } from "./fake-probe.test-helpers.js";
import { addScoreCommand } from "./score.js";

const RATE = 48_000;
const BUFFER = 480;
const ms = (n: number): number => Math.round((n * RATE) / 1000);

/** A speech-like stand-in: noise in 40 ms bursts with 10 ms gaps, so alignment has one clear peak. */
function babble(samples: number, seed: number, amp: number): Float32Array {
  const random = seededRandom(seed);
  return Float32Array.from({ length: samples }, (_, i) => (i % ms(50) < ms(40) ? amp * (random() * 2 - 1) : 0));
}

/** An owner clip: 200 ms of silence, then 1 s of speech, so its speech starts at sample 9600. */
const OWNER_LEAD = ms(200);
const ownerClip = (): Float32Array => {
  const clip = new Float32Array(OWNER_LEAD + ms(1000));
  clip.set(babble(ms(1000), 7, 0.5), OWNER_LEAD);
  return clip;
};

interface Scene {
  /** Witness sample of the start chirp: how long the witness ran before it. */
  lag: number;
  echoGain: number;
  aec3: { delay: number; gain: number } | undefined;
}

/** Render-counter layout of one take: start chirp, gap, reply, gap, end chirp. */
const LAYOUT = (() => {
  const startIdx = 4800;
  const replyStart = startIdx + ms(20) + ms(500);
  const replyEnd = replyStart + ms(8000);
  const endIdx = replyEnd + ms(500);
  const ownerRen = replyStart + ms(4500);
  return { startIdx, replyStart, replyEnd, endIdx, ownerRen, duckIdx: ownerRen + ms(1000), stopIdx: ownerRen + ms(1600) };
})();
const DUCK_RAMP = ms(50);
const STOP_RAMP = ms(10);
/** The owner player starts this long after its render index; the scorer must find it acoustically. */
const PLAYER_DELAY = ms(180);

function gainAt(r: number): number {
  const { duckIdx, stopIdx } = LAYOUT;
  if (r < duckIdx) return 1;
  if (r < duckIdx + DUCK_RAMP) return 1 - (0.9 * (r - duckIdx + 1)) / DUCK_RAMP;
  if (r < stopIdx) return 0.1;
  if (r < stopIdx + STOP_RAMP) return 0.1 - (0.1 * (r - stopIdx + 1)) / STOP_RAMP;
  return 0;
}

function renderStream(reply: Float32Array): Float32Array {
  const { startIdx, replyStart, endIdx } = LAYOUT;
  const ref = new Float32Array(endIdx + ms(20) - startIdx);
  ref.set(chirpSignal(0.5), 0);
  ref.set(chirpSignal(0.5), endIdx - startIdx);
  for (let i = 0; i < reply.length; i++) ref[replyStart - startIdx + i]! += reply[i]! * gainAt(replyStart + i);
  return ref;
}

function logLines(): string[] {
  const { startIdx, replyStart, replyEnd, endIdx, duckIdx, stopIdx } = LAYOUT;
  const abs = (r: number) => 1_000_000_000n + BigInt(Math.round((r * 1e9) / RATE));
  const offset = 5_000_000_000n;
  const lines: object[] = [{ kind: "clk", abs: String(abs(0)), cont: String(abs(0) + offset), src: "timer" }];
  for (let idx = startIdx - BUFFER * 2; idx < endIdx + BUFFER * 4; idx += BUFFER) lines.push({ kind: "ren", hostAbs: String(abs(idx)), idx, n: BUFFER });
  lines.push(
    { kind: "evt", what: "chirp", idx: startIdx },
    { kind: "evt", what: "replyStart", id: "t1-interruption", idx: replyStart },
    { kind: "evt", what: "gain", idx: duckIdx, from: 1, to: 0.1, n: DUCK_RAMP },
    { kind: "detector", action: "duck", t: String(abs(duckIdx - ms(30)) + offset) },
    { kind: "evt", what: "gain", idx: stopIdx, from: 0.1, to: 0, n: STOP_RAMP },
    { kind: "evt", what: "stopped", zeroIdx: stopIdx + STOP_RAMP - 1 },
    { kind: "evt", what: "replyEnd", id: "t1-interruption", idx: replyEnd },
    { kind: "evt", what: "chirp", idx: endIdx },
  );
  return lines.map((l) => JSON.stringify({ t: "0", ...l }));
}

async function writeTake(dir: string, scene: Scene): Promise<void> {
  const { startIdx, endIdx, ownerRen } = LAYOUT;
  const ref = renderStream(babble(ms(8000), 3, 0.4));
  const owner = ownerClip();
  const witness = new Float32Array(endIdx - startIdx + scene.lag + ms(600));
  const noise = seededRandom(11);
  for (let i = 0; i < witness.length; i++) witness[i] = 0.001 * (noise() * 2 - 1);
  ref.forEach((v, i) => (witness[i + scene.lag]! += scene.echoGain * v));
  owner.forEach((v, i) => (witness[ownerRen - startIdx + scene.lag + PLAYER_DELAY + i]! += 0.3 * v));
  const mic = Float32Array.from(ref, (v) => v * 0.5);
  owner.forEach((v, i) => (mic[ownerRen - startIdx + PLAYER_DELAY + i]! += 0.25 * v));
  await mkdir(dir, { recursive: true });
  const wav = (samples: Float32Array) => encodeWav({ samples, sampleRate: RATE });
  await writeFile(join(dir, "ref.wav"), wav(ref));
  await writeFile(join(dir, "mic.wav"), wav(mic));
  await writeFile(join(dir, "witness.wav"), wav(witness));
  if (scene.aec3) {
    const { delay, gain } = scene.aec3;
    await writeFile(join(dir, "aec3.wav"), wav(Float32Array.from({ length: mic.length }, (_, i) => gain * (mic[i - delay] ?? 0))));
  }
  const stream = { firstIdx: startIdx, droppedSamples: 0, sampleRate: RATE };
  const meta = {
    take: { id: "t1-interruption", type: "interruption", replyId: "r", replyMs: 8000, ownerId: "owner/a", onsetMs: 4500, volume: "mid", condition: "none" },
    streams: { ref: { file: "ref.wav", counter: "render", ...stream }, mic: { file: "mic.wav", counter: "capture", ...stream }, witness: { file: "witness.wav", counter: "witness" } },
    chirps: { startIdx, endIdx },
    clockOffsetsNs: [],
    void: [],
    ownerStart: { clip: "owner/a", renIdx: ownerRen, hrtimeNs: "0", pid: null },
  };
  await writeFile(join(dir, "take.json"), JSON.stringify(meta));
  await writeFile(join(dir, "log.jsonl"), `${logLines().join("\n")}\n`);
}

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "rig-score-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const Num = z.number();
/** The report fields these tests read; everything else passes through. */
const Report = z.looseObject({
  perTake: z.array(z.looseObject({ stopLatencyMs: Num, duckLatencyMs: Num, replyCheckMs: Num, detectionMs: Num, actuationMs: Num, aec3LagSamples: Num.optional(), aec3LagMeasured: z.boolean().optional() })),
  barge: z.looseObject({ interruption: z.looseObject({ missedDuck: z.looseObject({ count: Num }) }) }),
  echo: z.looseObject({ aec3: z.looseObject({ main: z.looseObject({ erleDb: z.looseObject({ p50: Num }) }) }).optional() }),
  takes: z.looseObject({ listed: Num, scored: Num, missing: z.array(z.string()) }),
});

async function score(scene: Scene, extraTakes: object[] = []): Promise<{ json: z.infer<typeof Report>; md: string; lines: string[] }> {
  const run = join(root, "2026-12-12T00-00-00-000Z-none-mid");
  await writeTake(join(run, "t1-interruption"), scene);
  const takes = [{ id: "t1-interruption" }, ...extraTakes];
  await writeFile(join(run, "takes.json"), JSON.stringify({ seed: 1, row: "smoke", volume: { id: "mid", volume: 50 }, condition: "none", takes }));
  const lines: string[] = [];
  const program = new Command().exitOverride();
  addScoreCommand(program.command("rig"), { write: (l) => lines.push(l), clip: () => Promise.resolve(ownerClip()) });
  await program.parseAsync(["rig", "score", "--run", run, "--out", join(root, "out"), "--vad", "none"], { from: "user" });
  const out = join(root, "out", "2026-12-12T00-00-00-000Z-none-mid");
  return { json: Report.parse(JSON.parse(await readFile(join(out, "report.json"), "utf8"))), md: await readFile(join(out, "report.md"), "utf8"), lines };
}

const BASE: Scene = { lag: 7000, echoGain: 0.3, aec3: undefined };

describe("rig score", () => {
  it("gives the constructed stop and duck latency from the witness, through the chirp lag", async () => {
    const { ownerRen, duckIdx, stopIdx } = LAYOUT;
    const onsetW = ownerRen + BASE.lag - LAYOUT.startIdx + PLAYER_DELAY + OWNER_LEAD;
    const expectedStopMs = ((stopIdx + STOP_RAMP - 1 + BASE.lag - LAYOUT.startIdx - onsetW) * 1000) / RATE;
    const expectedDuckMs = ((duckIdx + DUCK_RAMP - 1 + BASE.lag - LAYOUT.startIdx - onsetW) * 1000) / RATE;

    const { json } = await score(BASE);

    const take = json.perTake[0]!;
    expect(take.stopLatencyMs).toBeCloseTo(expectedStopMs, 0);
    expect(Math.abs(take.stopLatencyMs - expectedStopMs)).toBeLessThan(1);
    expect(Math.abs(take.duckLatencyMs - expectedDuckMs)).toBeLessThan(1);
    expect(json.barge.interruption.missedDuck.count).toBe(0);
    expect(Math.abs(take.replyCheckMs)).toBeLessThan(0.5);
  });

  it("splits the duck into detection and actuation through the host clock", async () => {
    const { json } = await score(BASE);

    const take = json.perTake[0]!;
    expect(take.actuationMs).toBeCloseTo(30 + (DUCK_RAMP - 1) / 48, 0);
    expect(take.detectionMs + take.actuationMs).toBeCloseTo(take.duckLatencyMs, 3);
  });

  it("pairs AEC3 output with the mic after measuring its delay, so ERLE reads the true 20 dB", async () => {
    const { json } = await score({ ...BASE, aec3: { delay: 430, gain: 0.1 } });

    expect(json.perTake[0]!.aec3LagSamples).toBe(430);
    expect(json.perTake[0]!.aec3LagMeasured).toBe(true);
    expect(json.echo.aec3?.main.erleDb.p50).toBeCloseTo(20, 1);
  });

  it("lists takes that never ran as missing, and writes numbers and ids but no path", async () => {
    const { json, md, lines } = await score(BASE, [{ id: "t2-replyOnly" }]);

    expect(json.takes).toMatchObject({ listed: 2, scored: 1, missing: ["t2-replyOnly"] });
    for (const text of [JSON.stringify(json), md, ...lines]) expect(text).not.toContain(root);
    expect(md).toContain("| Stop latency ms p50 / p90 / p95 |");
  });
});
