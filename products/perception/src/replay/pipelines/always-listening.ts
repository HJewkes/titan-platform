import { join } from "node:path";
import type { Clip, Emit, PacedFrame, ReplayPipeline } from "@titan-design/media-replay";
import { cosine, enrol, speakerEmbedder } from "@titan-design/speech-keyword";
import { createSileroVad, SpeechSegmenter, VAD_FRAME_SAMPLES, type SegmenterOpts, type Vad } from "@titan-design/speech-vad";
import { z } from "zod";
import { thresholdAt } from "../../bench/speaker.js";

const SAMPLE_RATE = 16_000;

/** The ported baseline segmenter's knobs, as a params row sets them; unset ones keep its defaults. */
const SegmenterParams = z
  .object({
    enterThreshold: z.number().optional(),
    exitThreshold: z.number().optional(),
    hangoverMs: z.number().optional(),
    minSpeechMs: z.number().optional(),
    preRollMs: z.number().optional(),
  })
  .default({});

type AudioFrame = Extract<PacedFrame, { kind: "audio" }>;

function toInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(samples[i]! * 32768)));
  return out;
}

function toFloat(pcm: Buffer): Float32Array {
  const ints = new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength));
  return Float32Array.from(ints, (s) => s / 32768);
}

/**
 * Rebuffers the harness's frames into Silero's 512-sample frames and runs the segmenter over them,
 * handing each closed utterance to `onSegment`. One instance per clip; the VAD state is reset at its start.
 */
export function vadSegments(vad: () => Promise<Vad>, segmenter: SegmenterOpts, onSegment: (samples: Float32Array) => Promise<void>): ReplayPipeline {
  const gate = new SpeechSegmenter(segmenter);
  let pending = new Float32Array(0);
  let session: Vad | undefined;
  const close = async (segment: Buffer | null) => (segment ? onSegment(toFloat(segment)) : undefined);
  const push = async (frame: AudioFrame) => {
    if (frame.sampleRate !== SAMPLE_RATE) throw new Error(`the VAD takes ${SAMPLE_RATE} Hz audio, not ${frame.sampleRate}`);
    if (!session) (session = await vad()).reset();
    const joined = new Float32Array(pending.length + frame.samples.length);
    joined.set(pending);
    joined.set(frame.samples, pending.length);
    let offset = 0;
    for (; offset + VAD_FRAME_SAMPLES <= joined.length; offset += VAD_FRAME_SAMPLES) {
      const pcm = toInt16(joined.subarray(offset, offset + VAD_FRAME_SAMPLES));
      await close(gate.push(await session.process(pcm), Buffer.from(pcm.buffer)));
    }
    pending = joined.slice(offset);
  };
  return { push: (frame) => (frame.kind === "audio" ? push(frame) : undefined), flush: () => close(gate.flush()) };
}

/** The speaker check: an utterance wakes only when its embedding is close enough to the enrolment. */
export interface SpeakerGate {
  embed: (samples: Float32Array) => Float32Array;
  enrolment: Float32Array;
  threshold: number;
}

function speakerDecision(gate: SpeakerGate, samples: Float32Array): { wake: boolean; attrs: Record<string, unknown> } {
  try {
    const score = cosine(gate.embed(samples), gate.enrolment);
    return { wake: score >= gate.threshold, attrs: { speaker_cos: score, speaker_threshold: gate.threshold } };
  } catch (error) {
    return { wake: false, attrs: { speaker_error: error instanceof Error ? error.message : String(error) } };
  }
}

/**
 * Always-listening mode: every endpointed utterance is a wake, with no phrase gate. With a speaker
 * gate, an utterance it rejects becomes a `note` instead, so the log shows what was held back.
 */
export function alwaysListening(vad: () => Promise<Vad>, segmenter: SegmenterOpts, speaker?: () => Promise<SpeakerGate>) {
  return (emit: Emit): ReplayPipeline =>
    vadSegments(vad, segmenter, async (samples) => {
      const durationMs = (samples.length / SAMPLE_RATE) * 1000;
      if (!speaker) return emit("wake", { mode: "always", duration_ms: durationMs });
      const decision = speakerDecision(await speaker(), samples);
      emit(decision.wake ? "wake" : "note", { mode: "always+speaker", duration_ms: durationMs, ...decision.attrs });
    });
}

/** The VAD and segmenter half of a params row, shared by the always-listening and text-keyword pipelines. */
export const VadParams = z.object({
  vad: z.string().min(1),
  vadVersion: z.enum(["v4", "v6"]),
  segmenter: SegmenterParams,
});

