import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { configPath } from "../../config-path.js";
import { errorMessage } from "../../narrow.js";
import { RELAXATIONS, SEVERITIES } from "../intake.js";
import { RankSchema } from "../rank.js";

/*
 * The dispatcher rule file (`titan-dispatcher/v1`, TP-5755 PLAN 5.4): owner-held policy as data, outside the repo.
 * `mode` admits only "shadow", so no value of this file can express live dispatch.
 */

const repoTag = (repo: string): string => `repo:${repo}`;

/**
 * `floor` is the lane's ready-stock floor (TP-5964): below it, each tick asks `coordinator` (or the compare operator) for a
 * refill, once a day. Absent means the lane is never counted.
 *
 * `repo` narrows the lane to tasks tagged `repo:<repo>`. With no `tag`, that repo tag becomes the lane's tag, so every
 * reader that narrows by tag reads the repo lane exactly. `catchAll` takes the initiative's tasks no other lane claims.
 */
const LaneSchema = z
  .object({
    initiative: z.string().min(1),
    tag: z.string().min(1).nullable().default(null),
    repo: z.string().regex(/^[A-Za-z0-9._-]{1,100}$/, { message: "must be a bare repository name" }).optional(),
    catchAll: z.literal(true).optional(),
    /** The lane's share of the machine's free slots against the other lanes'; absent means 1. */
    weight: z.number().positive().optional(),
    floor: z.number().int().positive().optional(),
    coordinator: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, { message: "must be an agent-chat peer name" }).optional(),
  })
  .refine((lane) => lane.catchAll === undefined || (lane.tag === null && lane.repo === undefined), { message: "a catch-all lane takes no tag or repo", path: ["catchAll"] })
  .transform((lane) => (lane.repo !== undefined && lane.tag === null ? { ...lane, tag: repoTag(lane.repo) } : lane));

const ShadowSchema = z.object({ enabled: z.boolean().default(false), dir: z.string().min(1).optional() }).refine((shadow) => !shadow.enabled || shadow.dir !== undefined, {
  message: "an enabled shadow needs a dir",
  path: ["dir"],
});

const INTAKE_DEFAULTS = { minSeverity: "medium", expireDays: 28 } as const;

const IntakeSchema = z
  .object({ minSeverity: z.enum(SEVERITIES).default(INTAKE_DEFAULTS.minSeverity), expireDays: z.number().int().positive().default(INTAKE_DEFAULTS.expireDays) })
  .strict()
  .default(INTAKE_DEFAULTS);

/**
 * Which bets a lane is judged against: the owner's selected ones, or, while none is selected for the week, the lane's
 * proposed bet sheet. `backlog` judges every open task with a done_when, with or without a bet; bets then only rank. `sheetWeek` pins the sheets' week when they were written for a later week than the run starts in.
 */
const BetsSchema = z
  .object({
    source: z.enum(["selected", "selected-then-sheet", "backlog"]).default("selected"),
    sheetDir: z.string().min(1).optional(),
    digestDir: z.string().min(1).optional(),
    sheetWeek: z.string().regex(/^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/, { message: "must be an ISO week such as 2026-W47" }).optional(),
  })
  .strict()
  .refine((bets) => bets.source !== "selected-then-sheet" || bets.sheetDir !== undefined, { message: "a sheet bet source needs a sheetDir", path: ["sheetDir"] });

const count = z.number().int().positive();
const factor = z.number().positive();

/** The stop rules' thresholds (TP-5755 PLAN 2.4); each key absent takes the operating model's starting value. */
const StopSchema = z
  .object({
    taskFixRounds: count.default(3),
    spendMultiple: factor.default(2),
    usdPerPoint: factor.default(8),
    betStoppedPrs: count.default(3),
    betFollowupMultiple: factor.default(2),
    checkpointEvery: count.default(5),
  })
  .strict();

export type StopRules = z.infer<typeof StopSchema>;

/** The upkeep cap (TP-5755 PLAN 2.2); `factoryOutcomes` names the outcomes whose untagged tasks count as upkeep. */
const UpkeepSchema = z
  .object({
    capShare: z.number().gt(0).max(1).default(0.25),
    windowDays: count.default(7),
    factoryOutcomes: z.array(z.string().min(1)).default([]),
  })
  .strict();

export type UpkeepRules = z.infer<typeof UpkeepSchema>;

/** Whose spawns the shadow is scored against, and how a bare task id such as `TP-1` finds its initiative. */
const CompareSchema = z
  .object({
    operator: z.string().min(1).default("tp-operator"),
    prefixes: z.record(z.string().min(1), z.string().min(1)).default({ TP: "titan-platform" }),
  })
  .optional();

