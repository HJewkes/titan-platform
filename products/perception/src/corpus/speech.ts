import { resample } from "@titan-design/speech-stt";
import type { TtsProvider } from "@titan-design/speech-tts";
import type { Voice } from "./spec.js";

/** Every generated audio clip is 16 kHz mono, the rate a recogniser reads. */
export const CORPUS_RATE = 16_000;

/** One way to voice text: a TTS engine in process, or a system command. */
export interface SpeechStep {
  readonly engine: string;
  /** Why this step cannot run on this host, or undefined when it can. */
  skipReason(): string | undefined;
  /** 16 kHz mono samples for `text` in `voice`. */
  speak(text: string, voice: Voice): Promise<Float32Array>;
  /** Engine, model and package versions, recorded on every clip this step voiced. */
  tools(): Promise<Record<string, string>>;
}

/** A speech-tts provider as a speech step, resampled to {@link CORPUS_RATE}. */
export function ttsSpeechStep(provider: TtsProvider, engine: string, tools: () => Promise<Record<string, string>>): SpeechStep {
  return {
    engine,
    skipReason: () => undefined,
    async speak(text, voice) {
      const synthesis = await provider.synthesize({ text }, voice.id, { speed: voice.speed });
      return resample(synthesis.audio, CORPUS_RATE).samples;
    },
    tools,
  };
}
