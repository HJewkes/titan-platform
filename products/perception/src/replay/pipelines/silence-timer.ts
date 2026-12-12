import type { Emit, ReplayPipeline } from "@titan-design/media-replay";
import type { Vad } from "@titan-design/speech-vad";
import { z } from "zod";
import { frameEndUs, scoredChunks, type AudioFrame } from "./silero.js";

const Probability = z.number().min(0).max(1);

export const GateParams = z.object({ enterThreshold: Probability, exitThreshold: Probability });
type GateParams = z.infer<typeof GateParams>;

const SilenceTimerParams = GateParams.extend({ hangoverMs: z.number().positive() });
type SilenceTimerParams = z.infer<typeof SilenceTimerParams>;

export const parseSilenceTimerParams = (params: unknown): SilenceTimerParams => SilenceTimerParams.parse(params ?? {});

/** Enter/exit hysteresis over chunk probabilities, timing silence from the end of the last voiced chunk. */
export interface SpeechGate {
  readonly open: boolean;
  /** Clip time just past the last chunk at or above the exit threshold. */
  readonly lastVoicedEndUs: number;
  /** True when this chunk opened the gate. */
  observe(p: number, endUs: number): boolean;
  silenceUs(nowUs: number): number;
  close(): void;
}

export function speechGate(params: GateParams): SpeechGate {
  let open = false;
  let lastVoicedEndUs = 0;
  return {
    get open() {
      return open;
    },
    get lastVoicedEndUs() {
      return lastVoicedEndUs;
    },
    observe(p, endUs) {
      const opens = !open && p >= params.enterThreshold;
      if (opens || (open && p >= params.exitThreshold)) lastVoicedEndUs = endUs;
      open ||= opens;
      return opens;
    },
    silenceUs: (nowUs) => (open ? nowUs - lastVoicedEndUs : 0),
    close() {
      open = false;
    },
  };
}

/**
 * The Silero v6.3 gate with a fixed hangover. The timer is checked at every 20 ms harness frame
 * in clip time, so the boundary does not move with Silero's 32 ms chunk.
 */
export function silenceTimer(vad: Vad, params: SilenceTimerParams) {
  const hangoverUs = params.hangoverMs * 1000;
  return (emit: Emit): ReplayPipeline => {
    vad.reset();
    const gate = speechGate(params);
    const score = scoredChunks(vad, emit);
    const push = async (frame: AudioFrame) => {
      for (const chunk of await score(frame)) gate.observe(chunk.p, chunk.endUs);
      if (!gate.open || gate.silenceUs(frameEndUs(frame)) < hangoverUs) return;
      emit("endpoint", { segment_t1_us: gate.lastVoicedEndUs });
      gate.close();
    };
    return { push: (frame) => (frame.kind === "audio" ? push(frame) : undefined), flush: () => undefined };
  };
}