type CompareSettings = Required<NonNullable<z.infer<typeof CompareSchema>>>;

/** The compare keys with their defaults filled, so a rule file without a `compare` block scores against tp-operator. */
export function compareSettings(rules: { compare?: z.infer<typeof CompareSchema> }): CompareSettings {
  return { operator: rules.compare?.operator ?? "tp-operator", prefixes: rules.compare?.prefixes ?? { TP: "titan-platform" } };
}

/** One catch-all per initiative, or two lanes would each claim the same unclaimed task. */
const oneCatchAllEach = (lanes: readonly { initiative: string; catchAll?: true }[]): boolean => {
  const initiatives = lanes.filter((lane) => lane.catchAll === true).map((lane) => lane.initiative);
  return new Set(initiatives).size === initiatives.length;
};

const RuleFileSchema = z
  .object({
    schema: z.literal("titan-dispatcher/v1"),
    mode: z.literal("shadow"),
    shadow: ShadowSchema.default({ enabled: false }),
    lanes: z.array(LaneSchema).default([]).refine(oneCatchAllEach, { message: "an initiative has at most one catch-all lane" }),
    /** Strict checks the shadow waives while filers do not yet set the fields; each waived pass is labelled on its row. */
    relax: z.array(z.enum(RELAXATIONS)).default([]),
    intake: IntakeSchema,
    stop: StopSchema.prefault({}),
    upkeep: UpkeepSchema.prefault({}),
    compare: CompareSchema,
    /** Absent means the selected basis alone. */
    bets: BetsSchema.optional(),
    /** Absent keeps the owner's bet order. */
    rank: RankSchema.optional(),
  })
  .strict();

export type RuleFile = z.infer<typeof RuleFileSchema>;

export type ShadowLane = RuleFile["lanes"][number];

/** The lane as a shadow row names it: the row's snake_case keys, and only the keys that narrow it. */
export const rowLane = (lane: ShadowLane): { initiative: string; tag: string | null; repo?: string; catch_all?: true } => ({
  initiative: lane.initiative,
  tag: lane.tag,
  ...(lane.repo !== undefined && { repo: lane.repo }),
  ...(lane.catchAll === true && { catch_all: true as const }),
});

/** Every tag a task must carry to sit in the lane; empty for a whole-initiative or catch-all lane. */
function laneTags(lane: ShadowLane): string[] {
  const tags = [...(lane.tag === null ? [] : [lane.tag]), ...(lane.repo === undefined ? [] : [repoTag(lane.repo)])];
  return [...new Set(tags)];
}

const carriesAll = (lane: ShadowLane, tags: readonly string[]): boolean => laneTags(lane).every((tag) => tags.includes(tag));

/**
 * Whether a task with these tags sits in the lane, or undefined when narrowing by the lane's one tag already says so.
 * A catch-all takes what no other lane of its initiative claims; a repo lane with a tag also needs the repo tag.
 */
export function laneClaim(lane: ShadowLane, lanes: readonly ShadowLane[]): ((tags: readonly string[]) => boolean) | undefined {
  if (lane.catchAll === true) {
    const others = lanes.filter((other) => other.initiative === lane.initiative && other.catchAll !== true);
    return (tags) => !others.some((other) => carriesAll(other, tags));
  }
  return laneTags(lane).length > 1 ? (tags) => carriesAll(lane, tags) : undefined;
}

export interface LoadedRules {
  rules: RuleFile;
  /** `sha256:<hex>` of the file's bytes, so each wake row names the exact policy it ran under. */
  hash: string;
}

/** `dispatcher.json` beside the factory's `config.json`, so `TITAN_FACTORY_CONFIG` moves both. */
export function defaultRuleFilePath(env: NodeJS.ProcessEnv): string {
  return join(dirname(configPath(env)), "dispatcher.json");
}

/** Undefined when the file is absent; throws with the file path when it does not parse. */
export function loadRuleFile(path: string): LoadedRules | undefined {
  if (!existsSync(path)) return undefined;
  const text = readFileSync(path, "utf8");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new Error(`${path} is not JSON: ${errorMessage(error)}`);
  }
  const parsed = RuleFileSchema.safeParse(json);
  if (!parsed.success) throw new Error(`${path}: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"} ${issue.message}`).join("; ")}`);
  return { rules: parsed.data, hash: `sha256:${createHash("sha256").update(text).digest("hex")}` };
}
