import { resample } from "@titan-design/speech-stt";
import type { TtsProvider } from "@titan-design/speech-tts";
import type { Voice } from "./spec.js";

/**
 * Generated audio clips are 16 kHz mono, the rate a recogniser reads, unless voices.json gives the set its own rate:
 * the rig plays its sets to a 48 kHz echo canceller, which a 16 kHz clip would leave untested above 8 kHz.
 */
export const CORPUS_RATE = 16_000;

/** One way to voice text: a TTS engine in process, or a system command. */
export interface SpeechStep {
  readonly engine: string;
  /** Why this step cannot run on this host, or undefined when it can. */
  skipReason(): string | undefined;
  /** Mono samples for `text` in `voice` at `rate` Hz. */
  speak(text: string, voice: Voice, rate: number): Promise<Float32Array>;
  /** Engine, model and package versions, recorded on every clip this step voiced. */
  tools(): Promise<Record<string, string>>;
}

/** A speech-tts provider as a speech step, resampled to the rate each call asks for. */
export function ttsSpeechStep(provider: TtsProvider, engine: string, tools: () => Promise<Record<string, string>>): SpeechStep {
  return {
    engine,
    skipReason: () => undefined,
    async speak(text, voice, rate) {
      const synthesis = await provider.synthesize({ text }, voice.id, { speed: voice.speed });
      return synthesis.audio.sampleRate === rate ? synthesis.audio.samples : resample(synthesis.audio, rate).samples;
    },
    tools,
  };
}
