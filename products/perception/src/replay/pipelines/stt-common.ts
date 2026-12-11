import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Term } from "@titan-design/speech-stt";
import { createSileroVad, SpeechSegmenter, VAD_FRAME_SAMPLES, type SegmenterOpts, type Vad } from "@titan-design/speech-vad";
import { modelDir } from "../../bench/models.js";
import { defaultBenchDir, ModelsRule, readRule } from "../../bench/rules.js";
import { loadSpec } from "../../corpus/spec.js";
import { defaultSpecDir } from "../../paths.js";

/** The sample rate Silero and both STT engines take; the corpus is stored at it. */
export const SAMPLE_RATE = 16_000;

/** One closed segment as 16-bit PCM, pre-roll included and the trailing hangover trimmed. */
export type SegmentPcm = Int16Array;

export interface SileroSegments {
  /** Feeds one harness frame; resolves with each segment it closed, usually none. */
  push(samples: Float32Array): Promise<SegmentPcm[]>;
  /** Closes the open segment at clip end. */
  flush(): SegmentPcm[];
}

export function floatToInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    out[i] = Math.max(-32768, Math.min(32767, Math.round((samples[i] ?? 0) * 32768)));
  }
  return out;
}

const asPcm = (buffer: Buffer | null): SegmentPcm[] =>
  buffer === null ? [] : [new Int16Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength))];

/**
 * Rebuffers 20 ms harness frames into Silero's 512-sample frames and runs the ported segmenter on
 * each probability. One instance per clip; the VAD's recurrent state is reset when it is made.
 */
export function sileroSegments(vad: Vad, options: SegmenterOpts): SileroSegments {
  vad.reset();
  const segmenter = new SpeechSegmenter(options);
  let pending = new Int16Array(0);
  return {
    async push(samples) {
      const joined = new Int16Array(pending.length + samples.length);
      joined.set(pending);
      joined.set(floatToInt16(samples), pending.length);
      const closed: SegmentPcm[] = [];
      let offset = 0;
      for (; offset + VAD_FRAME_SAMPLES <= joined.length; offset += VAD_FRAME_SAMPLES) {
        const frame = joined.slice(offset, offset + VAD_FRAME_SAMPLES);
        const probability = await vad.process(frame);
        closed.push(...asPcm(segmenter.push(probability, Buffer.from(frame.buffer))));
      }
      pending = joined.slice(offset);
      return closed;
    },
    flush: () => asPcm(segmenter.flush()),
  };
}

/** Where `bench models fetch` put a pinned model: its archive's directory, or its single file. */
export function pinnedModelPath(id: string, modelDir: string, rule: ModelsRule): string {
  const row = rule.models.find((m) => m.id === id);
  if (!row) throw new Error(`no model ${id} in bench/models.json`);
  const name = row.archive?.dir ?? row.file;
  if (name === undefined) throw new Error(`model ${id} names neither a file nor an archive`);
  const path = join(modelDir, name);
  if (!existsSync(path)) throw new Error(`model ${id} is not at ${path}; run \`bench models fetch --id ${id}\``);
  return path;
}

/** Each alias once, in terms.json order: the hotwords a recogniser is biased towards. */
export const termAliases = (terms: readonly Term[]): string[] => [...new Set(terms.flatMap((t) => t.aliases.map((a) => a.trim()).filter((a) => a !== "")))];

/** The written form of every term, as one comma-separated prompt for Whisper. */
export const termsPrompt = (terms: readonly Term[]): string => terms.map((t) => t.term).join(", ");

/** A segmenter row from `bench/pipelines.json`, keeping only the numeric fields the segmenter reads. */
export function segmenterOptions(value: unknown): SegmenterOpts {
  const keys = ["enterThreshold", "exitThreshold", "hangoverMs", "minSpeechMs", "maxSegmentMs", "preRollMs"] as const;
  const out: SegmenterOpts = {};
  if (typeof value !== "object" || value === null) return out;
  for (const key of keys) {
    const field: unknown = Reflect.get(value, key);
    if (typeof field === "number") out[key] = field;
  }
  return out;
}

/** What an STT pipeline reads from outside its params row: the model directory, the pins and the terms. */
export interface SttContext {
  modelDir: string;
  models: ModelsRule;
  terms: readonly Term[];
}

export function sttContext(env: Readonly<Record<string, string | undefined>>): SttContext {
  return {
    modelDir: modelDir(env),
    models: readRule(join(defaultBenchDir(), "models.json"), ModelsRule),
    terms: loadSpec(defaultSpecDir()).terms.terms,
  };
}

/** The Silero graph every STT row segments with, so their finalisation latencies compare. */
const SEGMENTER_VAD_MODEL = "silero-vad-v6.3";

/** One Silero v6.3 session for the run; each clip gets its own segmenter over it. */
export function sileroFactory(ctx: SttContext, segmenter: unknown): () => SileroSegments {
  const vad = createSileroVad({ modelPath: pinnedModelPath(SEGMENTER_VAD_MODEL, ctx.modelDir, ctx.models), version: "v6" });
  const options = segmenterOptions(segmenter);
  return () => sileroSegments(vad, options);
}
