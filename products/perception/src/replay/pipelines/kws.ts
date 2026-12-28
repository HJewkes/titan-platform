import { join } from "node:path";
import type { Emit, PacedFrame, ReplayPipeline } from "@titan-design/media-replay";
import { keywordSpotter, type KeywordHit, type KeywordSpotter } from "@titan-design/speech-keyword";
import { z } from "zod";
import { defaultBenchDir, readRule } from "../../bench/rules.js";

type Spotter = Pick<KeywordSpotter, "accept" | "flush" | "reset">;
type AudioFrame = Extract<PacedFrame, { kind: "audio" }>;

const SAMPLE_RATE = 16_000;

/**
 * The keyword spotter over every audio frame: one `wake` per hit, naming its phrase. The spotter is
 * shared across clips and reset at each clip's start; its flush pads a short tail so a phrase at the very end still fires.
 */
export function kws(spotter: () => Promise<Spotter>) {
  return (emit: Emit): ReplayPipeline => {
    let open: Spotter | undefined;
    const report = (hits: readonly KeywordHit[]) => {
      for (const hit of hits) emit("wake", { phrase: hit.phrase, start_s: hit.startTime });
    };
    const push = async (frame: AudioFrame) => {
      if (frame.sampleRate !== SAMPLE_RATE) throw new Error(`the keyword spotter takes ${SAMPLE_RATE} Hz audio, not ${frame.sampleRate}`);
      if (!open) (open = await spotter()).reset();
      report(open.accept(frame.samples));
    };
    const flush = () => (open ? report(open.flush()) : undefined);
    return { push: (frame) => (frame.kind === "audio" ? push(frame) : undefined), flush };
  };
}

const KeywordsRule = z.object({ rows: z.array(z.object({ id: z.string().min(1), label: z.string(), phrases: z.array(z.string().min(1)).min(1) })) });

/** The phrase list of one `bench/keywords.json` row; the order is the match order for the text match. */
export function keywordPhrases(id: string, path = join(defaultBenchDir(), "keywords.json")): string[] {
  const row = readRule(path, KeywordsRule).rows.find((r) => r.id === id);
  if (!row) throw new Error(`no keyword row ${id} in ${path}`);
  return row.phrases;
}

const KwsParams = z.object({
  keywords: z.string().min(1),
  model: z.string().default("sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01"),
  threshold: z.number().optional(),
  score: z.number().optional(),
  quantized: z.boolean().optional(),
});

/** Opens the spotter once, on the first frame of the run, from a `kws` params row. */
export function loadKws(params: Record<string, unknown> | undefined, modelDir: string) {
  const { keywords, model, threshold, score, quantized } = KwsParams.parse(params ?? {});
  const options = { modelDir: join(modelDir, model), keywords: keywordPhrases(keywords), threshold, score, quantized };
  let opened: Promise<KeywordSpotter> | undefined;
  return { create: kws(() => (opened ??= keywordSpotter(options))), dispose: () => Promise.resolve() };
}
