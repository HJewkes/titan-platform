import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Command } from "commander";
import { fetchModel, modelDir, MODEL_DIR_ENV, statfsFree, tarExtract, type FetchModelDeps } from "./models.js";
import { defaultBenchDir, ModelsRule, readRule, TableRule } from "./rules.js";
import { addSpeakerCommand } from "./speaker.js";
import { benchTable, readRun } from "./table.js";
import { addTtsCommand } from "./tts.js";

export interface BenchCliDeps {
  write: (line: string) => void;
  env: Readonly<Record<string, string | undefined>>;
  fetch: FetchModelDeps["fetch"];
  freeBytes: FetchModelDeps["freeBytes"];
  extract: FetchModelDeps["extract"];
}

export const realBenchDeps = (write: BenchCliDeps["write"], env: BenchCliDeps["env"]): BenchCliDeps => ({
  write,
  env,
  fetch: (url, init) => fetch(url, init),
  freeBytes: statfsFree,
  extract: tarExtract,
});

interface FetchOptions {
  id: string;
  models?: string;
  dir?: string;
}

async function fetchAction(opts: FetchOptions, deps: BenchCliDeps): Promise<void> {
  const rule = readRule(opts.models ?? join(defaultBenchDir(), "models.json"), ModelsRule);
  const row = rule.models.find((m) => m.id === opts.id);
  if (!row) throw new Error(`no model ${opts.id}; known: ${rule.models.map((m) => m.id).join(", ")}`);
  const dir = opts.dir ?? modelDir(deps.env);
  const outcome = await fetchModel(row, rule.diskFloorGiB, { dir, fetch: deps.fetch, freeBytes: deps.freeBytes, extract: deps.extract });
  const how = outcome.status === "verified" ? "sha256 matches the pin, no download" : `downloaded, sha256 ${row.sha256}`;
  deps.write(`${outcome.status} ${row.id}: ${outcome.path} (${how})`);
}

function addModels(bench: Command, deps: BenchCliDeps): void {
  const models = bench.command("models").description("Pinned model files from the product's bench/models.json");
  models
    .command("fetch")
    .description("Download one model into the model directory, checked against its sha256; archives are unpacked as they stream")
    .requiredOption("--id <id>", "model row id")
    .option("--models <file>", "model rule file (default: the product's bench/models.json)")
    .option("--dir <dir>", `model directory (default: $${MODEL_DIR_ENV}, else the per-user cache)`)
    .action((opts: FetchOptions) => fetchAction(opts, deps));
}

interface TableOptions {
  runs: string[];
  out: string;
  table?: string;
}

async function tableAction(opts: TableOptions, deps: BenchCliDeps): Promise<void> {
  const rule = readRule(opts.table ?? join(defaultBenchDir(), "table.json"), TableRule);
  const markdown = benchTable(opts.runs.map(readRun), rule, opts.out);
  await mkdir(dirname(opts.out), { recursive: true });
  await writeFile(opts.out, markdown);
  deps.write(markdown);
  deps.write(`wrote ${opts.out}`);
}

function addTable(bench: Command, deps: BenchCliDeps): void {
  bench
    .command("table")
    .description("One results row per run, set and origin, each naming its clips file, git sha and manifest sha256")
    .requiredOption("--runs <dir...>", "run directories, each with report.json and clips.txt")
    .requiredOption("--out <file>", "markdown file to write")
    .option("--table <file>", "measurement names (default: the product's bench/table.json)")
    .action((opts: TableOptions) => tableAction(opts, deps));
}

/** The `bench` command group: models fetch, table. */
export function addBenchCommands(program: Command, deps: BenchCliDeps): Command {
  const bench = program.command("bench").description("Bench scaffolding: pinned models and the results table");
  addModels(bench, deps);
  addSpeakerCommand(bench, deps);
  addTable(bench, deps);
  addTtsCommand(bench, deps);
  return bench;
}
