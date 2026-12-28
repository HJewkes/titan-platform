import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { encodeWav } from "@titan-design/speech-tts";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { seededRandom } from "../corpus/noise.js";
import { readBargeRule } from "./barge.js";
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
  /** The echo's gain in the probe mic: 0.5 raw, lower where voice processing cancels it. */
  micEcho?: number;
  /** The owner clip's gain in the probe mic. */
  micOwner?: number;
  /** Where the mic (and AEC3's output) end, in render samples: a detector stop brings the end chirp forward. */
  micEndIdx?: number;
  take?: { id: string; type: string; condition: string; vad?: string };
}

const INTERRUPTION = { id: "t1-interruption", type: "interruption", condition: "none" };

/**
 * The scorer's alignments are FFTs over a whole take, rounded up to a power of two, so the take is kept just short
 * enough for half the size an 8 s reply needs. The echo warm-up shrinks with it: see `writeRule`.
 */
const REPLY_MS = 3500;
const OWNER_AT_MS = 1500;
const WARMUP_MS = 1000;

/** Render-counter layout of one take: start chirp, gap, reply, gap, end chirp. */
const LAYOUT = (() => {
  const startIdx = 4800;
  const replyStart = startIdx + ms(20) + ms(500);
  const replyEnd = replyStart + ms(REPLY_MS);
  const endIdx = replyEnd + ms(500);
  const ownerRen = replyStart + ms(OWNER_AT_MS);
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
  const take = scene.take ?? INTERRUPTION;
  const ref = renderStream(babble(ms(REPLY_MS), 3, take.type === "ownerOnly" ? 0 : 0.4));
  const owner = ownerClip();
  const witness = new Float32Array(endIdx - startIdx + scene.lag + ms(600));
  const noise = seededRandom(11);
  for (let i = 0; i < witness.length; i++) witness[i] = 0.001 * (noise() * 2 - 1);
  ref.forEach((v, i) => (witness[i + scene.lag]! += scene.echoGain * v));
  owner.forEach((v, i) => (witness[ownerRen - startIdx + scene.lag + PLAYER_DELAY + i]! += 0.3 * v));
  const mic = Float32Array.from(ref, (v) => v * (scene.micEcho ?? 0.5));
  owner.forEach((v, i) => (mic[ownerRen - startIdx + PLAYER_DELAY + i]! += (scene.micOwner ?? 0.25) * v));
  const micKept = mic.subarray(0, (scene.micEndIdx ?? endIdx + ms(20)) - startIdx);
  await mkdir(dir, { recursive: true });
  const wav = (samples: Float32Array) => encodeWav({ samples, sampleRate: RATE });
  await writeFile(join(dir, "ref.wav"), wav(ref));
  await writeFile(join(dir, "mic.wav"), wav(micKept));
  await writeFile(join(dir, "witness.wav"), wav(witness));
  if (scene.aec3) {
    const { delay, gain } = scene.aec3;
    await writeFile(join(dir, "aec3.wav"), wav(Float32Array.from({ length: micKept.length }, (_, i) => gain * (micKept[i - delay] ?? 0))));
  }
  const stream = { firstIdx: startIdx, droppedSamples: 0, sampleRate: RATE };
  const meta = {
    take: { replyId: take.type === "ownerOnly" ? undefined : "r", replyMs: REPLY_MS, ownerId: "owner/a", onsetMs: OWNER_AT_MS, volume: "mid", ...take },
    streams: { ref: { file: "ref.wav", counter: "render", ...stream }, mic: { file: "mic.wav", counter: "capture", ...stream }, witness: { file: "witness.wav", counter: "witness" } },
    chirps: { startIdx, endIdx },
    clockOffsetsNs: [],
    void: [],
    ownerStart: { clip: "owner/a", renIdx: ownerRen, hrtimeNs: "0", pid: null },
  };
  await writeFile(join(dir, "take.json"), JSON.stringify(meta));
  await writeFile(join(dir, "log.jsonl"), `${logLines().map((l) => l.replaceAll("t1-interruption", take.id)).join("\n")}\n`);
}

let root: string;
let rule: string;

/** The shipped barge-in rule with only the echo warm-up shortened, so the short reply still has windows after it. */
async function writeRule(path: string): Promise<void> {
  const shipped = readBargeRule();
  await writeFile(path, JSON.stringify({ ...shipped, score: { ...shipped.score, echoWarmupMs: WARMUP_MS } }));
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "rig-score-"));
  rule = join(root, "rule.json");
  await writeRule(rule);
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
const Vads = z.looseObject({ vad: z.string().nullable(), detectorVad: z.string().nullable(), echo: z.looseObject({ aec3: z.unknown().optional() }) });
const Stats = z.looseObject({ p50: Num.optional(), n: Num });
const NearEnd = z.object({ referenceDb: Stats, attenuationDb: z.object({ mic: Stats, aec3: Stats }) }).loose();
const VpWitness = z.looseObject({ derivation: z.string(), main: z.looseObject({ erleDb: Stats }) });
const nearEndOf = (json: object) => NearEnd.parse(z.looseObject({ nearEnd: z.unknown() }).parse(json).nearEnd);
const vpOf = (json: object) => VpWitness.parse(z.looseObject({ echo: z.looseObject({ vpWitness: z.unknown() }) }).parse(json).echo.vpWitness);

