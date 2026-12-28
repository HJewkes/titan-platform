import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readSentencePieceModel, tokenisePhrase, type TokenisedPhrase } from "./sentencepiece.js";
import {
  importSherpa,
  loadSherpa,
  type ModuleImporter,
  type SherpaKeywordSpotter,
  type SherpaStream,
} from "./sherpa-loader.js";

export interface KeywordSpotterOptions {
  /** An extracted sherpa-onnx KWS transducer: encoder, decoder and joiner `.onnx`, `tokens.txt` and `bpe.model`. */
  modelDir: string;
  /** Plain phrases; the caller owns the list. */
  keywords: readonly string[];
  /** Trigger threshold, 0 to 1; higher means fewer accepts. The addon's default is 0.25. */
  threshold?: number;
  /** Boost on the keyword path during search; higher means more accepts. The addon's default is 1.0. */
  score?: number;
  /** Picks the `.int8.onnx` files instead of the float ones. */
  quantized?: boolean;
  sampleRate?: number;
  numThreads?: number;
  importModule?: ModuleImporter;
}

export interface KeywordHit {
  phrase: string;
  /** Seconds from the start of the stream, as the addon reports it. */
  startTime: number;
  tokens: string[];
}

export interface KeywordSpotter {
  readonly keywords: readonly TokenisedPhrase[];
  /** Feeds samples (mono float in [-1, 1] at `sampleRate`) and returns the keywords completed by them. */
  accept(samples: Float32Array): KeywordHit[];
  /** Ends the clip, decoding a short silent tail so a keyword at the very end still fires, then starts a new clip. */
  flush(): KeywordHit[];
  /** Drops the current clip's stream and starts a new one. */
  reset(): void;
}

const FEATURE = "keywordSpotter";
const LABEL_PREFIX = "kw";
const TAIL_PADDING_S = 0.4;

/** Tokenises each phrase with the model's own `bpe.model`, for callers that want to vet a list before spotting. */
export function tokeniseKeywords(modelDir: string, phrases: readonly string[]): TokenisedPhrase[] {
  const scores = readSentencePieceModel(readFileSync(join(modelDir, "bpe.model")));
  return [...new Set(phrases)].map((phrase) => tokenisePhrase(phrase, scores));
}

/** One line per phrase in the addon's keyword format, labelled by index so any phrase text survives the round trip. */
export function keywordLines(keywords: readonly TokenisedPhrase[]): string {
  const untokenisable = keywords.filter((k) => k.unknown.length > 0 || k.tokens.length === 0);
  if (untokenisable.length > 0) {
    const detail = untokenisable.map((k) => `"${k.phrase}" (${k.unknown.join(" ") || "empty"})`).join(", ");
    throw new Error(`keywordSpotter: these phrases have characters the model has no token for: ${detail}`);
  }
  return keywords.map((k, i) => `${k.tokens.join(" ")} @${LABEL_PREFIX}${i}`).join("\n");
}

function transducerFiles(modelDir: string, quantized: boolean): Record<string, string> {
  const files = readdirSync(modelDir).filter((f) => f.endsWith(".onnx") && f.includes(".int8.") === quantized);
  const pick = (part: string): string => {
    const found = files.find((f) => f.startsWith(`${part}-`) || f === `${part}.onnx`);
    if (found === undefined) throw new Error(`keywordSpotter: no ${part} model in ${modelDir}`);
    return join(modelDir, found);
  };
  return { encoder: pick("encoder"), decoder: pick("decoder"), joiner: pick("joiner") };
}

function spotterConfig(options: KeywordSpotterOptions, buffer: string): Record<string, unknown> {
  return {
    featConfig: { sampleRate: options.sampleRate ?? 16_000, featureDim: 80 },
    modelConfig: {
      transducer: transducerFiles(options.modelDir, options.quantized ?? false),
      tokens: join(options.modelDir, "tokens.txt"),
      numThreads: options.numThreads ?? 1,
      provider: "cpu",
      debug: 0,
    },
    keywordsBuf: buffer,
    keywordsBufSize: Buffer.byteLength(buffer),
    ...(options.threshold === undefined ? {} : { keywordsThreshold: options.threshold }),
    ...(options.score === undefined ? {} : { keywordsScore: options.score }),
  };
}

function drain(spotter: SherpaKeywordSpotter, stream: SherpaStream, keywords: readonly TokenisedPhrase[]): KeywordHit[] {
  const hits: KeywordHit[] = [];
  while (spotter.isReady(stream)) {
    spotter.decode(stream);
    const result = spotter.getResult(stream);
    if (result.keyword === "") continue;
    const phrase = keywords[Number(result.keyword.slice(LABEL_PREFIX.length))]?.phrase ?? result.keyword;
    hits.push({ phrase, startTime: result.start_time, tokens: result.tokens });
    // The addon keeps reporting a keyword until its stream is reset.
    spotter.reset(stream);
  }
  return hits;
}

/** Opens a streaming keyword spotter over sherpa-onnx-node, one stream per clip. */
export async function keywordSpotter(options: KeywordSpotterOptions): Promise<KeywordSpotter> {
  const keywords = tokeniseKeywords(options.modelDir, options.keywords);
  const buffer = keywordLines(keywords);
  const sherpa = await loadSherpa(options.importModule ?? importSherpa, FEATURE);
  const spotter = new sherpa.KeywordSpotter(spotterConfig(options, buffer));
  const sampleRate = options.sampleRate ?? 16_000;
  let stream = spotter.createStream();
  const accept = (samples: Float32Array): KeywordHit[] => {
    stream.acceptWaveform({ samples, sampleRate });
    return drain(spotter, stream, keywords);
  };
  return {
    keywords,
    accept,
    flush() {
      const hits = accept(new Float32Array(Math.round(sampleRate * TAIL_PADDING_S)));
      stream.inputFinished();
      hits.push(...drain(spotter, stream, keywords));
      stream = spotter.createStream();
      return hits;
    },
    reset() {
      stream = spotter.createStream();
    },
  };
}
