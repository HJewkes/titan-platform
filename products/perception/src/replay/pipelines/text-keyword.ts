import { join } from "node:path";
import type { Emit, ReplayPipeline } from "@titan-design/media-replay";
import type { SegmenterOpts, Vad } from "@titan-design/speech-vad";
import { z } from "zod";
import { lazyVad, vadSegments, VadParams } from "./always-listening.js";
import { keywordPhrases } from "./kws.js";
import { floatToInt16 } from "./stt-common.js";
import { cliTranscriber, runProgram, wavBytes, WHISPER_CPP_BIN, type RunProgram, type WhisperCliOptions } from "./whisper-cli.js";

/** Text for one closed utterance; batch, so the whole segment is in hand. */
type Transcribe = (samples: Float32Array) => Promise<string>;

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

/** The pinned `whisper-cli` once per utterance, the cold path the baseline listener pays. */
function utteranceTranscriber(cli: WhisperCliOptions, run: RunProgram): { transcribe: Transcribe; childPids: () => readonly number[] } {
  const live = new Set<number>();
  const transcribe = cliTranscriber(cli, run, live);
  return { transcribe: (samples) => transcribe(wavBytes(floatToInt16(samples))), childPids: () => [...live] };
}

const TextKeywordParams = VadParams.extend({
  keywords: z.string().min(1),
  /** A whisper.cpp build's `bin` directory, relative to the model directory; the pinned build unless a row names another. */
  bin: z.string().min(1).default(WHISPER_CPP_BIN),
  whisperModel: z.string().min(1),
  threads: z.number().int().positive().default(4),
});

/** The process boundary `loadTextKeyword` crosses: the Silero session and each `whisper-cli` run; tests pass fakes. */
export interface TextKeywordDeps {
  vad: typeof lazyVad;
  run: RunProgram;
}

export function loadTextKeyword(params: Record<string, unknown> | undefined, modelDir: string, deps: TextKeywordDeps = { vad: lazyVad, run: runProgram }) {
  const parsed = TextKeywordParams.parse(params ?? {});
  const cli = utteranceTranscriber({ exe: join(modelDir, parsed.bin, "whisper-cli"), model: join(modelDir, parsed.whisperModel), threads: parsed.threads }, deps.run);
  const create = textKeyword(deps.vad(modelDir, parsed), parsed.segmenter, cli.transcribe, keywordPhrases(parsed.keywords));
  return { create, dispose: () => Promise.resolve(), childPids: cli.childPids };
}
