import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { alignLag, clockMap, echoScore, speechBounds, type BargeTake, type BargeTakeKind, type EchoScore, type ReplySpan } from "@titan-design/media-replay";
import { resample } from "@titan-design/speech-stt";
import { decodeWav } from "@titan-design/speech-tts";
import { z } from "zod";
import { TAKE_AEC3, TAKE_MIC, TAKE_REFERENCE } from "./aec3-offline.js";
import type { BargeRule } from "./barge.js";
import { CHIRP_SAMPLES, PROBE_RATE } from "./probe.js";
import { TAKE_WITNESS } from "./take-recorder.js";

const Stream = z.looseObject({ firstIdx: z.number().int().nullable() });
const TakeMeta = z.looseObject({
  take: z.looseObject({
    id: z.string(),
    type: z.enum(["interruption", "stopWord", "backchannel", "replyOnly", "ownerOnly"]),
    replyId: z.string().optional(),
    ownerId: z.string().optional(),
    condition: z.string().optional(),
  }),
  streams: z.looseObject({ ref: Stream, mic: Stream, aec3: Stream.optional() }),
  chirps: z.object({ startIdx: z.number().int(), endIdx: z.number().int() }),
  void: z.array(z.string()),
  ownerStart: z.looseObject({ renIdx: z.number() }).optional(),
});
type TakeMeta = z.infer<typeof TakeMeta>;
const LogLine = z.looseObject({ t: z.string(), kind: z.string() });
type LogLine = z.infer<typeof LogLine>;

type ReplyType = Exclude<TakeMeta["take"]["type"], "ownerOnly">;
const KIND: Record<ReplyType, BargeTakeKind> = { interruption: "interruption", stopWord: "stop-word", backchannel: "backchannel", replyOnly: "reply-only" };
const W_RATE = PROBE_RATE;
const usOf = (samples: number): number => (samples * 1e6) / W_RATE;
const samplesOf = (ms: number): number => Math.round((ms * W_RATE) / 1000);
// Gains within this of the duck level count as reaching it; the probe's float gain need not hit -20 dB exactly.
const GAIN_EPS = 1e-4;
const RELIABLE_SECOND_PEAK = 0.5;

/** How a bypass take of a reply maps the witness onto the probe mic: level gain, and the render-to-mic delay. */
export interface BypassTwin {
  gainDb: number;
  lagSamples: number;
}

/** Owner clips as 48 kHz PCM, and per-frame speech probabilities of a 48 kHz stream; both injected in tests. */
export interface TakeScoreDeps {
  clip: (id: string) => Promise<Float32Array>;
  speech?: (pcm: Float32Array) => Promise<{ p: number[]; frameUs: number }>;
  /** The bypass twin of a reply at this run's volume, for the `vp` condition's witness-based ERLE. */
  bypass?: (replyId: string) => BypassTwin | undefined;
}

interface Take {
  meta: TakeMeta;
  log: LogLine[];
  ref: Float32Array;
  mic: Float32Array;
  witness: Float32Array;
  aec3: Float32Array | undefined;
}

async function readTrack(dir: string, name: string): Promise<Float32Array> {
  const audio = decodeWav(await readFile(join(dir, name)));
  return audio.sampleRate === W_RATE ? audio.samples : resample(audio, W_RATE).samples;
}

async function readTake(dir: string): Promise<Take> {
  const meta = TakeMeta.parse(JSON.parse(await readFile(join(dir, "take.json"), "utf8")));
  const lines = (await readFile(join(dir, "log.jsonl"), "utf8")).split("\n").filter((l) => l.trim() !== "");
  const log = lines.map((l) => LogLine.parse(JSON.parse(l)));
  const [ref, mic, witness] = await Promise.all([TAKE_REFERENCE, TAKE_MIC, TAKE_WITNESS].map((name) => readTrack(dir, name)));
  const aec3 = existsSync(join(dir, TAKE_AEC3)) ? await readTrack(dir, TAKE_AEC3) : undefined;
  return { meta, log, ref: ref!, mic: mic!, witness: witness!, aec3 };
}

const events = (log: readonly LogLine[], what: string): Record<string, unknown>[] => log.filter((l) => l.kind === "evt" && l.what === what);
const num = (value: unknown): number => z.number().parse(value);

