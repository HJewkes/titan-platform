import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sha256File, type Clip } from "@titan-design/media-replay";
import { cosine, enrol, speakerEmbedder } from "@titan-design/speech-keyword";
import type { Command } from "commander";
import { z } from "zod";
import { readManifest } from "../corpus/manifest.js";
import { corpusRoot, defaultManifestPath } from "../paths.js";
import { storeLoader } from "../replay/load.js";
import { machineClass } from "../replay/report.js";
import { modelDir, MODEL_DIR_ENV } from "./models.js";
import { defaultBenchDir, hostRole, readRule } from "./rules.js";
import { speakerReport } from "./speaker-report.js";
import { packageGitSha } from "./tts.js";

const SpeakerRow = z.object({
  id: z.string().min(1),
  label: z.string(),
  /** A speaker embedding `.onnx` file in the model directory. */
  model: z.string().min(1),
  enrol: z.object({
    sets: z.array(z.string()).min(1),
    /** Named speakers, or the first `count` speakers (by label) with enough clips. */
    speakers: z.array(z.string()).optional(),
    count: z.number().int().positive().optional(),
    utterances: z.number().int().positive().default(5),
  }),
  impostors: z.object({ sets: z.array(z.string()).min(1) }),
  /** Owner acceptance the threshold is set at, on held-out clips only. */
  acceptance: z.number().gt(0).lte(1).default(0.95),
  /** Caps the clips taken per speaker, for held-out targets and impostors alike, to bound embedding time. */
  maxClipsPerSpeaker: z.number().int().positive().optional(),
});

export const SpeakerRule = z.object({ rows: z.array(SpeakerRow) });
type SpeakerRow = z.infer<typeof SpeakerRow>;

/** One enrolled speaker's trial: who enrols, which of their clips are held out, and which clips are others. */
interface Trial {
  speaker: string;
  enrol: Clip[];
  targets: Clip[];
  impostors: Clip[];
}

const byId = (a: Clip, b: Clip): number => a.id.localeCompare(b.id);

function groupBySpeaker(clips: readonly Clip[], sets: readonly string[]): Map<string, Clip[]> {
  const groups = new Map<string, Clip[]>();
  for (const clip of clips.filter((c) => sets.includes(c.set) && c.labels.speaker !== undefined).sort(byId)) {
    groups.set(clip.labels.speaker!, [...(groups.get(clip.labels.speaker!) ?? []), clip]);
  }
  return groups;
}

function enrolledSpeakers(row: SpeakerRow, groups: ReadonlyMap<string, Clip[]>): string[] {
  const usable = [...groups.keys()].filter((s) => groups.get(s)!.length > row.enrol.utterances).sort();
  const chosen = row.enrol.speakers ?? usable.slice(0, row.enrol.count ?? usable.length);
  const missing = chosen.filter((s) => !usable.includes(s));
  if (missing.length > 0) throw new Error(`${row.id}: speaker ${missing.join(", ")} has no held-out clip after ${row.enrol.utterances} enrolment clips`);
  return chosen;
}

const capped = (clips: readonly Clip[], cap: number | undefined): Clip[] => (cap === undefined ? [...clips] : clips.slice(0, cap));

/** The first `utterances` clips of each speaker enrol them; the rest of theirs are targets; everyone else's are impostors. */
export function planTrials(clips: readonly Clip[], row: SpeakerRow): Trial[] {
  const owners = groupBySpeaker(clips, row.enrol.sets);
  const others = groupBySpeaker(clips, row.impostors.sets);
  return enrolledSpeakers(row, owners).map((speaker) => {
    const own = owners.get(speaker)!;
    const impostors = [...others].filter(([s]) => s !== speaker).flatMap(([, list]) => capped(list, row.maxClipsPerSpeaker));
    return { speaker, enrol: own.slice(0, row.enrol.utterances), targets: capped(own.slice(row.enrol.utterances), row.maxClipsPerSpeaker), impostors };
  });
}

/** The highest threshold that still accepts `acceptance` of the target scores. */
export function thresholdAt(targets: readonly number[], acceptance: number): number {
  if (targets.length === 0) throw new Error("no held-out target scores to set a threshold on");
  const sorted = [...targets].sort((a, b) => a - b);
  return sorted[Math.floor((1 - acceptance) * sorted.length + 1e-9)]!;
}

