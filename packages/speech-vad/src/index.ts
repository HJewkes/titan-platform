import { createSileroVad as createSileroVadV4, type Vad } from "./silero-v4.js";
import { createSileroVadV6 } from "./silero-v6.js";

export { VAD_FRAME_SAMPLES, type Vad } from "./silero-v4.js";
export { SpeechSegmenter, type SegmenterOpts } from "./segmenter.js";

export interface SileroVadOpts {
  modelPath: string;
  /** Which Silero graph `modelPath` holds: "v4" (h/c LSTM state, the default) or "v6" (v5+ state and audio context). */
  version?: "v4" | "v6";
}

export function createSileroVad(opts: SileroVadOpts): Vad {
  return opts.version === "v6"
    ? createSileroVadV6({ modelPath: opts.modelPath })
    : createSileroVadV4({ modelPath: opts.modelPath });
}