/** Opens the Silero session once, on the first frame of the run. */
export function lazyVad(modelDir: string, params: z.infer<typeof VadParams>): () => Promise<Vad> {
  const vad = createSileroVad({ modelPath: join(modelDir, params.vad), version: params.vadVersion });
  return () => Promise.resolve(vad);
}

/**
 * Sets the gate's threshold from held-out clips of the enrolled voice: every clip whose id starts
 * with one of `prefixes` and whose speaker label is `speaker`, cut to its labelled speech.
 */
const Calibrate = z.object({
  prefixes: z.array(z.string().min(1)).min(1),
  speaker: z.string().min(1),
  acceptance: z.number().gt(0).lte(1).default(0.95),
});
type Calibrate = z.infer<typeof Calibrate>;

const Speaker = z
  .object({ model: z.string().min(1), enrol: z.array(z.string()).min(1), threshold: z.number().optional(), calibrate: Calibrate.optional() })
  .refine((s) => (s.threshold === undefined) !== (s.calibrate === undefined), "a speaker gate takes a fixed threshold or a calibrate block, not both or neither");
type Speaker = z.infer<typeof Speaker>;

const AlwaysParams = VadParams.extend({ speaker: Speaker.optional() });

/** The corpus as the gate reads it: whole clips by id, and the labelled speech of every clip a calibration selects. */
export interface GateClips {
  byId: (ids: readonly string[]) => Promise<Float32Array[]>;
  speech: (select: (clip: Clip) => boolean, preRollUs: number) => Promise<Float32Array[]>;
}

/** The clips a calibration block learns from. */
export const calibrates = (calibrate: Calibrate) => (clip: Clip): boolean =>
  clip.labels.speaker === calibrate.speaker && calibrate.prefixes.some((prefix) => clip.id.startsWith(prefix));

/** The span from `preRollUs` before the first labelled turn to the end of the last, as the segmenter would cut it. */
export function speechSpan(samples: Float32Array, turns: readonly { t0_us: number; t1_us: number }[], preRollUs: number): Float32Array {
  if (turns.length === 0) return samples;
  const at = (us: number) => Math.max(0, Math.min(samples.length, Math.round((us * SAMPLE_RATE) / 1_000_000)));
  return samples.subarray(at(turns[0]!.t0_us - preRollUs), at(turns.at(-1)!.t1_us));
}

async function openGate(modelDir: string, speaker: Speaker, clips: GateClips, preRollUs: number): Promise<SpeakerGate> {
  const embedder = await speakerEmbedder({ modelPath: join(modelDir, speaker.model) });
  const embed = (samples: Float32Array) => embedder.embed(samples);
  const enrolment = enrol((await clips.byId(speaker.enrol)).map(embed));
  const { calibrate } = speaker;
  const threshold = calibrate
    ? thresholdAt((await clips.speech(calibrates(calibrate), preRollUs)).map((samples) => cosine(embed(samples), enrolment)), calibrate.acceptance)
    : speaker.threshold!;
  return { embed, enrolment, threshold };
}

/**
 * Enrolment and calibration clips: the gate learned from them, so a run must not score them. A mixed
 * variant of an enrolment clip (its id plus a noise suffix) holds the same speech, so it is reserved too.
 */
export function gateReserves(speaker: Speaker | undefined): ((clip: Clip) => boolean) | undefined {
  if (!speaker) return undefined;
  const enrolled = (id: string) => speaker.enrol.some((e) => id === e || id.startsWith(`${e}/`));
  const calibration = speaker.calibrate ? calibrates(speaker.calibrate) : () => false;
  return (clip) => enrolled(clip.id) || calibration(clip);
}

const DEFAULT_PRE_ROLL_MS = 200;

export function loadAlwaysListening(params: Record<string, unknown> | undefined, modelDir: string, clips: GateClips) {
  const parsed = AlwaysParams.parse(params ?? {});
  const { speaker } = parsed;
  const preRollUs = (parsed.segmenter.preRollMs ?? DEFAULT_PRE_ROLL_MS) * 1000;
  let gate: Promise<SpeakerGate> | undefined;
  const opened = speaker ? () => (gate ??= openGate(modelDir, speaker, clips, preRollUs)) : undefined;
  const reserves = gateReserves(speaker);
  return { create: alwaysListening(lazyVad(modelDir, parsed), parsed.segmenter, opened), dispose: () => Promise.resolve(), ...(reserves ? { reserves } : {}) };
}
