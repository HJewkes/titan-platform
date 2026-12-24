import { join } from "node:path";
import { z } from "zod";
import { readRule } from "../bench/rules.js";
import { seededRandom } from "../corpus/noise.js";
import { PACKAGE_DIR } from "../paths.js";

export const CONDITIONS = ["none", "aec3", "vp"] as const;
export type Condition = (typeof CONDITIONS)[number];

const OWNER_TYPES = ["interruption", "stopWord", "backchannel"] as const;
type OwnerType = (typeof OWNER_TYPES)[number];
type TakeType = OwnerType | "replyOnly" | "ownerOnly";

const Pool = z.object({ prefix: z.string(), suffix: z.string().default(""), minMs: z.number().nonnegative().default(0) });
const Gain = z.object({ db: z.number().min(-120).max(12), rampMs: z.number().min(0).max(10_000) });

const TakesRule = z.object({
  seed: z.number().int(),
  pools: z.object({ reply: Pool, interruption: Pool, stopWord: Pool, backchannel: Pool }),
  onset: z.object({ minAfterStartMs: z.number().nonnegative(), maxAfterStartMs: z.number().positive(), minBeforeEndMs: z.number().nonnegative() }),
  chirp: z.object({ amp: z.number().gt(0).max(1), gapMs: z.number().nonnegative() }),
  actuation: z.object({ duck: Gain, resume: Gain, stop: z.object({ rampMs: z.number().min(0).max(10_000) }) }),
  probe: z.object({ buffer: z.number().int().min(16).max(4096), ducking: z.enum(["default", "min", "mid", "max"]) }),
  ownerOnly: z.object({ pool: z.enum(OWNER_TYPES), leadMs: z.number().nonnegative(), tailMs: z.number().nonnegative() }),
  rows: z.array(
    z.object({
      id: z.string().min(1),
      interruption: z.number().int().nonnegative(),
      stopWord: z.number().int().nonnegative(),
      backchannel: z.number().int().nonnegative(),
      replyOnlyMinutes: z.number().nonnegative(),
      ownerOnly: z.number().int().nonnegative(),
    }),
  ),
});
export type TakesRule = z.infer<typeof TakesRule>;

export const defaultTakesRule = (): string => join(PACKAGE_DIR, "rig", "takes.json");
export const readTakesRule = (path = defaultTakesRule()): TakesRule => readRule(path, TakesRule);

/** A corpus clip the scheduler may draw: its manifest id and length. */
export interface CatalogueClip {
  id: string;
  durationMs: number;
}

export interface Take {
  id: string;
  type: TakeType;
  /** Unset on an owner-only take, which plays `replyMs` of silence in the reply's place. */
  replyId?: string;
  replyMs: number;
  ownerId?: string;
  /** When the owner player starts, in ms after the reply's first rendered sample. */
  onsetMs?: number;
  volume: string;
  condition: Condition;
  /** The detector's VAD row (rig/bargein.json) that `rig run` listened with. */
  vad?: string;
}

interface ScheduleOptions {
  row: string;
  volume: string;
  condition: Condition;
  seed?: number;
}

type Draft = Omit<Take, "id" | "volume" | "condition">;

function poolOf(pool: z.infer<typeof Pool>, clips: readonly CatalogueClip[]): CatalogueClip[] {
  return clips.filter((c) => c.id.startsWith(pool.prefix) && c.id.endsWith(pool.suffix) && c.durationMs >= pool.minMs).sort((a, b) => a.id.localeCompare(b.id));
}

function pick<T>(items: readonly T[], random: () => number, name: string): T {
  if (items.length === 0) throw new Error(`pool ${name} has no clips in the corpus`);
  return items[Math.floor(random() * items.length)]!;
}

/** An owner take: a reply long enough to hold the onset window, an owner clip, and an onset inside that window. */
function ownerDraft(type: OwnerType, replies: readonly CatalogueClip[], owners: readonly CatalogueClip[], rule: TakesRule, random: () => number): Draft {
  const { minAfterStartMs, maxAfterStartMs, minBeforeEndMs } = rule.onset;
  const reply = pick(replies.filter((r) => r.durationMs - minBeforeEndMs >= minAfterStartMs), random, "reply (long enough for an onset)");
  const owner = pick(owners, random, type);
  const latest = Math.min(maxAfterStartMs, reply.durationMs - minBeforeEndMs);
  const onsetMs = Math.round(minAfterStartMs + random() * (latest - minAfterStartMs));
  return { type, replyId: reply.id, replyMs: reply.durationMs, ownerId: owner.id, onsetMs };
}

function replyOnlyDrafts(minutes: number, replies: readonly CatalogueClip[], random: () => number): Draft[] {
  const drafts: Draft[] = [];
  for (let total = 0; total < minutes * 60_000; ) {
    const reply = pick(replies, random, "reply");
    drafts.push({ type: "replyOnly", replyId: reply.id, replyMs: reply.durationMs });
    total += reply.durationMs;
  }
  return drafts;
}

/** The owner clip alone: `leadMs` of silence, the clip, `tailMs` of silence, so near-end level has no echo under it. */
function ownerOnlyDrafts(count: number, rule: TakesRule, clips: readonly CatalogueClip[], random: () => number): Draft[] {
  const owners = poolOf(rule.pools[rule.ownerOnly.pool], clips);
  return Array.from({ length: count }, () => {
    const owner = pick(owners, random, rule.ownerOnly.pool);
    return { type: "ownerOnly", replyMs: rule.ownerOnly.leadMs + owner.durationMs + rule.ownerOnly.tailMs, ownerId: owner.id, onsetMs: rule.ownerOnly.leadMs };
  });
}

function shuffle<T>(items: T[], random: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [items[i], items[j]] = [items[j]!, items[i]!];
  }
  return items;
}

/**
 * The ordered take list for one condition and volume: the same rule, row and seed always give the same list, and the
 * condition only tags it, so a `none` run is the bypass twin of an `aec3` or `vp` run at the same volume.
 */
export function scheduleTakes(rule: TakesRule, clips: readonly CatalogueClip[], opts: ScheduleOptions): Take[] {
  const row = rule.rows.find((r) => r.id === opts.row);
  if (!row) throw new Error(`no takes row ${opts.row}; rows: ${rule.rows.map((r) => r.id).join(", ")}`);
  const random = seededRandom(opts.seed ?? rule.seed);
  const replies = poolOf(rule.pools.reply, clips);
  const drafts = OWNER_TYPES.flatMap((type) => {
    const owners = poolOf(rule.pools[type], clips);
    return Array.from({ length: row[type] }, () => ownerDraft(type, replies, owners, rule, random));
  });
  drafts.push(...replyOnlyDrafts(row.replyOnlyMinutes, replies, random), ...ownerOnlyDrafts(row.ownerOnly, rule, clips, random));
  const width = String(drafts.length).length;
  return shuffle(drafts, random).map((d, i) => ({ id: `t${String(i + 1).padStart(width, "0")}-${d.type}`, ...d, volume: opts.volume, condition: opts.condition }));
}
