import { existsSync } from "node:fs";
import { join } from "node:path";
import { sha256File } from "@titan-design/media-replay";
import type { KokoroEngine, KokoroEngineOptions, KokoroG2p } from "@titan-design/speech-tts";
import { ttsSpeechStep, type SpeechStep } from "./speech.js";
import { packageVersions } from "./versions.js";

const MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX-timestamped";

interface KokoroStepOptions {
  /** Defaults to speech-g2p's misaki English. */
  g2p?: KokoroG2p;
  /** Defaults to the fp32 model; tests pass a fake so no model loads. */
  loadEngine?: (options: KokoroEngineOptions) => Promise<KokoroEngine>;
  /** Defaults to the host's speech runtime. */
  runtime?: { device: string; cacheDir: string };
}

/**
 * Kokoro in process. `unknownWords: "fail"` makes a word the G2P cannot read stop the build with the word
 * named, instead of being skipped and timed at zero width.
 */
export async function kokoroSpeechStep(options: KokoroStepOptions = {}): Promise<SpeechStep> {
  const [{ misakiEnglish }, tts] = await Promise.all([import("@titan-design/speech-g2p"), import("@titan-design/speech-tts")]);
  const runtime = options.runtime ?? tts.runtimeOptions(await tts.resolveSpeechRuntime(), "tts");
  const loader = options.loadEngine === undefined ? {} : { loadEngine: options.loadEngine };
  const provider = tts.kokoroProvider({ g2p: options.g2p ?? misakiEnglish(), unknownWords: "fail", ...loader, ...runtime });
  let modelSha: Promise<string> | undefined;
  const tools = async (): Promise<Record<string, string>> => {
    modelSha ??= modelHash(runtime.cacheDir);
    return {
      ...(packageVersions(["@titan-design/speech-tts", "@titan-design/speech-g2p", "kokoro-js", "@huggingface/transformers"])),
      model: MODEL,
      modelSha256: await modelSha,
      dtype: "fp32",
      device: runtime.device,
    };
  };
  return ttsSpeechStep(provider, "kokoro", tools);
}

// The model file's own hash is its revision: transformers.js keeps no revision id in its cache.
async function modelHash(cacheDir: string): Promise<string> {
  const path = join(cacheDir, MODEL, "onnx", "model.onnx");
  return existsSync(path) ? sha256File(path) : "unknown";
}
