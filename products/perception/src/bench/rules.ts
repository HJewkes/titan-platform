import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { PACKAGE_DIR } from "../paths.js";

/** Bench rule files live beside the corpus spec, in the product's `bench/` directory. */
export const defaultBenchDir = (): string => join(PACKAGE_DIR, "bench");

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/, "sha256 is 64 lowercase hex digits");
const HostRole = z.enum(["mac", "server"]);

const ModelRow = z.object({
  id: z.string().min(1),
  url: z.url(),
  /** Where the URL was confirmed, or why it was not; never silently assumed. */
  urlChecked: z.string(),
  sha256: Sha256,
  bytes: z.number().int().positive(),
  licence: z.string(),
  licenceSource: z.string(),
  hosts: z.array(HostRole).min(1),
  /** A single file stored under this name in the model directory. */
  file: z.string().optional(),
  /** An archive streamed through tar; `dir` is its one top-level directory. */
  archive: z.object({ format: z.enum(["tar.bz2", "tar.gz"]), dir: z.string(), unpackedBytes: z.number().int().positive() }).optional(),
}).refine((row) => (row.file === undefined) !== (row.archive === undefined), "a model row has exactly one of file or archive");

export const ModelsRule = z.object({
  diskFloorGiB: z.number().positive().default(20),
  models: z.array(ModelRow),
});

const ParamsRow = z.object({
  id: z.string().min(1),
  pipeline: z.string().min(1),
  /** Free-form, shown in the results table: the phrase gate, the threshold, "always listening". */
  label: z.string(),
  params: z.record(z.string(), z.unknown()).default({}),
  score: z.object({ vadThreshold: z.number().optional(), keywordWindowUs: z.number().int().positive().optional() }).default({}),
  /** How `replay run` paces the clips; `tailSilenceUs` replaces the 1.5 s of silence appended after each clip. */
  run: z.object({ tailSilenceUs: z.number().int().nonnegative().optional() }).default({}),
});

const PipelinesRule = z.object({ rows: z.array(ParamsRow) });

const TableRow = z.object({
  id: z.string().min(1),
  measurement: z.string(),
  pipeline: z.string(),
  /** A pipelines.json row id; unset matches a run with any or no params row. */
  params: z.string().optional(),
  sets: z.array(z.string()).min(1),
  /** Why the engine left the candidate list; its runs still print, under this reason. */
  dropped: z.string().min(1).optional(),
});

export const TableRule = z.object({ rows: z.array(TableRow) });

export type ModelRow = z.infer<typeof ModelRow>;
export type ModelsRule = z.infer<typeof ModelsRule>;
export type ParamsRow = z.infer<typeof ParamsRow>;
export type TableRule = z.infer<typeof TableRule>;
type HostRole = z.infer<typeof HostRole>;

export function readRule<T>(path: string, schema: z.ZodType<T>): T {
  return schema.parse(JSON.parse(readFileSync(path, "utf8")));
}

export function paramsRow(path: string, id: string, pipeline: string): ParamsRow {
  const row = readRule(path, PipelinesRule).rows.find((r) => r.id === id);
  if (!row) throw new Error(`no params row ${id} in ${path}`);
  if (row.pipeline !== pipeline) throw new Error(`params row ${id} is for pipeline ${row.pipeline}, not ${pipeline}`);
  return row;
}

const HOST_ROLE_ENV = "PERCEPTION_HOST_ROLE";

/** The host's role from the environment, never its hostname; `undefined` when unset. */
export function hostRole(env: Readonly<Record<string, string | undefined>>): HostRole | undefined {
  const value = env[HOST_ROLE_ENV];
  if (value === undefined || value === "") return undefined;
  const parsed = HostRole.safeParse(value);
  if (!parsed.success) throw new Error(`${HOST_ROLE_ENV} is mac or server, not ${value}`);
  return parsed.data;
}