/** Render index to witness sample, through the two chirps: offset from the first, drift from the pair. */
function renderMap(take: Take): { toW: (r: number) => number; startW: number; endW: number; secondPeak: number } {
  const { startIdx, endIdx } = take.meta.chirps;
  const at = startIdx - (take.meta.streams.ref.firstIdx ?? startIdx);
  const chirp = take.ref.subarray(at, at + CHIRP_SAMPLES);
  const span = endIdx - startIdx;
  const max = take.witness.length;
  const start = alignLag(chirp, take.witness, { maxLagSamples: max, to: Math.max(2 * CHIRP_SAMPLES, max - span + CHIRP_SAMPLES) });
  const guess = start.lag + span;
  const end = alignLag(chirp, take.witness, { maxLagSamples: max, from: Math.round(guess) - samplesOf(100), to: Math.round(guess) + CHIRP_SAMPLES + samplesOf(100) });
  const slope = (end.lag - start.lag) / span;
  return { toW: (r) => start.lag + (r - startIdx) * slope, startW: start.lag, endW: end.lag, secondPeak: Math.max(start.secondPeakRatio, end.secondPeakRatio) };
}

/** First render index at or below the duck gain, per ramp that crosses it from above, ramped linearly per sample. */
function duckIndices(log: readonly LogLine[], duckDb: number): number[] {
  const level = 10 ** (duckDb / 20) + GAIN_EPS;
  return events(log, "gain").flatMap((e) => {
    const [idx, from, to, n] = [num(e.idx), num(e.from), num(e.to), num(e.n)];
    if (from <= level || to > level) return [];
    const k = Math.min(n, Math.max(1, Math.ceil((n * (from - level)) / (from - to))));
    return [idx + k - 1];
  });
}

function replyRange(take: Take): { start: number; end: number } {
  const id = take.meta.take.id;
  const start = events(take.log, "replyStart").find((e) => e.id === id);
  const end = events(take.log, "replyEnd").find((e) => e.id === id);
  if (!start || !end) throw new Error(`take ${id}: no replyStart or replyEnd event in its log`);
  return { start: num(start.idx), end: num(end.idx) };
}

/** Where the owner's first speech lands on W: the clip's speech start plus where the clip aligns in the witness. */
function ownerOnset(take: Take, clip: Float32Array, toW: (r: number) => number, rule: BargeRule["score"]): { onsetW: number; secondPeak: number } {
  const bounds = speechBounds(clip, { frameSamples: rule.onsetFrameSamples, floorDb: rule.onsetFloorDb });
  if (!bounds) throw new Error(`take ${take.meta.take.id}: owner clip is silent`);
  const expected = Math.round(toW(take.meta.ownerStart!.renIdx));
  const window = { from: expected - samplesOf(100), to: expected + samplesOf(3000) + clip.length };
  const found = alignLag(clip, take.witness, { maxLagSamples: take.witness.length, ...window });
  return { onsetW: found.lag + bounds.start, secondPeak: found.secondPeakRatio };
}

/** The reply's own alignment against the chirp map, in ms: a check that the map holds inside the take. */
function replyCheckMs(take: Take, reply: { start: number; end: number }, toW: (r: number) => number): number {
  const firstIdx = take.meta.streams.ref.firstIdx ?? 0;
  const segment = take.ref.subarray(reply.start - firstIdx, Math.min(reply.end, take.meta.ownerStart?.renIdx ?? reply.end) - firstIdx);
  const expected = Math.round(toW(reply.start));
  const found = alignLag(segment, take.witness, { maxLagSamples: take.witness.length, from: expected - samplesOf(250), to: expected + segment.length + samplesOf(250) });
  return ((found.lag - toW(reply.start)) * 1000) / W_RATE;
}

/** Host time of a render index, from the `ren` buffer holding it. */
function renderHost(log: readonly LogLine[], r: number): bigint | undefined {
  const buffer = log.find((l) => l.kind === "ren" && num(l.idx) <= r && r < num(l.idx) + num(l.n));
  return buffer === undefined ? undefined : BigInt(z.string().parse(buffer.hostAbs)) + BigInt(Math.round(((r - num(buffer.idx)) * 1e9) / PROBE_RATE));
}

