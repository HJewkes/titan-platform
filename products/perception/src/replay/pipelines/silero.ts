import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Emit, PacedFrame, ReplayPipeline } from "@titan-design/media-replay";
import { createSileroVad, SpeechSegmenter, type Vad } from "@titan-design/speech-vad";
import { z } from "zod";
import { modelDir } from "../../bench/models.js";
import { defaultBenchDir, ModelsRule, readRule } from "../../bench/rules.js";
import { rebuffer, type VadChunk } from "./rebuffer.js";

export type AudioFrame = Extract<PacedFrame, { kind: "audio" }>;

const Probability = z.number().min(0).max(1);
const SileroVersion = z.enum(["v4", "v6.3"]);
type SileroVersion = z.infer<typeof SileroVersion>;

/** Thresholds and hangover have no code defaults: each run names them in its params row. */
const SileroParams = z.object({
  version: SileroVersion,
  enterThreshold: Probability,
  exitThreshold: Probability,
  hangoverMs: z.number().positive(),
  minSpeechMs: z.number().nonnegative().optional(),
  maxSegmentMs: z.number().positive().optional(),
  preRollMs: z.number().nonnegative().optional(),
});
type SileroParams = z.infer<typeof SileroParams>;

export const parseSileroParams = (params: unknown): SileroParams => SileroParams.parse(params ?? {});

/** A bench model file by its `bench/models.json` id, refused when it has not been fetched. */
export function benchModelPath(id: string, env: Readonly<Record<string, string | undefined>> = process.env): string {
  const row = readRule(join(defaultBenchDir(), "models.json"), ModelsRule).models.find((m) => m.id === id);
  if (!row?.file) throw new Error(`no single-file model row ${id} in bench/models.json`);
  const path = join(modelDir(env), row.file);
  if (!existsSync(path)) throw new Error(`${path} is missing; run \`bench models fetch --id ${id}\``);
  return path;
}

/** One lazily loaded Silero session for a whole run; each clip's pipeline resets its state. */
export function benchSileroVad(version: SileroVersion): Vad {
  const modelPath = benchModelPath(`silero-vad-${version}`);
  return createSileroVad({ modelPath, version: version === "v4" ? "v4" : "v6" });
}

export const frameEndUs = (frame: AudioFrame): number => frame.t_us + (frame.samples.length * 1_000_000) / frame.sampleRate;

interface ScoredChunk extends VadChunk {
  p: number;
}

/** Rebuffers harness frames to Silero's 512 samples and logs each chunk's probability as a `vad` event. */
export function scoredChunks(vad: Vad, emit: Emit): (frame: AudioFrame) => Promise<ScoredChunk[]> {
  const chunks = rebuffer();
  return async (frame) => {
    const scored: ScoredChunk[] = [];
    for (const chunk of chunks.push(frame)) {
      const p = await vad.process(chunk.pcm);
      emit("vad", { p });
      scored.push({ ...chunk, p });
    }
    return scored;
  };
}

/** Silero through the ported voltras segmenter: `endpoint` whenever the segmenter hands back an utterance. */
export function sileroPipeline(vad: Vad, params: SileroParams) {
  return (emit: Emit): ReplayPipeline => {
    vad.reset();
    const segmenter = new SpeechSegmenter(params);
    const score = scoredChunks(vad, emit);
    const push = async (frame: AudioFrame) => {
      for (const chunk of await score(frame)) {
        const utterance = segmenter.push(chunk.p, Buffer.from(chunk.pcm.buffer, chunk.pcm.byteOffset, chunk.pcm.byteLength));
        if (utterance) emit("endpoint", { closed_us: chunk.endUs });
      }
    };
    return { push: (frame) => (frame.kind === "audio" ? push(frame) : undefined), flush: () => undefined };
  };
}
