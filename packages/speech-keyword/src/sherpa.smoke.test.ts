import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cosine, enrol } from "./cosine.js";
import { keywordSpotter, tokeniseKeywords } from "./kws.js";
import { speakerEmbedder } from "./speaker.js";
import { readPcm16Mono } from "./wav.test-helpers.js";

// Runs only on request, against models fetched outside the repo from the sherpa-onnx release pages:
// PERCEPTION_MODEL_DIR=<dir holding the extracted KWS archive and the two speaker .onnx files>
// PERCEPTION_CORPUS_DIR=<perception corpus root, for the ls-read speaker check>
// TITAN_TEST_HOST_STATE=1 pnpm vitest run packages/speech-keyword/src/sherpa.smoke
// The host-state switch matters: the vitest env isolation unsets PERCEPTION_CORPUS_DIR.
const modelDir = process.env.PERCEPTION_MODEL_DIR ?? "";
const corpusDir = process.env.PERCEPTION_CORPUS_DIR ?? "";
const KWS_DIR = join(modelDir, "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01");
const SPEAKER_MODELS = ["wespeaker_en_voxceleb_resnet34_LM.onnx", "3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx"];
const MANIFEST = new URL("../../../products/perception/corpus/manifest.json", import.meta.url);

interface ManifestClip {
  id: string;
  set: string;
  sha256: string;
  ext: string;
  labels: { speaker?: string };
}

function isLabelledClip(clip: unknown): clip is ManifestClip {
  if (typeof clip !== "object" || clip === null) return false;
  const labels: unknown = Reflect.get(clip, "labels");
  return typeof Reflect.get(clip, "sha256") === "string" && typeof labels === "object" && labels !== null;
}

function lsReadBySpeaker(): Map<string, string[]> {
  const manifest: unknown = JSON.parse(readFileSync(MANIFEST, "utf8"));
  const listed: unknown = typeof manifest === "object" && manifest !== null ? Reflect.get(manifest, "clips") : [];
  const clips = Array.isArray(listed) ? listed.filter(isLabelledClip) : [];
  const bySpeaker = new Map<string, string[]>();
  for (const clip of clips.filter((c) => c.set === "ls-read" && c.labels.speaker !== undefined)) {
    const path = join(corpusDir, "blobs", "sha256", clip.sha256.slice(0, 2), `${clip.sha256}.${clip.ext}`);
    bySpeaker.set(clip.labels.speaker!, [...(bySpeaker.get(clip.labels.speaker!) ?? []), path]);
  }
  return bySpeaker;
}

describe.skipIf(!modelDir)("keywordSpotter on the gigaspeech KWS model", () => {
  it("tokenises the archive's own raw keywords exactly as its keywords.txt lists them", () => {
    const raw = readFileSync(join(KWS_DIR, "keywords_raw.txt"), "utf8").trim().split("\n");
    const listed = readFileSync(join(KWS_DIR, "keywords.txt"), "utf8").trim().split("\n");

    const tokenised = tokeniseKeywords(KWS_DIR, raw).map((k) => k.tokens.join(" "));

    expect(tokenised).toEqual(listed.slice(0, raw.length));
  });

  it("spots the archive's test keywords in its own test wavs", async () => {
    const spotter = await keywordSpotter({ modelDir: KWS_DIR, keywords: ["light up", "lovely child", "forever"] });
    const heard = ["0.wav", "1.wav"].map((wav) => {
      const hits = spotter.accept(readPcm16Mono(join(KWS_DIR, "test_wavs", wav)).samples);
      return [...hits, ...spotter.flush()].map((hit) => hit.phrase);
    });

    expect(spotter.keywords.map((k) => k.tokens.join(" "))).toEqual(
      readFileSync(join(KWS_DIR, "test_wavs", "test_keywords.txt"), "utf8").trim().split("\n"),
    );
    expect(heard).toEqual([["light up"], ["lovely child", "forever"]]);
  });

  it("tokenises the candidate wake phrases with no unknown characters", () => {
    const phrases = tokeniseKeywords(KWS_DIR, ["coach", "hey coach", "claude", "hey claude"]);
    console.log(phrases.map((p) => `${p.phrase}: ${p.tokens.join(" ")}`).join("\n"));

    expect(phrases.filter((p) => p.unknown.length > 0)).toEqual([]);
  });
});

describe.skipIf(!modelDir || !corpusDir)("speakerEmbedder on two ls-read speakers", () => {
  it.each(SPEAKER_MODELS)("scores same-speaker pairs above different-speaker pairs with %s", async (model) => {
    const embedder = await speakerEmbedder({ modelPath: join(modelDir, model) });
    const [a, b] = [...lsReadBySpeaker().values()].map((paths) => paths.map((p) => embedder.embed(readPcm16Mono(p).samples)));
    const same = [cosine(a![0]!, a![1]!), cosine(b![0]!, b![1]!), cosine(enrol([a![0]!, a![1]!]), a![2]!)];
    const different = [cosine(a![0]!, b![0]!), cosine(a![1]!, b![1]!), cosine(enrol([a![0]!, a![1]!]), b![2]!)];
    console.log(`${model} dim ${embedder.dim} same ${same.map((s) => s.toFixed(3))} different ${different.map((s) => s.toFixed(3))}`);

    expect(Math.min(...same)).toBeGreaterThan(Math.max(...different));
  }, 120_000);
});

describe.skipIf(!modelDir)("sherpa-onnx-node beside onnxruntime-node in one process", () => {
  it("runs one call through each runtime", async () => {
    const ort = await import("onnxruntime-node");
    const modelPath = join(modelDir, SPEAKER_MODELS[0]!);
    const session = await ort.InferenceSession.create(modelPath);
    const frames = 200;
    const features = new ort.Tensor("float32", new Float32Array(frames * 80).fill(0.1), [1, frames, 80]);
    const outputs = await session.run({ [session.inputNames[0]!]: features });
    const embedder = await speakerEmbedder({ modelPath });
    const embedding = embedder.embed(new Float32Array(32_000).map((_, i) => Math.sin(i / 7) * 0.1));

    expect(outputs[session.outputNames[0]!]!.dims.at(-1)).toBe(embedder.dim);
    expect(embedding.length).toBe(embedder.dim);
  }, 120_000);
});