/** Where false rejections and false accepts cross, over every score as a candidate threshold. */
export function equalErrorRate(targets: readonly number[], impostors: readonly number[]): number {
  let best = { gap: Number.POSITIVE_INFINITY, eer: 1 };
  for (const t of [...targets, ...impostors]) {
    const frr = targets.filter((s) => s < t).length / targets.length;
    const far = impostors.filter((s) => s >= t).length / impostors.length;
    if (Math.abs(far - frr) < best.gap) best = { gap: Math.abs(far - frr), eer: (far + frr) / 2 };
  }
  return best.eer;
}

interface SpeakerResult {
  speaker: string;
  enrolled: number;
  targets: number;
  impostors: number;
  threshold: number;
  acceptance: number;
  /** Undefined with no impostor clip: nothing was there to reject. */
  rejection: number | undefined;
  eer: number | undefined;
}

export type Embed = (clip: Clip) => Promise<Float32Array>;

async function scoreTrial(trial: Trial, row: SpeakerRow, embed: Embed): Promise<SpeakerResult> {
  const enrolment = enrol(await Promise.all(trial.enrol.map((clip) => embed(clip))));
  // One clip at a time, so a row over hours of audio never holds every clip's samples at once.
  const score = async (clips: readonly Clip[]) => {
    const scores: number[] = [];
    for (const clip of clips) scores.push(cosine(await embed(clip), enrolment));
    return scores;
  };
  const targets = await score(trial.targets);
  const impostors = await score(trial.impostors);
  const threshold = thresholdAt(targets, row.acceptance);
  return {
    speaker: trial.speaker,
    enrolled: trial.enrol.length,
    targets: targets.length,
    impostors: impostors.length,
    threshold,
    acceptance: targets.filter((s) => s >= threshold).length / targets.length,
    rejection: impostors.length === 0 ? undefined : impostors.filter((s) => s < threshold).length / impostors.length,
    eer: impostors.length === 0 ? undefined : equalErrorRate(targets, impostors),
  };
}

/** Embeds each clip once, however many trials use it. */
function cachedEmbed(embed: Embed): Embed {
  const cache = new Map<string, Promise<Float32Array>>();
  return (clip) => {
    const hit = cache.get(clip.id) ?? embed(clip);
    cache.set(clip.id, hit);
    return hit;
  };
}

interface SpeakerSummary {
  row: string;
  label: string;
  /** Generated only when every clip the row embeds is generated, so a cross row never reads as generated. */
  origin: "generated" | "human";
  acceptance: number;
  /** Every clip embedded, sorted: the run's clips file. */
  clipIds: string[];
  speakers: SpeakerResult[];
  /** Impostor trials rejected over all trials, each at its own speaker's threshold; undefined when no speaker had any. */
  rejection: number | undefined;
  /** Over the speakers that had impostor clips. */
  meanEer: number | undefined;
  impostorTrials: number;
  targetTrials: number;
}

export async function speakerBench(clips: readonly Clip[], row: SpeakerRow, embed: Embed): Promise<SpeakerSummary> {
  const trials = planTrials(clips, row);
  const speakers: SpeakerResult[] = [];
  for (const trial of trials) speakers.push(await scoreTrial(trial, row, embed));
  const used = new Map(trials.flatMap((t) => [...t.enrol, ...t.targets, ...t.impostors]).map((c) => [c.id, c]));
  const measured = speakers.filter((s) => s.impostors > 0);
  const impostorTrials = measured.reduce((n, s) => n + s.impostors, 0);
  const rejected = measured.reduce((n, s) => n + (s.rejection ?? 0) * s.impostors, 0);
  return {
    row: row.id,
    label: row.label,
    origin: [...used.values()].every((c) => c.source.type === "generated") ? "generated" : "human",
    acceptance: row.acceptance,
    clipIds: [...used.keys()].sort(),
    speakers,
    rejection: measured.length === 0 ? undefined : rejected / impostorTrials,
    meanEer: measured.length === 0 ? undefined : measured.reduce((n, s) => n + (s.eer ?? 0), 0) / measured.length,
    impostorTrials,
    targetTrials: speakers.reduce((n, s) => n + s.targets, 0),
  };
}

const NOT_MEASURED = "not measured (0 impostor clips)";
const pct = (x: number | undefined): string => (x === undefined ? NOT_MEASURED : `${(100 * x).toFixed(1)}%`);

/** Speakers left out of the pooled figures, named so a missing impostor set is never read as perfect rejection. */
function unmeasuredLines(summaries: readonly SpeakerSummary[]): string[] {
  return summaries.flatMap((s) => s.speakers.filter((r) => r.impostors === 0).map((r) => `- ${s.row}, speaker ${r.speaker}: ${NOT_MEASURED}`));
}

