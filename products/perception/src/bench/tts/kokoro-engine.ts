import { packageVersions } from "../../corpus/versions.js";
import type { BenchTtsEngine } from "./engine.js";

const MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX-timestamped";
const IS_WORD = /[\p{L}\p{N}]/u;

/**
 * speech-tts's Kokoro fp32 over transformers.js, on the host's speech runtime, as the corpus build uses it. Its
 * audio arrives whole when `synthesize` resolves. A word the G2P gives no phonemes is the provider's own
 * `unknownWords: "fail"` test, run before speaking.
 */
export async function kokoroEngine(voice: string): Promise<BenchTtsEngine> {
  const [{ misakiEnglish }, tts] = await Promise.all([import("@titan-design/speech-g2p"), import("@titan-design/speech-tts")]);
  const runtime = tts.runtimeOptions(await tts.resolveSpeechRuntime(), "tts");
  const g2p = misakiEnglish();
  const provider = tts.kokoroProvider({ g2p, unknownWords: "fail", voices: [voice], ...runtime });
  return {
    name: "kokoro",
    device: runtime.device === "cpu" ? "cpu" : "gpu",
    threads: "onnxruntime default",
    unreadable: (text) => g2p.tokens(text).flatMap((t) => (IS_WORD.test(t.text) && !t.phonemes ? [t.text] : [])),
    async speak(text) {
      const { audio } = await provider.synthesize({ text }, voice);
      return { samples: audio.samples.length, sampleRate: audio.sampleRate };
    },
    describe: () => ({
      ...packageVersions(["@titan-design/speech-tts", "@titan-design/speech-g2p", "kokoro-js", "@huggingface/transformers"]),
      model: MODEL,
      dtype: "fp32",
      device: runtime.device,
      voice,
    }),
  };
}
