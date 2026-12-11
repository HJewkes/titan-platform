import type { Emit, ReplayPipeline } from "@titan-design/media-replay";
import type { SttProvider } from "@titan-design/speech-stt";
import { energyEndpointer, type EnergyEndpointerOptions } from "./energy-endpointer.js";

/**
 * The energy endpointer, then one batch transcription per closed segment, emitted as a `final`
 * with its text. Transcription blocks the next frame, so in real time it shows up as lateness.
 */
export function batchWhisper(stt: Pick<SttProvider, "transcribe">, options: EnergyEndpointerOptions = {}) {
  return (emit: Emit): ReplayPipeline =>
    energyEndpointer(options, async (segment) => {
      const transcript = await stt.transcribe({ samples: segment.samples, sampleRate: segment.sampleRate });
      emit("final", { text: transcript.text, segment_t0_us: segment.t0_us, segment_t1_us: segment.t1_us });
    })(emit);
}