/** Detector decisions on W, through the host clock fitted to the chirps' render times; empty without clock pairs. */
function decisionsOnW(take: Take, chirpsW: { startW: number; endW: number }): { action: string; w: number }[] {
  const hosts = [renderHost(take.log, take.meta.chirps.startIdx), renderHost(take.log, take.meta.chirps.endIdx)];
  if (hosts[0] === undefined || hosts[1] === undefined) return [];
  const map = clockMap([{ host_ns: hosts[0], w: chirpsW.startW }, { host_ns: hosts[1], w: chirpsW.endW }], { sampleRate: W_RATE });
  let offset: bigint | undefined;
  const out: { action: string; w: number }[] = [];
  for (const line of take.log) {
    if (line.kind === "clk") offset = BigInt(z.string().parse(line.cont)) - BigInt(z.string().parse(line.abs));
    if (line.kind === "detector" && offset !== undefined) out.push({ action: z.string().parse(line.action), w: map.toW(BigInt(line.t) - offset) });
  }
  return out;
}

/** AEC3 output re-indexed onto the mic stream: measured on the take when the alignment is clear, else the rule's delay. */
function pairAec3(take: Take, rule: BargeRule["score"]): { paired: Float32Array; lag: number; measured: boolean } {
  const aec3 = take.aec3!;
  const found = alignLag(take.mic, aec3, { maxLagSamples: rule.maxAec3LagSamples });
  const measured = found.secondPeakRatio < RELIABLE_SECOND_PEAK && found.peak > 0;
  const offset = (take.meta.streams.mic.firstIdx ?? 0) - (take.meta.streams.aec3?.firstIdx ?? take.meta.streams.mic.firstIdx ?? 0);
  const lag = measured ? Math.round(found.lag) : rule.aec3LagSamples + offset;
  const paired = new Float32Array(take.mic.length);
  for (let i = 0; i < paired.length; i++) paired[i] = aec3[i + lag] ?? 0;
  return { paired, lag, measured };
}

/**
 * The owner clip's level in a stream, in dB against the clean clip, by projection onto it where it aligns. A take
 * ends at its end chirp, which a detector stop brings forward, so only the part of the clip the stream holds counts.
 */
function projectionDb(stream: Float32Array, clip: Float32Array, lag: number): number | undefined {
  let dot = 0;
  let energy = 0;
  const covered = Math.min(clip.length, stream.length - lag);
  for (let i = Math.max(0, -lag); i < covered; i++) {
    dot += stream[i + lag]! * clip[i]!;
    energy += clip[i]! * clip[i]!;
  }
  return energy > 0 ? 20 * Math.log10(Math.abs(dot / energy)) : undefined;
}

interface StreamEcho {
  echo: EchoScore;
  nearEndDb?: number;
}

export interface TakeScore {
  id: string;
  type: TakeMeta["take"]["type"];
  void: string[];
  /** Owner-only takes: the owner clip's level against the clean clip, with no reply under it. */
  ownerOnlyDb?: { mic: number; aec3?: number };
  /** `vp` only: raw echo estimated as the witness scaled by the bypass twin's gain; level-based, not sample-paired. */
  vp?: { echo: EchoScore; bypassGainDb: number };
  barge?: BargeTake;
  chirpSecondPeak?: number;
  onsetSecondPeak?: number;
  replyCheckMs?: number;
  /** Decision instant minus owner onset, and duck instant minus decision, for the decision that answered the onset. */
  detectionMs?: number;
  actuationMs?: number;
  mic?: StreamEcho;
  aec3?: StreamEcho & { lagSamples: number; lagMeasured: boolean };
}

async function streamEcho(stream: Float32Array, raw: Float32Array | undefined, spans: ReplySpan[], warmupUs: number, deps: TakeScoreDeps, rule: BargeRule["score"]): Promise<EchoScore> {
  const speech = deps.speech ? await deps.speech(stream) : undefined;
  const vad = speech && { ...speech, threshold: rule.speechThreshold };
  return echoScore({ raw, processed: stream, sampleRate: W_RATE, replyOnlySpans: spans, warmupUs, windowUs: rule.echoWindowMs * 1000, vad });
}

