import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Emit, ReplayPipeline } from "@titan-design/media-replay";
import type { SegmenterOpts, Vad } from "@titan-design/speech-vad";
import { encodeWav } from "@titan-design/speech-tts";
import { z } from "zod";
import { lazyVad, vadSegments, VadParams } from "./always-listening.js";
import { keywordPhrases } from "./kws.js";

/** Text for one closed utterance; batch, so the whole segment is in hand. */
export type Transcribe = (samples: Float32Array) => Promise<string>;

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const normalize = (text: string): string =>
  text.toLowerCase().replace(/\s+/g, " ").trim().replace(/^[^\p{L}\p{N}]+/u, "").replace(/[^\p{L}\p{N}]+$/u, "");

/**
 * The baseline listener's wake match as it stands: lower-cased, whitespace collapsed, outer punctuation trimmed, then the
 * first phrase in list order found as whole words. Inner punctuation is kept, so "hey, coach" does not match
 * "hey coach"; that is the method under test, not a bug to fix here.
 */
export function matchWakePhrase(transcript: string, phrases: readonly string[]): string | undefined {
  const text = normalize(transcript.replace(/\[[^\]]*\]|\([^)]*\)/g, " "));
  return phrases.find((phrase) => new RegExp(`\\b${escapeRegex(normalize(phrase))}\\b`).test(text));
}

/** Silero segmenter, a batch transcription per utterance, then the text match: a `final` per utterance and a `wake` per match. */
export function textKeyword(vad: () => Promise<Vad>, segmenter: SegmenterOpts, transcribe: Transcribe, phrases: readonly string[]) {
  return (emit: Emit): ReplayPipeline =>
    vadSegments(vad, segmenter, async (samples) => {
      const text = (await transcribe(samples)).trim();
      emit("final", { text });
      const phrase = matchWakePhrase(text, phrases);
      if (phrase !== undefined) emit("wake", { phrase, text });
    });
}

export interface WhisperCliOptions {
  binary: string;
  model: string;
  threads?: number;
}

/**
 * One `whisper-cli` process per utterance, the cold path the baseline listener pays. Kept minimal on purpose: fold it into
 * the STT slice's whisper helper once both are on main.
 */
export function whisperCli(options: WhisperCliOptions): { transcribe: Transcribe; childPids: () => readonly number[] } {
  const running = new Set<number>();
  const transcribe: Transcribe = async (samples) => {
    const dir = await mkdtemp(join(tmpdir(), "text-keyword-"));
    try {
      const wav = join(dir, "segment.wav");
      await writeFile(wav, encodeWav({ samples, sampleRate: 16_000 }));
      const args = ["-m", options.model, "-f", wav, "-nt", "-np", "-t", String(options.threads ?? 4)];
      return await new Promise<string>((resolve, reject) => {
        const child = execFile(options.binary, args, (error, stdout) => (error ? reject(error) : resolve(stdout)));
        if (child.pid !== undefined) running.add(child.pid);
        child.on("exit", () => child.pid !== undefined && running.delete(child.pid));
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
  return { transcribe, childPids: () => [...running] };
}

const TextKeywordParams = VadParams.extend({
  keywords: z.string().min(1),
  whisperCli: z.string().min(1),
  whisperModel: z.string().min(1),
  threads: z.number().int().positive().optional(),
});

export function loadTextKeyword(params: Record<string, unknown> | undefined, modelDir: string) {
  const parsed = TextKeywordParams.parse(params ?? {});
  const cli = whisperCli({ binary: join(modelDir, parsed.whisperCli), model: join(modelDir, parsed.whisperModel), ...(parsed.threads ? { threads: parsed.threads } : {}) });
  const create = textKeyword(lazyVad(modelDir, parsed), parsed.segmenter, cli.transcribe, keywordPhrases(parsed.keywords));
  return { create, dispose: () => Promise.resolve(), childPids: cli.childPids };
}
