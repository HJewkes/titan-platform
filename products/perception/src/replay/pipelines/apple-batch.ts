import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Emit, ReplayPipeline } from "@titan-design/media-replay";
import { z } from "zod";
import { sileroFactory, type SileroSegments, type SttContext } from "./stt-common.js";
import { runProgram, type RunProgram, type Transcribe } from "./whisper-cli.js";
import { whisperSegments } from "./whisper-server.js";

const AppleBatchParams = z.object({
  /** The Swift transcriber; a bare name is looked up on PATH. */
  exe: z.string().min(1).default("dc-apple-transcribe"),
  locale: z.string().min(1).default("en-US"),
  segmenter: z.record(z.string(), z.number()).optional(),
});

/** What `dc-apple-transcribe transcribe` prints: one JSON object whose words carry the text. */
const TranscribeOutput = z.object({ words: z.array(z.object({ text: z.string() })) });

/** The words' text joined by spaces; output that is not the tool's JSON is an error, never an empty final. */
export function appleText(stdout: string): string {
  const parsed = TranscribeOutput.safeParse(JSON.parse(stdout));
  if (!parsed.success) throw new Error(`dc-apple-transcribe printed no words list: ${stdout.slice(0, 200)}`);
  return parsed.data.words.map((w) => w.text.trim()).filter((t) => t !== "").join(" ");
}

/**
 * One `dc-apple-transcribe transcribe LOCALE WAV` process per segment. Each segment gets its own
 * scratch directory, removed whether the process succeeds or fails.
 */
export function appleTranscriber(apple: { exe: string; locale: string }, run: RunProgram, live: Set<number>): Transcribe {
  return async (wav) => {
    const scratch = await mkdtemp(join(tmpdir(), "apple-batch-"));
    try {
      const file = join(scratch, "segment.wav");
      await writeFile(file, wav);
      return appleText(await run(apple.exe, ["transcribe", apple.locale, file], live));
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  };
}

/** The seams `loadAppleBatch` reads; tests pass fakes. */
export interface AppleBatchDeps {
  platform: NodeJS.Platform;
  run: RunProgram;
  segments: (ctx: SttContext, segmenter: unknown) => () => SileroSegments;
}

const realDeps: AppleBatchDeps = { platform: process.platform, run: runProgram, segments: sileroFactory };

/**
 * The `apple-batch` pipeline from a `bench/pipelines.json` row: the shared Silero segments, each
 * transcribed by Apple's SpeechTranscriber into a `final`. macOS only, refused elsewhere before
 * anything loads; no process outlives its segment, so there is nothing to stop at dispose.
 */
export function loadAppleBatch(row: unknown, ctx: SttContext, deps: AppleBatchDeps = realDeps): { create: (emit: Emit) => ReplayPipeline; dispose: () => Promise<void>; childPids: () => number[] } {
  if (deps.platform !== "darwin") throw new Error(`apple-batch runs only on macOS (Apple SpeechTranscriber); this host is ${deps.platform}`);
  const params = AppleBatchParams.parse(row);
  const segments = deps.segments(ctx, params.segmenter);
  const live = new Set<number>();
  return {
    create: whisperSegments(appleTranscriber(params, deps.run, live), segments),
    dispose: () => Promise.resolve(),
    childPids: () => [...live],
  };
}
