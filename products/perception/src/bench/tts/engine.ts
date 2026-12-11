export interface SpokenAudio {
  samples: number;
  sampleRate: number;
}

/** One TTS engine as the bench drives it; tests pass fakes. */
export interface BenchTtsEngine {
  readonly name: string;
  /** `cpu` or `gpu`, recorded on every row. */
  readonly device: "cpu" | "gpu";
  /** The intra-op thread count, or how the runtime chose it. */
  readonly threads: string;
  /** Words in `text` the engine has no reading for; a reply with any fails rather than being spoken short. */
  unreadable(text: string): string[];
  /** Speaks `text`; `onFirstAudio` fires when the first samples are available, when the engine streams. */
  speak(text: string, onFirstAudio: () => void): Promise<SpokenAudio>;
  /** Model and runtime versions, recorded in the report. */
  describe(): Record<string, string>;
}

/** Wall-clock milliseconds and a sleep on the same clock; tests pass a fake that advances on sleep. */
export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const realClock: Clock = {
  now: () => performance.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