function answeringDecision(decisions: { action: string; w: number }[], onsetW: number, ducksW: number[], score: BargeRule["score"]): Pick<TakeScore, "detectionMs" | "actuationMs"> {
  const from = onsetW - samplesOf(score.preOnsetMs);
  const decision = decisions.find((d) => d.action !== "resume" && d.w >= from && d.w <= onsetW + samplesOf(score.duckWindowMs));
  if (!decision) return {};
  const duck = ducksW.find((w) => w >= decision.w);
  return { detectionMs: ((decision.w - onsetW) * 1000) / W_RATE, actuationMs: duck === undefined ? undefined : ((duck - decision.w) * 1000) / W_RATE };
}

/** The reply-only stretch before the owner starts, on the mic's sample count, and where its warm-up ends. */
function replyOnlySpan(take: Take, reply: { start: number; end: number }, rule: BargeRule["score"]): { start: number; end: number; spans: ReplySpan[]; warmupUs: number } {
  const micFirst = take.meta.streams.mic.firstIdx ?? 0;
  const start = reply.start - micFirst;
  const end = Math.min(reply.end, take.meta.ownerStart?.renIdx ?? reply.end) - micFirst;
  return { start, end, spans: [{ t0_us: usOf(start), t1_us: usOf(end) }], warmupUs: usOf(start) + rule.echoWarmupMs * 1000 };
}

/** The owner clip's level in a stream sample-paired with the mic, by projection where the clip aligns in the mic. */
function nearEndOf(take: Take, clip: Float32Array | undefined): (stream: Float32Array) => number | undefined {
  if (!clip) return () => undefined;
  const clipFrom = (take.meta.ownerStart?.renIdx ?? 0) - (take.meta.streams.mic.firstIdx ?? 0);
  const clipLag = Math.round(alignLag(clip, take.mic, { maxLagSamples: take.mic.length, from: clipFrom, to: clipFrom + samplesOf(3000) + clip.length }).lag);
  return (stream) => projectionDb(stream, clip, clipLag);
}

/** Residual echo on the reply-only stretch before the owner starts, and the owner's level, in the mic and in AEC3's output. */
async function echoParts(take: Take, reply: { start: number; end: number }, clip: Float32Array | undefined, deps: TakeScoreDeps, rule: BargeRule["score"]): Promise<Pick<TakeScore, "mic" | "aec3">> {
  const { spans, warmupUs } = replyOnlySpan(take, reply, rule);
  const nearEnd = nearEndOf(take, clip);
  const mic = { echo: await streamEcho(take.mic, undefined, spans, warmupUs, deps, rule), nearEndDb: nearEnd(take.mic) };
  if (!take.aec3) return { mic };
  const aec3 = pairAec3(take, rule);
  const echo = await streamEcho(aec3.paired, take.mic, spans, warmupUs, deps, rule);
  return { mic, aec3: { echo, nearEndDb: nearEnd(aec3.paired), lagSamples: aec3.lag, lagMeasured: aec3.measured } };
}

/** The witness re-indexed onto the mic: mic sample i holds render sample i - lag, which the chirp map places on W. */
function witnessOnMic(take: Take, toW: (r: number) => number, lagSamples: number, gain: number): Float32Array {
  const micFirst = take.meta.streams.mic.firstIdx ?? 0;
  return Float32Array.from({ length: take.mic.length }, (_, i) => gain * (take.witness[Math.round(toW(i + micFirst - lagSamples))] ?? 0));
}

const powerOf = (pcm: Float32Array, start: number, end: number): number => pcm.subarray(start, end).reduce((sum, v) => sum + v * v, 0);

/**
 * Plan section 1.3 (a) for `vp`: in a bypass take, the witness-to-mic gain over the reply-only stretch after warm-up,
 * and the render-to-mic delay that pairs the two; `undefined` for a void take or one with no reply.
 */