export function speakerMarkdown(summaries: readonly SpeakerSummary[]): string {
  const head = "| Row | Speakers | Held-out targets | Impostor trials | Rejected at 95% acceptance | Mean EER |\n| --- | --- | --- | --- | --- | --- |";
  const lines = summaries.map((s) => `| ${s.row}: ${s.label} | ${s.speakers.length} | ${s.targetTrials} | ${s.impostorTrials} | ${pct(s.rejection)} | ${pct(s.meanEer)} |`);
  const unmeasured = unmeasuredLines(summaries);
  return [head, ...lines, ...(unmeasured.length > 0 ? ["", ...unmeasured] : [])].join("\n");
}

/** Reads a clip's audio from the corpus store; the speaker check and the always-listening gate share it. */
export function clipSamples(root: string): (clip: Clip) => Promise<Float32Array> {
  const load = storeLoader(root);
  return async (clip) => {
    const tracks = await load(clip);
    if (!tracks.audio) throw new Error(`${clip.id} has no audio track`);
    return tracks.audio.samples;
  };
}

interface SpeakerOptions {
  row?: string[];
  rules?: string;
  manifest?: string;
  root?: string;
  dir?: string;
  out?: string;
}

interface SpeakerDeps {
  write: (line: string) => void;
  env: Readonly<Record<string, string | undefined>>;
  gitSha?: () => Promise<string>;
}

async function realEmbed(modelPath: string, read: (clip: Clip) => Promise<Float32Array>): Promise<Embed> {
  const embedder = await speakerEmbedder({ modelPath });
  return cachedEmbed(async (clip) => embedder.embed(await read(clip)));
}

async function speakerAction(opts: SpeakerOptions, deps: SpeakerDeps): Promise<void> {
  const rows = readRule(opts.rules ?? join(defaultBenchDir(), "speaker.json"), SpeakerRule).rows.filter((r) => !opts.row || opts.row.includes(r.id));
  if (rows.length === 0) throw new Error(`no speaker row ${opts.row?.join(", ")}`);
  const manifest = opts.manifest ?? defaultManifestPath();
  const clips = readManifest(manifest).clips;
  const read = clipSamples(opts.root ?? corpusRoot({ env: deps.env }));
  const summaries: SpeakerSummary[] = [];
  for (const row of rows) {
    summaries.push(await speakerBench(clips, row, await realEmbed(join(opts.dir ?? modelDir(deps.env), row.model), read)));
    deps.write(`scored ${row.id}`);
  }
  if (opts.out) await writeSpeakerRun(opts.out, summaries, { manifest, deps });
  deps.write(speakerMarkdown(summaries));
}

/** speaker.json keeps the per-speaker detail; report.json and clips.txt let `bench table` show the rows. */
async function writeSpeakerRun(out: string, summaries: readonly SpeakerSummary[], ctx: { manifest: string; deps: SpeakerDeps }): Promise<void> {
  const role = hostRole(ctx.deps.env);
  const meta = { machine: machineClass(), gitSha: await (ctx.deps.gitSha ?? packageGitSha)(), manifestSha256: await sha256File(ctx.manifest), ...(role ? { hostRole: role } : {}) };
  const clipIds = [...new Set(summaries.flatMap((s) => s.clipIds))].sort();
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "speaker.json"), `${JSON.stringify(summaries, null, 2)}\n`);
  await writeFile(join(out, "report.json"), `${JSON.stringify(speakerReport(summaries, meta), null, 2)}\n`);
  await writeFile(join(out, "clips.txt"), clipIds.map((id) => `${id}\n`).join(""));
}

/** `bench speaker`: enrol, set the threshold on held-out clips, and report how many other voices it rejects. */
export function addSpeakerCommand(bench: Command, deps: SpeakerDeps): void {
  bench
    .command("speaker")
    .description("Speaker check: rejection of other voices at the threshold where held-out owner acceptance is 95%, plus EER")
    .option("--row <id...>", "rows of the product's bench/speaker.json (default: every row)")
    .option("--rules <file>", "speaker rule file (default: the product's bench/speaker.json)")
    .option("--manifest <file>", "manifest (default: the product's corpus/manifest.json)")
    .option("--root <dir>", "corpus root (default: $PERCEPTION_CORPUS_DIR, else the per-user cache)")
    .option("--dir <dir>", `model directory (default: $${MODEL_DIR_ENV}, else the per-user cache)`)
    .option("--out <dir>", "also write speaker.json with per-speaker results here")
    .action((opts: SpeakerOptions) => speakerAction(opts, deps));
}
