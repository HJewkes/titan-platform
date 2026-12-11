import { join } from "node:path";
import type { Emit, PacedFrame, ReplayPipeline } from "@titan-design/media-replay";
import { cosine, enrol, speakerEmbedder } from "@titan-design/speech-keyword";
import { createSileroVad, SpeechSegmenter, VAD_FRAME_SAMPLES, type SegmenterOpts, type Vad } from "@titan-design/speech-vad";
import { z } from "zod";

const SAMPLE_RATE = 16_000;

/** The ported baseline segmenter's knobs, as a params row sets them; unset ones keep its defaults. */
export const SegmenterParams = z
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
    return { wake: score >= gate.threshold, attrs: { speaker_cos: score } };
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

const AlwaysParams = VadParams.extend({
  speaker: z.object({ model: z.string().min(1), enrol: z.array(z.string()).min(1), threshold: z.number() }).optional(),
});

/** The samples of the named corpus clips, in order. */
export type EnrolClips = (ids: readonly string[]) => Promise<Float32Array[]>;

async function openGate(modelDir: string, speaker: NonNullable<z.infer<typeof AlwaysParams>["speaker"]>, enrolClips: EnrolClips): Promise<SpeakerGate> {
  const embedder = await speakerEmbedder({ modelPath: join(modelDir, speaker.model) });
  const enrolment = enrol((await enrolClips(speaker.enrol)).map((samples) => embedder.embed(samples)));
  return { embed: (samples) => embedder.embed(samples), enrolment, threshold: speaker.threshold };
}

export function loadAlwaysListening(params: Record<string, unknown> | undefined, modelDir: string, enrolClips: EnrolClips) {
  const parsed = AlwaysParams.parse(params ?? {});
  const { speaker } = parsed;
  let gate: Promise<SpeakerGate> | undefined;
  const opened = speaker ? () => (gate ??= openGate(modelDir, speaker, enrolClips)) : undefined;
  return { create: alwaysListening(lazyVad(modelDir, parsed), parsed.segmenter, opened), dispose: () => Promise.resolve() };
}
