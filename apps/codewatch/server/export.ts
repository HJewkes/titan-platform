// Writes dist/report.html, the built page with a titan-snapshot@1 embedded, that opens from disk: `pnpm --filter codewatch export`.
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { createQueryResolver } from "@titan-design/code-read";
import { embedSnapshot } from "@titan-design/react-app";
import { canonicalArgs, snapshotKey, type Snapshot } from "@titan-design/rpc-client";
import { exportSnapshot } from "@titan-design/rpc-client/node";
import { inProcessCaller, type BaseContext, type CommandRegistry } from "@titan-design/registry";
import { z } from "zod";
import { datasetSource } from "../src/data/dataset.js";
import { encodeDataset } from "./dataset-export.js";
import { firstPaintCalls, type PlannedCall } from "./plan.js";
import { DIST_DIR } from "./paths.js";
import { createContext, createReportRegistry } from "./registry.js";

const SNAPSHOT_FILE = path.join(DIST_DIR, "report-snapshot.json");
const REPORT_FILE = path.join(DIST_DIR, "report.html");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Fields that differ by design: the export says "static", serves flagged files only, and carries the newest snapshot alone. */
function comparable(command: string, envelope: unknown): string {
  const value = structuredClone(envelope);
  // Throws on a missing envelope; `data` is the same object as `value.data`, so the deletes reach `value`.
  const { data } = z.object({ data: z.unknown() }).parse(value);
  if (command === "api.describe" && isRecord(data)) {
    delete data.dataset;
    delete data.capabilities;
    delete data.indexVersions;
  }
  const excerpt = isRecord(data) ? data.excerpt : undefined;
  if (isRecord(excerpt)) delete excerpt.origin;
  return JSON.stringify(canonicalArgs(value));
}

/** Answers each recorded call through the live registry too, and lists the ones whose answers differ. */
async function liveMismatches(registry: CommandRegistry<BaseContext>, snapshot: Snapshot, plan: readonly PlannedCall[]): Promise<string[]> {
  const call = inProcessCaller(registry, createContext);
  const mismatched: string[] = [];
  for (const { command, args } of plan) {
    const envelope = await call(command, args);
    const recorded = snapshot.calls[snapshotKey(command, args)];
    if (comparable(command, envelope) !== comparable(command, recorded)) mismatched.push(`${command} ${JSON.stringify(args)}`);
  }
  return mismatched;
}

async function main(): Promise<void> {
  const { registry, source } = await createReportRegistry();
  const newest = source.snapshots()[0];
  if (!newest) throw new Error("The index has no snapshots; run `pnpm --filter codewatch index` first");
  const dataset = encodeDataset(source, [newest]);
  const resolve = createQueryResolver(datasetSource(dataset));
  const plan = firstPaintCalls(newest.id, resolve);
  const snapshot = await exportSnapshot(SNAPSHOT_FILE, { call: async (name, args) => resolve(name, args) }, { calls: plan, dataset });
  const page = await readFile(path.join(DIST_DIR, "index.html"), "utf8").catch(() => {
    throw new Error("dist/index.html is missing; run `pnpm --filter codewatch build` first");
  });
  await writeFile(REPORT_FILE, embedSnapshot(page, snapshot));
  const mismatched = await liveMismatches(registry, snapshot, plan);
  await report(newest.id, plan.length, mismatched);
}

async function report(snapshotId: number, calls: number, mismatched: readonly string[]): Promise<void> {
  const size = async (file: string): Promise<string> => `${((await stat(file)).size / 1024).toFixed(0)} KiB`;
  console.log(`snapshot ${snapshotId}: recorded ${calls} calls; every other call is answered by the dataset resolver`);
  console.log(`${SNAPSHOT_FILE}: ${await size(SNAPSHOT_FILE)}`);
  console.log(`${REPORT_FILE}: ${await size(REPORT_FILE)} (open it from disk; no server needed)`);
  console.log(`live parity: ${calls - mismatched.length} of ${calls} recorded answers match the live registry`);
  for (const call of mismatched) console.log(`  differs: ${call}`);
  if (mismatched.length > 0) process.exitCode = 1;
}

await main();
