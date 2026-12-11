import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { keywordSpotter, type KeywordSpotterOptions } from "./kws.js";
import { fakeKwsModelDir } from "./sentencepiece.test-helpers.js";
import type { SherpaKeywordResult, SherpaModule, SherpaStream } from "./sherpa-loader.js";
import { FakeStream, own, UnusedSpeakerExtractor } from "./sherpa.test-helpers.js";

const PIECES: [string, number][] = [["▁HE", -1], ["Y", -1], ["▁HEY", -5], ["▁CO", -2], ["A", -2], ["CH", -2], ["▁", -4]];

/** Decodes one chunk per accepted wave and reports `script[n]` as the keyword label for the n-th decode. */
function fakeSherpa(script: string[]) {
  const record: { config: Record<string, unknown>; streams: FakeStream[]; resets: number } = { config: {}, streams: [], resets: 0 };
  let decoded = 0;
  class KeywordSpotter {
    constructor(config: Record<string, unknown>) {
      record.config = config;
    }
    createStream = (): SherpaStream => record.streams[record.streams.push(new FakeStream()) - 1]!;
    isReady = (stream: SherpaStream): boolean => own(record.streams, stream).waves.length > own(record.streams, stream).consumed;
    decode = (stream: SherpaStream): void => void own(record.streams, stream).consumed++;
    reset = (): void => void record.resets++;
    getResult = (): SherpaKeywordResult => ({ keyword: script[decoded++] ?? "", start_time: 1.5, tokens: ["▁CO", "A", "CH"] });
  }
  const module: SherpaModule = { KeywordSpotter, SpeakerEmbeddingExtractor: UnusedSpeakerExtractor };
  return { record, importModule: () => Promise.resolve({ default: module }) };
}

let modelDir = "";
afterEach(() => rmSync(modelDir, { recursive: true, force: true }));

function options(overrides: Partial<KeywordSpotterOptions>): KeywordSpotterOptions {
  modelDir = fakeKwsModelDir(PIECES);
  return { modelDir, keywords: ["hey coach", "coach"], ...overrides };
}

describe("keywordSpotter", () => {
  it("writes each plain phrase as model tokens in the addon's keyword format, labelled by index", async () => {
    const { record, importModule } = fakeSherpa([]);

    await keywordSpotter(options({ importModule, threshold: 0.3, score: 2 }));

    expect(record.config.keywordsBuf).toBe("▁HE Y ▁CO A CH @kw0\n▁CO A CH @kw1");
    expect(record.config.keywordsBufSize).toBe(Buffer.byteLength("▁HE Y ▁CO A CH @kw0\n▁CO A CH @kw1"));
    expect(record.config).toMatchObject({ keywordsThreshold: 0.3, keywordsScore: 2 });
  });

  it("returns a hit carrying the phrase it was given, and resets the addon's stream after it", async () => {
    const { record, importModule } = fakeSherpa(["", "kw1"]);
    const spotter = await keywordSpotter(options({ importModule }));

    const first = spotter.accept(new Float32Array(320));
    const second = spotter.accept(new Float32Array(320));

    expect(first).toEqual([]);
    expect(second).toEqual([{ phrase: "coach", startTime: 1.5, tokens: ["▁CO", "A", "CH"] }]);
    expect(record.resets).toBe(1);
    expect(record.streams[0]!.waves[0]).toEqual({ samples: new Float32Array(320), sampleRate: 16_000 });
  });

  it("flush decodes a silent tail, ends the stream and starts a new one for the next clip", async () => {
    const { record, importModule } = fakeSherpa(["kw0"]);
    const spotter = await keywordSpotter(options({ importModule, sampleRate: 8_000 }));

    const hits = spotter.flush();
    spotter.accept(new Float32Array(10));

    expect(hits.map((hit) => hit.phrase)).toEqual(["hey coach"]);
    expect(record.streams[0]!.waves[0]!.samples).toEqual(new Float32Array(3_200));
    expect(record.streams[0]!.finished).toBe(true);
    expect(record.streams[1]!.waves).toHaveLength(1);
  });

  it("reset gives the next clip a fresh stream", async () => {
    const { record, importModule } = fakeSherpa([]);
    const spotter = await keywordSpotter(options({ importModule }));

    spotter.reset();
    spotter.accept(new Float32Array(10));

    expect(record.streams).toHaveLength(2);
    expect(record.streams[0]!.waves).toEqual([]);
  });

  it("loads the int8 transducer when asked and the float one by default", async () => {
    const quantized = fakeSherpa([]);
    const float = fakeSherpa([]);
    const base = options({});

    await keywordSpotter({ ...base, importModule: quantized.importModule, quantized: true });
    await keywordSpotter({ ...base, importModule: float.importModule });

    expect(quantized.record.config.modelConfig).toMatchObject({ transducer: { encoder: join(modelDir, "encoder-epoch-1.int8.onnx") } });
    expect(float.record.config.modelConfig).toMatchObject({ transducer: { encoder: join(modelDir, "encoder-epoch-1.onnx") } });
  });

  it("refuses a phrase with characters the model has no token for, naming the phrase and characters", async () => {
    const { importModule } = fakeSherpa([]);

    await expect(keywordSpotter(options({ importModule, keywords: ["coach", "hey ç"] }))).rejects.toThrow(
      /no token for: "hey ç" \(Ç\)/,
    );
  });

  it("names the install command when the native addon is absent", async () => {
    const importModule = () => Promise.reject(new Error("Cannot find module"));

    await expect(keywordSpotter(options({ importModule }))).rejects.toThrow(
      "sherpa-onnx-node is not installed; run `npm i sherpa-onnx-node` to use keywordSpotter",
    );
  });
});