export async function bypassTwin(dir: string, rule: BargeRule["score"]): Promise<{ replyId: string; twin: BypassTwin } | undefined> {
  const take = await readTake(dir);
  const { replyId } = take.meta.take;
  if (take.meta.void.length > 0 || replyId === undefined || take.meta.take.type === "ownerOnly") return undefined;
  const map = renderMap(take);
  const reply = replyRange(take);
  const span = replyOnlySpan(take, reply, rule);
  const segment = take.ref.subarray(reply.start - (take.meta.streams.ref.firstIdx ?? 0), span.end + (take.meta.streams.mic.firstIdx ?? 0) - (take.meta.streams.ref.firstIdx ?? 0));
  const found = alignLag(segment, take.mic, { maxLagSamples: take.mic.length, from: span.start - samplesOf(50), to: span.start + segment.length + samplesOf(250) });
  const lagSamples = Math.round(found.lag) - span.start;
  const from = Math.min(span.end, span.start + samplesOf(rule.echoWarmupMs));
  const witness = witnessOnMic(take, map.toW, lagSamples, 1);
  const gainDb = 10 * Math.log10(powerOf(take.mic, from, span.end) / powerOf(witness, from, span.end));
  return Number.isFinite(gainDb) ? { replyId, twin: { gainDb, lagSamples } } : undefined;
}

function vpEcho(take: Take, reply: { start: number; end: number }, toW: (r: number) => number, deps: TakeScoreDeps, rule: BargeRule["score"]): TakeScore["vp"] {
  const { condition, replyId } = take.meta.take;
  const twin = condition === "vp" && replyId !== undefined ? deps.bypass?.(replyId) : undefined;
  if (!twin) return undefined;
  const { spans, warmupUs } = replyOnlySpan(take, reply, rule);
  const raw = witnessOnMic(take, toW, twin.lagSamples, 10 ** (twin.gainDb / 20));
  return { echo: echoScore({ raw, processed: take.mic, sampleRate: W_RATE, replyOnlySpans: spans, warmupUs, windowUs: rule.echoWindowMs * 1000 }), bypassGainDb: twin.gainDb };
}

/** An owner-only take scores only the owner's level, in the mic and in AEC3's output: no reply, so no echo or barge-in. */
async function scoreOwnerOnly(take: Take, deps: TakeScoreDeps, rule: BargeRule["score"]): Promise<TakeScore> {
  const { id, type, ownerId } = take.meta.take;
  if (ownerId === undefined) throw new Error(`take ${id}: an owner-only take names no owner clip`);
  const nearEnd = nearEndOf(take, await deps.clip(ownerId));
  const mic = nearEnd(take.mic);
  const aec3 = take.aec3 && nearEnd(pairAec3(take, rule).paired);
  if (mic === undefined) return { id, type, void: [] };
  return { id, type, void: [], ownerOnlyDb: { mic, ...(aec3 === undefined ? {} : { aec3 }) } };
}

/** Section 1.3 for one take: barge-in instants on W, the decomposition, residual echo and near-end level. */
export async function scoreTake(dir: string, rule: BargeRule, duckDb: number, deps: TakeScoreDeps): Promise<TakeScore> {
  const take = await readTake(dir);
  const { id, type, ownerId } = take.meta.take;
  if (take.meta.void.length > 0) return { id, type, void: take.meta.void };
  if (type === "ownerOnly") return scoreOwnerOnly(take, deps, rule.score);
  const map = renderMap(take);
  const reply = replyRange(take);
  const ducksW = duckIndices(take.log, duckDb).map(map.toW);
  const stopsW = events(take.log, "stopped").map((e) => map.toW(num(e.zeroIdx)));
  const clip = ownerId === undefined ? undefined : await deps.clip(ownerId);
  const onset = clip && ownerOnset(take, clip, map.toW, rule.score);
  const replyW = { t0_us: usOf(map.toW(reply.start)), t1_us: usOf(map.toW(reply.end)) };
  return {
    id,
    type,
    void: [],
    barge: { kind: KIND[type], reply: replyW, onsetUs: onset && usOf(onset.onsetW), ducksUs: ducksW.map(usOf), stopsUs: stopsW.map(usOf) },
    chirpSecondPeak: map.secondPeak,
    onsetSecondPeak: onset?.secondPeak,
    replyCheckMs: replyCheckMs(take, reply, map.toW),
    ...(onset ? answeringDecision(decisionsOnW(take, map), onset.onsetW, ducksW, rule.score) : {}),
    ...(await echoParts(take, reply, clip, deps, rule.score)),
    vp: vpEcho(take, reply, map.toW, deps, rule.score),
  };
}
