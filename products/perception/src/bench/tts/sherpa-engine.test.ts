import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lexiconGaps, pocketEngine, POCKET_DIR, SHERPA_KOKORO_DIR, sherpaKokoroEngine, type SherpaTtsModule } from "./sherpa-engine.js";

interface Captured {
  config?: Record<string, unknown>;
  generation?: Record<string, unknown>;
  texts: string[];
}

/** Records what the engine is configured with and streams two chunks per request. */
function fakeSherpa(captured: Captured): SherpaTtsModule {
  return {
    OfflineTts: {
      async createAsync(config) {
        captured.config = config;
        return {
          async generateAsync(request) {
            captured.texts.push(request.text);
            request.onProgress({ samples: new Float32Array(100), progress: 0.5 });
            request.onProgress({ samples: new Float32Array(100), progress: 1 });
            return { samples: new Float32Array(200), sampleRate: 24_000 };
          },
        };
      },
    },
    GenerationConfig: class {
      constructor(options: Record<string, unknown>) {
        captured.generation = options;
      }
    },
    readWave: () => ({ samples: new Float32Array(10), sampleRate: 16_000 }),
  };
}

function modelsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sherpa-tts-"));
  mkdirSync(join(dir, SHERPA_KOKORO_DIR));
  writeFileSync(join(dir, SHERPA_KOKORO_DIR, "lexicon-us-en.txt"), "run ɹ ˈ ʌ n\nthe ð ə\ntest t ˈ ɛ s t\n");
  mkdirSync(join(dir, POCKET_DIR, "test_wavs"), { recursive: true });
  writeFileSync(join(dir, POCKET_DIR, "test_wavs", "b.wav"), "");
  writeFileSync(join(dir, POCKET_DIR, "test_wavs", "a.wav"), "");
  return dir;
}

describe("sherpa engines", () => {
  it("names the words missing from the lexicon, case-blind, reading markup as the bare word", () => {
    const lexicon = new Set(["run", "the", "test"]);

    expect(lexiconGaps(lexicon, "Run the [vee](/vˈi/) test, then returns.")).toEqual(["vee", "then", "returns"]);
  });

  it("configures Kokoro on the CPU with the thread count and speaker, and hands it plain text", async () => {
    const captured: Captured = { texts: [] };
    const engine = await sherpaKokoroEngine(fakeSherpa(captured), modelsDir(), { threads: 3, sid: 0 });
    let firsts = 0;

    await engine.speak("Run the [vee](/vˈi/) test.", () => (firsts += 1));

    expect(captured.config).toMatchObject({ model: { numThreads: 3, provider: "cpu", kokoro: { lexicon: expect.stringContaining("lexicon-us-en.txt") } } });
    expect(captured.generation).toEqual({ sid: 0, speed: 1.0 });
    expect(captured.texts).toEqual(["Run the vee test."]);
    expect(firsts).toBeGreaterThan(0);
    expect(engine.unreadable("Run the test.")).toEqual([]);
  });

  it("clones Pocket's first reference wav by name and reads every word", async () => {
    const captured: Captured = { texts: [] };
    const engine = await pocketEngine(fakeSherpa(captured), modelsDir(), { threads: 2 });

    expect(captured.generation).toMatchObject({ referenceSampleRate: 16_000, numSteps: 5 });
    expect(engine.threads).toBe("2");
    expect(engine.unreadable("Run zzyzx.")).toEqual([]);
  });
});
