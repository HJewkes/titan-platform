import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import type { BargeRule } from "./barge.js";
import { bypassTwin, scoreTake, type BypassTwin, type TakeScoreDeps } from "./score-take.js";

export const RunTakes = z.looseObject({
  seed: z.number(),
  row: z.string(),
  volume: z.looseObject({ id: z.string(), volume: z.number() }),
  condition: z.string(),
  vad: z.string().optional(),
  takes: z.array(z.looseObject({ id: z.string(), type: z.string().optional(), vad: z.string().optional() })),
});
export type RunTakes = z.infer<typeof RunTakes>;

const TakeVad = z.looseObject({ take: z.looseObject({ vad: z.string().optional() }) });

export async function readRunTakes(run: string): Promise<RunTakes> {
  return RunTakes.parse(JSON.parse(await readFile(join(run, "takes.json"), "utf8")));
}

const takeDir = (run: string, id: string): string => join(run, id);

/** The one VAD row the run's take list and every recorded take name, or `undefined` for a run that recorded none. */
async function recordedVad(run: string, meta: RunTakes): Promise<string | undefined> {
  const named = [meta.vad, ...meta.takes.map((t) => t.vad)];
  for (const { id } of meta.takes) {
    const file = join(takeDir(run, id), "take.json");
    if (existsSync(file)) named.push(TakeVad.parse(JSON.parse(await readFile(file, "utf8"))).take.vad);
  }
  const rows = new Set(named.filter((v) => v !== undefined));
  if (rows.size > 1) throw new Error(`the takes of this run recorded different VAD rows: ${[...rows].join(", ")}`);
  return [...rows][0];
}

export interface ScoringVad {
  /** The row to score the speech-like residual with, or `null` for none. */
  row: string | null;
  /** The detector's row as the takes recorded it. */
  recorded: string | null;
}

/** The takes decide the VAD row; `--vad` may only repeat it or turn the speech share off with `none`. */
export async function scoringVad(run: string, meta: RunTakes, flag: string | undefined, rule: BargeRule, write: (line: string) => void): Promise<ScoringVad> {
  const recorded = await recordedVad(run, meta);
  if (recorded === undefined) {
    const row = flag ?? rule.vad.default;
    write(`rig score: the takes record no VAD row; scoring with ${row}`);
    return { row: row === "none" ? null : row, recorded: null };
  }
  if (flag !== undefined && flag !== "none" && flag !== recorded) throw new Error(`--vad ${flag} disagrees with the VAD row ${recorded} the takes recorded`);
  return { row: flag === "none" ? null : recorded, recorded };
}

export interface Bypass {
  run: string;
  /** Per reply id, the bypass gain and delay, averaged over its takes. */
  twins: Map<string, BypassTwin>;
  /** The owner-only takes' owner level in the bypass mic, dB against the clean clip. */
  ownerOnlyDb: number[];
}

function meanTwins(found: { replyId: string; twin: BypassTwin }[]): Map<string, BypassTwin> {
  const byReply = new Map<string, BypassTwin[]>();
  for (const { replyId, twin } of found) byReply.set(replyId, [...(byReply.get(replyId) ?? []), twin]);
  const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;
  return new Map([...byReply].map(([id, twins]) => [id, { gainDb: mean(twins.map((t) => t.gainDb)), lagSamples: Math.round(mean(twins.map((t) => t.lagSamples))) }]));
}

/** The `none` run at the scored run's volume: VP's raw-echo gain per reply, and the owner-only reference level. */
export async function readBypass(dir: string, scored: RunTakes, rule: BargeRule, clip: TakeScoreDeps["clip"]): Promise<Bypass> {
  const meta = await readRunTakes(dir);
  if (meta.condition !== "none") throw new Error(`--bypass must be a none run, not ${meta.condition}`);
  if (meta.volume.id !== scored.volume.id) throw new Error(`--bypass is at volume ${meta.volume.id}, the scored run at ${scored.volume.id}`);
  const found: { replyId: string; twin: BypassTwin }[] = [];
  const ownerOnlyDb: number[] = [];
  for (const { id } of meta.takes.filter((t) => existsSync(join(takeDir(dir, t.id), "take.json")))) {
    const score = await scoreOwnerOnlyTake(takeDir(dir, id), rule, clip);
    if (score !== undefined) ownerOnlyDb.push(score);
    else found.push(...[await bypassTwin(takeDir(dir, id), rule.score)].filter((t) => t !== undefined));
  }
  return { run: basename(dir), twins: meanTwins(found), ownerOnlyDb };
}

async function scoreOwnerOnlyTake(dir: string, rule: BargeRule, clip: TakeScoreDeps["clip"]): Promise<number | undefined> {
  const meta = TakeVad.parse(JSON.parse(await readFile(join(dir, "take.json"), "utf8")));
  if (z.looseObject({ type: z.string() }).parse(meta.take).type !== "ownerOnly") return undefined;
  return (await scoreTake(dir, rule, 0, { clip })).ownerOnlyDb?.mic;
}
