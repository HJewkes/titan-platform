import { describe, expect, it } from "vitest";
import type { SherpaModule, SherpaStream } from "./sherpa-loader.js";
import { FakeStream, own, UnusedKeywordSpotter } from "./sherpa.test-helpers.js";
import { speakerEmbedder } from "./speaker.js";

/** An extractor whose embedding is [sample count, sample rate], computed into one shared buffer as the addon's is. */
function fakeSherpa(minSamples = 1) {
  const record: { config: Record<string, unknown>; streams: FakeStream[] } = { config: {}, streams: [] };
  const shared = new Float32Array(2);
  const firstWave = (stream: SherpaStream) => own(record.streams, stream).waves[0]!;
  class SpeakerEmbeddingExtractor {
    readonly dim = 2;
    constructor(config: Record<string, unknown>) {
      record.config = config;
    }
    createStream = (): SherpaStream => record.streams[record.streams.push(new FakeStream()) - 1]!;
    isReady = (stream: SherpaStream): boolean => firstWave(stream).samples.length >= minSamples;
    compute = (stream: SherpaStream): Float32Array => {
      shared.set([firstWave(stream).samples.length, firstWave(stream).sampleRate]);
      return shared;
    };
  }
  const module: SherpaModule = { KeywordSpotter: UnusedKeywordSpotter, SpeakerEmbeddingExtractor };
  return { record, importModule: () => Promise.resolve(module) };
}

describe("speakerEmbedder", () => {
  it("embeds each utterance on its own finished stream at the given sample rate", async () => {
    const { record, importModule } = fakeSherpa();
    const embedder = await speakerEmbedder({ modelPath: "/models/speaker.onnx", sampleRate: 8_000, importModule });

    const embedding = embedder.embed(new Float32Array(400));

    expect(embedder.dim).toBe(2);
    expect([...embedding]).toEqual([400, 8_000]);
    expect(record.streams.map((stream) => stream.finished)).toEqual([true]);
    expect(record.config).toMatchObject({ model: "/models/speaker.onnx", numThreads: 1 });
  });

  it("returns embeddings that later calls do not overwrite", async () => {
    const { importModule } = fakeSherpa();
    const embedder = await speakerEmbedder({ modelPath: "m.onnx", importModule });

    const first = embedder.embed(new Float32Array(100));
    embedder.embed(new Float32Array(200));

    expect([...first]).toEqual([100, 16_000]);
  });

  it("throws on an utterance too short for the model", async () => {
    const { importModule } = fakeSherpa(1_000);
    const embedder = await speakerEmbedder({ modelPath: "m.onnx", importModule });

    expect(() => embedder.embed(new Float32Array(10))).toThrow(/too short to embed/);
  });

  it("names the install command when the addon exports neither class", async () => {
    await expect(speakerEmbedder({ modelPath: "m.onnx", importModule: () => Promise.resolve({ default: {} }) })).rejects.toThrow(
      "run `npm i sherpa-onnx-node` to use speakerEmbedder",
    );
  });
});