const OWNER_ONLY = { id: "t2-ownerOnly", type: "ownerOnly", condition: "none" };

/** Writes a run of the given scenes under a name ending in its condition, and returns its directory. */
async function writeRun(condition: string, scenes: Scene[], extraTakes: object[] = [], vad?: string): Promise<string> {
  const run = join(root, `2026-12-12T00-00-00-000Z-${condition}-mid`);
  for (const scene of scenes) await writeTake(join(run, (scene.take ?? INTERRUPTION).id), scene);
  const takes = [...scenes.map((scene) => ({ id: (scene.take ?? INTERRUPTION).id, vad })), ...extraTakes];
  await writeFile(join(run, "takes.json"), JSON.stringify({ seed: 1, row: "smoke", volume: { id: "mid", volume: 50 }, condition, vad, takes }));
  return run;
}

type Scored = { json: z.infer<typeof Report>; md: string; lines: string[] };
type Raw = { json: object; md: string; lines: string[] };

async function scoreRun(run: string, args: string[] = ["--vad", "none"], deps: { speech?: () => Promise<{ p: number[]; frameUs: number }> } = {}): Promise<Raw> {
  const lines: string[] = [];
  const program = new Command().exitOverride();
  addScoreCommand(program.command("rig"), { write: (l) => lines.push(l), clip: () => Promise.resolve(ownerClip()), ...deps });
  await program.parseAsync(["rig", "score", "--run", run, "--out", join(root, "out"), "--rule", rule, ...args], { from: "user" });
  const out = join(root, "out", basename(run));
  return { json: z.looseObject({}).parse(JSON.parse(await readFile(join(out, "report.json"), "utf8"))), md: await readFile(join(out, "report.md"), "utf8"), lines };
}

