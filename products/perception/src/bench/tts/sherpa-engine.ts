import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { plainText } from "@titan-design/speech-vet";
import { packageVersions } from "../../corpus/versions.js";
import type { BenchTtsEngine } from "./engine.js";

/** The archive directories of the `bench/models.json` rows these engines read. */
export const SHERPA_KOKORO_DIR = "kokoro-multi-lang-v1_1";
export const POCKET_DIR = "sherpa-onnx-pocket-tts-int8-2026-01-26";
/** Typed as a plain string: the addon ships no declarations, and the shape it is checked against is below. */
const SHERPA_PACKAGE: string = "sherpa-onnx-node";

interface SherpaAudio {
  samples: Float32Array;
  sampleRate: number;
}

interface SherpaRequest {
  text: string;
  enableExternalBuffer: boolean;
  generationConfig: object;
  onProgress: (info: { samples: Float32Array; progress: number }) => number;
}

/** The slice of sherpa-onnx-node 2.0.4's `OfflineTts` this bench drives; tests pass a fake. */
export interface SherpaTtsModule {
  OfflineTts: { createAsync(config: Record<string, unknown>): Promise<{ generateAsync(request: SherpaRequest): Promise<SherpaAudio> }> };
  GenerationConfig: new (options: Record<string, unknown>) => object;
  readWave(path: string): SherpaAudio;
}

interface SherpaEngineSpec {
  name: string;
  modelDir: string;
  threads: number;
  model: Record<string, unknown>;
  generation: Record<string, unknown>;
  unreadable: (text: string) => string[];
}

/** Text goes in without Kokoro markup: sherpa reads its own lexicon, so a `[word](/phonemes/)` reading is the bare word. */
async function openSherpa(sherpa: SherpaTtsModule, spec: SherpaEngineSpec): Promise<BenchTtsEngine> {
  const tts = await sherpa.OfflineTts.createAsync({ model: { ...spec.model, numThreads: spec.threads, provider: "cpu", debug: false }, maxNumSentences: 1 });
  const generationConfig = new sherpa.GenerationConfig(spec.generation);
  return {
    name: spec.name,
    device: "cpu",
    threads: String(spec.threads),
    unreadable: spec.unreadable,
    async speak(text, onFirstAudio) {
      const onProgress = (): number => {
        onFirstAudio();
        return 1;
      };
      const audio = await tts.generateAsync({ text: plainText(text), enableExternalBuffer: false, generationConfig, onProgress });
      return { samples: audio.samples.length, sampleRate: audio.sampleRate };
    },
    describe: () => ({ ...packageVersions(["sherpa-onnx-node"]), model: spec.modelDir, provider: "cpu", threads: String(spec.threads) }),
  };
}

/** Words missing from the lexicon: sherpa's Kokoro skips them with a log line, so the audio would come out short. */
export function lexiconGaps(lexicon: ReadonlySet<string>, text: string): string[] {
  const words = plainText(text).toLowerCase().split(/[^\p{L}\p{N}']+/u).map((w) => w.replace(/^'+|'+$/g, ""));
  return words.filter((w) => w !== "" && !lexicon.has(w));
}

function readLexicon(path: string): Set<string> {
  return new Set(readFileSync(path, "utf8").split("\n").map((line) => line.split(" ", 1)[0]!).filter(Boolean));
}

/** Kokoro v1.1 in sherpa-onnx, layout as in upstream's `test_tts_non_streaming_kokoro_zh_en_lexicon_async.js`. */
export function sherpaKokoroEngine(sherpa: SherpaTtsModule, modelsDir: string, opts: { threads: number; sid: number }): Promise<BenchTtsEngine> {
  const dir = join(modelsDir, SHERPA_KOKORO_DIR);
  const lexicon = readLexicon(join(dir, "lexicon-us-en.txt"));
  const kokoro = { model: join(dir, "model.onnx"), voices: join(dir, "voices.bin"), tokens: join(dir, "tokens.txt"),
    lexicon: `${join(dir, "lexicon-us-en.txt")},${join(dir, "lexicon-zh.txt")}` };
  return openSherpa(sherpa, { name: "sherpa-kokoro", modelDir: SHERPA_KOKORO_DIR, threads: opts.threads, model: { kokoro },
    generation: { sid: opts.sid, speed: 1.0 }, unreadable: (text) => lexiconGaps(lexicon, text) });
}

/** The archive's first reference wav by name, unless one is named. */
function referenceWav(dir: string, name: string | undefined): string {
  const wav = name ?? readdirSync(join(dir, "test_wavs")).filter((f) => f.endsWith(".wav")).sort()[0];
  if (wav === undefined) throw new Error(`no reference wav in ${join(dir, "test_wavs")}`);
  return join(dir, "test_wavs", wav);
}

/**
 * Pocket TTS int8 in sherpa-onnx, cloning a reference voice; layout and generation settings as in upstream's
 * `test_tts_non_streaming_pocket_en_async.js`. Its text front end is a SentencePiece vocabulary, so no word is unreadable.
 */
export function pocketEngine(sherpa: SherpaTtsModule, modelsDir: string, opts: { threads: number; reference?: string }): Promise<BenchTtsEngine> {
  const dir = join(modelsDir, POCKET_DIR);
  const reference = sherpa.readWave(referenceWav(dir, opts.reference));
  const pocket = { lmFlow: join(dir, "lm_flow.int8.onnx"), lmMain: join(dir, "lm_main.int8.onnx"), encoder: join(dir, "encoder.onnx"),
    decoder: join(dir, "decoder.int8.onnx"), textConditioner: join(dir, "text_conditioner.onnx"), vocabJson: join(dir, "vocab.json"),
    tokenScoresJson: join(dir, "token_scores.json"), voiceEmbeddingCacheCapacity: 50 };
  const generation = { speed: 1.0, referenceAudio: reference.samples, referenceSampleRate: reference.sampleRate, numSteps: 5, extra: { max_reference_audio_len: 12, seed: 42 } };
  return openSherpa(sherpa, { name: "pocket", modelDir: POCKET_DIR, threads: opts.threads, model: { pocket }, generation, unreadable: () => [] });
}

function isSherpaTts(mod: unknown): mod is SherpaTtsModule {
  return typeof mod === "object" && mod !== null && typeof Reflect.get(mod, "OfflineTts") === "function";
}

/** The addon is CommonJS and optional for the rest of the product, so it loads only when a sherpa engine is asked for. */
export async function importSherpaTts(): Promise<SherpaTtsModule> {
  const mod: unknown = await import(SHERPA_PACKAGE);
  const exports = isSherpaTts(mod) ? mod : typeof mod === "object" && mod !== null ? Reflect.get(mod, "default") : undefined;
  if (!isSherpaTts(exports)) throw new Error("sherpa-onnx-node has no OfflineTts");
  return exports;
}
