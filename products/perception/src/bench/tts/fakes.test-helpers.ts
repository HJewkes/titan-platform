import type { BenchTtsEngine, Clock } from "./engine.js";

export const RATE = 24_000;

/** A clock that only moves when something sleeps on it. */
export function fakeClock(): Clock & { advance(ms: number): void } {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms) => void (t += ms),
    advance: (ms) => void (t += ms),
  };
}

interface FakeEngineOptions {
  /** Synthesis time per sentence. */
  synthMs?: number | ((text: string) => number);
  /** Audio per sentence. */
  audioMs?: number;
  /** When set, the first chunk is reported this long into synthesis, as sherpa's progress callback does. */
  firstChunkMs?: number;
  unreadable?: readonly string[];
}

/** Spends its synthesis time on the fake clock and returns silence of the given length. */
export function fakeEngine(clock: ReturnType<typeof fakeClock>, opts: FakeEngineOptions = {}): BenchTtsEngine & { spoken: string[] } {
  const spoken: string[] = [];
  const synthOf = (text: string): number => (typeof opts.synthMs === "function" ? opts.synthMs(text) : (opts.synthMs ?? 200));
  return {
    name: "fake",
    device: "cpu",
    threads: "1",
    spoken,
    unreadable: (text) => (opts.unreadable ?? []).filter((w) => text.includes(w)),
    async speak(text, onFirstAudio) {
      spoken.push(text);
      const total = synthOf(text);
      if (opts.firstChunkMs !== undefined) {
        clock.advance(opts.firstChunkMs);
        onFirstAudio();
      }
      await clock.sleep(total - (opts.firstChunkMs ?? 0));
      return { samples: Math.round(((opts.audioMs ?? 1000) / 1000) * RATE), sampleRate: RATE };
    },
    describe: () => ({ model: "fake" }),
  };
}