async function score(scene: Scene, extraTakes: object[] = []): Promise<Scored> {
  const { json, ...rest } = await scoreRun(await writeRun("none", [scene], extraTakes));
  return { json: Report.parse(json), ...rest };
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

describe("rig score inputs from the run", () => {
  it("scores with the VAD row the takes recorded when --vad is left out", async () => {
    const run = await writeRun("none", [BASE], [], "v6.3");
    const speech = () => Promise.resolve({ p: [0], frameUs: 32_000 });

    const json = Vads.parse((await scoreRun(run, [], { speech })).json);

    expect(json.vad).toBe("v6.3");
    expect(json.detectorVad).toBe("v6.3");
  });

  it("refuses a --vad that disagrees with the row the takes recorded", async () => {
    const run = await writeRun("none", [BASE], [], "v4");

    await expect(scoreRun(run, ["--vad", "v6.3"])).rejects.toThrow("--vad v6.3 disagrees with the VAD row v4 the takes recorded");
  });

  it("gives the none run no near-end attenuation against its own owner-only level", async () => {
    const bypass = await writeRun("none", [BASE, { ...BASE, take: OWNER_ONLY }]);

    const own = nearEndOf((await scoreRun(bypass)).json);

    expect(own.attenuationDb.mic.p50).toBeCloseTo(0, 1);
  });

  it("gives near-end attenuation against the none run's owner-only level: 0 dB raw, 20 dB where AEC3 takes 20 dB off", async () => {
    const bypass = await writeRun("none", [{ ...BASE, take: OWNER_ONLY }]);
    const aec3Take = { ...INTERRUPTION, condition: "aec3" };
    const run = await writeRun("aec3", [{ ...BASE, aec3: { delay: 430, gain: 0.1 }, take: aec3Take }]);

    const { json, md } = await scoreRun(run, ["--vad", "none", "--bypass", bypass]);

    const nearEnd = nearEndOf(json);
    expect(nearEnd.referenceDb.p50).toBeCloseTo(20 * Math.log10(0.25), 1);
    expect(nearEnd.attenuationDb.mic.p50).toBeCloseTo(0, 1);
    expect(nearEnd.attenuationDb.aec3.p50).toBeCloseTo(20, 1);
    expect(md).toContain("| Near-end attenuation dB in double talk against the none owner-only level, aec3 p50 |");
  });

  it("reads the same near-end level when a stop ends the take halfway through the owner's speech", async () => {
    const bypass = await writeRun("none", [{ ...BASE, take: OWNER_ONLY }]);
    const micEndIdx = LAYOUT.ownerRen + PLAYER_DELAY + OWNER_LEAD + ms(500);
    const aec3Take = { ...INTERRUPTION, condition: "aec3" };
    const run = await writeRun("aec3", [{ ...BASE, aec3: { delay: 430, gain: 0.1 }, micEndIdx, take: aec3Take }]);

    const nearEnd = nearEndOf((await scoreRun(run, ["--vad", "none", "--bypass", bypass])).json);

    expect(Math.abs(nearEnd.attenuationDb.mic.p50!)).toBeLessThan(0.2);
    expect(Math.abs(nearEnd.attenuationDb.aec3.p50! - 20)).toBeLessThan(0.2);
  });

  it("gives VP's ERLE from the witness scaled by the bypass twin's gain, in its own labelled row", async () => {
    const bypass = await writeRun("none", [BASE]);
    const vpTake = { ...INTERRUPTION, condition: "vp" };
    const run = await writeRun("vp", [{ ...BASE, micEcho: 0.05, take: vpTake }]);

    const { json, md } = await scoreRun(run, ["--vad", "none", "--bypass", bypass]);

    const vp = vpOf(json);
    expect(vp.derivation).toBe("witness x bypass gain (level-based, approximate)");
    expect(vp.main.erleDb.p50).toBeCloseTo(20, 0);
    expect(Vads.parse(json).echo.aec3).toBeUndefined();
    expect(md).toContain("| vp ERLE dB p50 / p10 after warm-up, witness x bypass gain (level-based, approximate) |");
    expect(md).toMatch(/\| mic ERLE dB p50 \/ p10, after warm-up \| – \/ –/);
  });

  it("refuses a bypass run that is not the none run at the same volume", async () => {
    const vpRun = await writeRun("vp", [{ ...BASE, take: { ...INTERRUPTION, condition: "vp" } }]);

    await expect(scoreRun(vpRun, ["--vad", "none", "--bypass", vpRun])).rejects.toThrow("--bypass must be a none run, not vp");
  });
});
