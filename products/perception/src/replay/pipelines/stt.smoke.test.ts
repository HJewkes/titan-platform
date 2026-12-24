import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRecognizer, inThreadClient, recognizerConfig, SherpaSttParams, sherpaStt } from "./sherpa-stt.js";
import { pinnedModelPath, SAMPLE_RATE, sileroFactory, sttContext } from "./stt-common.js";
import { WHISPER_CPP_BIN, WHISPER_CPP_DIR } from "./whisper-cli.js";
import { serverTranscriber, startWhisperServer } from "./whisper-server.js";

// Runs only on request, against models put in place by `bench models fetch` and a whisper.cpp
// build in the same directory (see the README's bench section):
// PERCEPTION_MODEL_DIR=<model dir> TITAN_TEST_HOST_STATE=1 pnpm vitest run products/perception/src/replay/pipelines/stt.smoke
// The root vitest config gives each smoke file its own process: native runtimes abort in a second worker thread.
const modelDir = process.env.PERCEPTION_MODEL_DIR ?? "";

/** The 44-byte-header 16-bit mono WAVs both archives ship, as float samples. */
function readWav16(path: string): Float32Array {
  const bytes = readFileSync(path);
  const pcm = new Int16Array(bytes.buffer.slice(bytes.byteOffset + 44, bytes.byteOffset + bytes.byteLength));
  return Float32Array.from(pcm, (s) => s / 32768);
}

function frames(samples: Float32Array, frame = 320) {
  return Array.from({ length: Math.ceil(samples.length / frame) }, (_, index) => ({
    kind: "audio" as const, t_us: index * 20_000, samples: samples.subarray(index * frame, (index + 1) * frame), sampleRate: SAMPLE_RATE, tail: false, index, scheduled_ns: 0n, host_ns: 0n, lateness_ns: 0n,
  }));
}

describe.skipIf(!modelDir)("STT pipelines on real models", () => {
  const ctx = sttContext(process.env);

  it("sherpa-stt decodes the Nemotron archive's own test wav, with Silero v6.3 loaded in the same process", async () => {
    const params = SherpaSttParams.parse({ model: "nemotron-streaming-en-0.6b-560ms-int8", endpoint: "segmenter" });
    const dir = pinnedModelPath(params.model, ctx.modelDir, ctx.models);
    const recognizer = createRecognizer(createRequire(import.meta.url)("sherpa-onnx-node"), recognizerConfig(dir, params));
    const client = inThreadClient(recognizer, { useEndpoint: false, tailPaddingSamples: 9600, sampleRate: SAMPLE_RATE });
    const finals: string[] = [];
    const pipeline = sherpaStt(client, sileroFactory(ctx, {}))((kind, attrs) => kind === "final" && finals.push(String(attrs?.text)));

    for (const frame of frames(readWav16(join(dir, "test_wavs", "0.wav")))) await pipeline.push(frame);
    await pipeline.flush();

    expect(finals.join(" ").toLowerCase()).toContain("yellow lamps would light up");
  }, 120_000);

  it("whisper-server transcribes whisper.cpp's jfk sample, with and without a prompt", async () => {
    const server = startWhisperServer({ exe: join(modelDir, WHISPER_CPP_BIN, "whisper-server"), model: pinnedModelPath("whisper-ggml-small.en", ctx.modelDir, ctx.models), threads: 8 });
    try {
      const wav = new Uint8Array(readFileSync(join(modelDir, WHISPER_CPP_DIR, "samples", "jfk.wav")));
      const plain = await serverTranscriber(await server.baseUrl, {})(wav);
      const prompted = await serverTranscriber(await server.baseUrl, { prompt: "pnpm, SQLite" })(wav);

      expect(plain.toLowerCase()).toContain("ask not what your country can do for you");
      expect(prompted.toLowerCase()).toContain("ask not what your country");
    } finally {
      await server.stop();
    }
  }, 180_000);
});
