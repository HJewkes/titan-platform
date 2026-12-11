import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { Option, type Command } from "commander";
import { latencyStats, sha256File, type ReplayEvent } from "@titan-design/media-replay";
import { PACKAGE_DIR } from "../paths.js";
import { machineClass } from "../replay/report.js";
import { modelDir } from "./models.js";
import { processProbe, resourceSampler, startSampling, type ResourceProbe } from "./resources.js";
import { hostRole } from "./rules.js";
import { realClock, type BenchTtsEngine, type Clock } from "./tts/engine.js";
import { kokoroEngine } from "./tts/kokoro-engine.js";
import { defaultRepliesFile, readReplies } from "./tts/replies.js";
import { ttsMarkdown, ttsReport, type TtsResources } from "./tts/report.js";
import { runTtsBench } from "./tts/run.js";
import { importSherpaTts, pocketEngine, sherpaKokoroEngine } from "./tts/sherpa-engine.js";

const ENGINES = ["kokoro", "sherpa-kokoro", "pocket"] as const;

export interface TtsOptions {
  engine: (typeof ENGINES)[number];
  out: string;
  replies?: string;
  dir?: string;
  threads: string;
  voice: string;
  sid: string;
  reference?: string;
}

export interface TtsCliDeps {
  write: (line: string) => void;
  env: Readonly<Record<string, string | undefined>>;
  /** Tests pass fakes for these; unset, the real engines, clock, process probe and git. */
  engine?: (opts: TtsOptions, modelsDir: string) => Promise<BenchTtsEngine>;
  clock?: Clock;
  probe?: ResourceProbe;
  gitSha?: () => Promise<string>;
}

async function realEngine(opts: TtsOptions, modelsDir: string): Promise<BenchTtsEngine> {
  if (opts.engine === "kokoro") return kokoroEngine(opts.voice);
  const sherpa = await importSherpaTts();
  const threads = Number(opts.threads);
  if (opts.engine === "sherpa-kokoro") return sherpaKokoroEngine(sherpa, modelsDir, { threads, sid: Number(opts.sid) });
  return pocketEngine(sherpa, modelsDir, { threads, ...(opts.reference ? { reference: opts.reference } : {}) });
}

async function packageGitSha(): Promise<string> {
  try {
    return (await promisify(execFile)("git", ["rev-parse", "HEAD"], { cwd: PACKAGE_DIR })).stdout.trim();
  } catch {
    return "unknown";
  }
}

function resourcesOf(notes: readonly ReplayEvent[]): TtsResources {
  const cpu = notes.flatMap((n) => (typeof n.attrs?.cpu === "number" ? [n.attrs.cpu] : []));
  const rss = notes.flatMap((n) => (typeof n.attrs?.rss === "number" ? [n.attrs.rss] : []));
  return { cpuPct: latencyStats(cpu), rssPeakMb: rss.length > 0 ? Math.max(...rss) / 2 ** 20 : undefined };
}

async function ttsAction(opts: TtsOptions, deps: TtsCliDeps): Promise<void> {
  const repliesFile = opts.replies ?? defaultRepliesFile();
  const rule = readReplies(repliesFile);
  const dir = opts.dir ?? modelDir(deps.env);
  const stop = startSampling(resourceSampler(deps.probe ?? processProbe()));
  const run = await runTtsBench(() => (deps.engine ?? realEngine)(opts, dir), rule, deps.clock ?? realClock);
  const resources = resourcesOf(await stop());
  const role = hostRole(deps.env);
  const meta = { machine: machineClass(), gitSha: await (deps.gitSha ?? packageGitSha)(), repliesSha256: await sha256File(repliesFile), ...(role ? { hostRole: role } : {}) };
  const markdown = ttsMarkdown(run);
  await mkdir(opts.out, { recursive: true });
  await writeFile(join(opts.out, "report.json"), `${JSON.stringify(ttsReport(run, meta, resources), null, 2)}\n`);
  await writeFile(join(opts.out, "clips.txt"), rule.replies.map((r) => `${r.id}\n`).join(""));
  await writeFile(join(opts.out, "tts.md"), markdown);
  deps.write(markdown);
  deps.write(`wrote ${opts.out}`);
}

/** `bench tts`: replies fed at the rule file's token rate, spoken sentence by sentence, timed to first audio. */
export function addTtsCommand(bench: Command, deps: TtsCliDeps): void {
  bench
    .command("tts")
    .description("Time to first audio, underruns, RTF and cold load for one TTS engine over bench/replies.json")
    .addOption(new Option("--engine <engine>", "TTS engine").choices(ENGINES).makeOptionMandatory())
    .requiredOption("--out <dir>", "run directory: report.json, clips.txt and tts.md")
    .option("--replies <file>", "replies rule file (default: the product's bench/replies.json)")
    .option("--dir <dir>", "model directory for the sherpa engines (default: $PERCEPTION_MODEL_DIR, else the per-user cache)")
    .option("--threads <n>", "sherpa intra-op threads", "4")
    .option("--voice <id>", "speech-tts Kokoro voice", "af_heart")
    .option("--sid <n>", "sherpa Kokoro speaker id (0 is af_maple in v1.1)", "0")
    .option("--reference <wav>", "Pocket reference voice, a file in the archive's test_wavs (default: the first by name)")
    .action((opts: TtsOptions) => ttsAction(opts, deps));
}
