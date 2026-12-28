import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { BenchTtsEngine } from "./tts/engine.js";
import { kokoroEngine } from "./tts/kokoro-engine.js";
import { importSherpaTts, POCKET_DIR, pocketEngine, SHERPA_KOKORO_DIR, sherpaKokoroEngine } from "./tts/sherpa-engine.js";

// Every real-model TTS smoke lives in this one file: two vitest workers loading native runtimes at once abort the
// process. Runs only on request, with the models fetched by `bench models fetch`:
// TITAN_TEST_HOST_STATE=1 PERCEPTION_MODEL_DIR=<dir> pnpm vitest run tts.smoke
// The speech-tts Kokoro case also needs its fp32 model in the speech cache, as the corpus build left it.
const modelsDir = process.env.PERCEPTION_MODEL_DIR;
const has = (dir: string): boolean => modelsDir !== undefined && existsSync(join(modelsDir, dir));

async function helloSeconds(engine: BenchTtsEngine): Promise<{ seconds: number; firstAudio: boolean }> {
  let firstAudio = false;
  const audio = await engine.speak("Hello world.", () => (firstAudio = true));
  return { seconds: audio.samples / audio.sampleRate, firstAudio };
}

describe.sequential("bench tts engines on real models", () => {
  it.skipIf(!has(SHERPA_KOKORO_DIR))("sherpa Kokoro v1.1 says hello world in over half a second and streams its first chunk", async () => {
    const engine = await sherpaKokoroEngine(await importSherpaTts(), modelsDir!, { threads: 2, sid: 0 });

    const { seconds, firstAudio } = await helloSeconds(engine);

    expect(seconds).toBeGreaterThan(0.5);
    expect(firstAudio).toBe(true);
    expect(engine.unreadable("The tool returns results.")).toEqual(["returns", "results"]);
  });

  it.skipIf(!has(POCKET_DIR))("Pocket TTS says hello world in over half a second", async () => {
    const engine = await pocketEngine(await importSherpaTts(), modelsDir!, { threads: 2 });

    const { seconds } = await helloSeconds(engine);

    expect(seconds).toBeGreaterThan(0.5);
  });

  it.skipIf(modelsDir === undefined)("speech-tts Kokoro says hello world in over half a second and flags a word with no phonemes", async () => {
    const engine = await kokoroEngine("af_heart");

    const { seconds } = await helloSeconds(engine);

    expect(seconds).toBeGreaterThan(0.5);
    expect(engine.unreadable("Run qzxv.")).toEqual(["qzxv"]);
  }, 300_000);
});
