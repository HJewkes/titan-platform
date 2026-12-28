import { readFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { clipPath, parseManifest, toFloat, type Clip } from "@titan-design/media-replay";
import { describe, expect, it } from "vitest";
import { smartTurn, type TurnDetector } from "./smart-turn.js";

// Runs only on request: it loads the real Smart Turn v3.2 CPU model and scores the st-eot clips of the perception
// corpus. Vitest's setup unsets PERCEPTION_CORPUS_DIR, so pass TITAN_TEST_HOST_STATE=1 as well:
// TITAN_TEST_HOST_STATE=1 PERCEPTION_MODEL_DIR=<dir> PERCEPTION_CORPUS_DIR=<root> pnpm vitest run smart-turn.smoke
const modelDir = process.env.PERCEPTION_MODEL_DIR;
const corpusDir = process.env.PERCEPTION_CORPUS_DIR;

const MODEL_FILE = "smart-turn-v3.2-cpu.onnx";
const MANIFEST = new URL("../../../products/perception/corpus/manifest.json", import.meta.url);
// The human_5 row of the model repo's benchmarks/smart-turn-v3.2-cpu.md at revision f766f81d (line 56): st-eot is
// human speech only, and the English row (line 34) pools synthetic sets.
const PUBLISHED_HUMAN_ACCURACY = 96.02;
// At n = 200 this gate cannot detect a wrong front end (right-padding scored 93.0 and no normalisation 96.5 here), so
// the left-padding and normalisation unit tests in features.test.ts are the real guard.
const TOLERANCE_POINTS = 2;

interface Tally {
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  ms: number[];
}

// The importer writes 16-bit mono PCM with a 44-byte canonical header.
function readPcm16(path: string): Float32Array {
  const bytes = readFileSync(path);
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset + 44, (bytes.length - 44) / 2);
  return toFloat(pcm);
}

async function scoreClips(detector: TurnDetector, clips: readonly Clip[], root: string): Promise<Tally> {
  const tally: Tally = { tp: 0, fp: 0, tn: 0, fn: 0, ms: [] };
  for (const clip of clips) {
    const samples = readPcm16(clipPath(root, clip.sha256, clip.ext));
    const started = performance.now();
    const { complete } = await detector.predict(samples);
    tally.ms.push(performance.now() - started);
    const truth = clip.labels.endpoint === true;
    if (complete) tally[truth ? "tp" : "fp"] += 1;
    else tally[truth ? "fn" : "tn"] += 1;
  }
  return tally;
}

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? Number.NaN;
}

describe.skipIf(modelDir === undefined || corpusDir === undefined)("Smart Turn v3.2 CPU on st-eot", () => {
  it("lands within 2 points of the published human-recording accuracy", { timeout: 300_000 }, async () => {
    const root = corpusDir ?? "";
    const clips = parseManifest(JSON.parse(readFileSync(MANIFEST, "utf8"))).clips.filter((c) => c.set === "st-eot");
    const detector = await smartTurn({ modelPath: join(modelDir ?? "", MODEL_FILE) });

    const { tp, fp, tn, fn, ms } = await scoreClips(detector, clips, root);

    const accuracy = (100 * (tp + tn)) / clips.length;
    const report = { n: clips.length, tp, fp, tn, fn, accuracy, precision: tp / (tp + fp), recall: tp / (tp + fn) };
    console.log(JSON.stringify({ ...report, p50Ms: percentile(ms, 50), p95Ms: percentile(ms, 95) }));
    expect(clips).toHaveLength(200);
    expect(Math.abs(accuracy - PUBLISHED_HUMAN_ACCURACY)).toBeLessThanOrEqual(TOLERANCE_POINTS);
  });
});
