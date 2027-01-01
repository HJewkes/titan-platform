import { appDirs } from "@titan-design/app-paths";
import type { Command } from "commander";
import { z } from "zod";
import { CostEntrySchema } from "../workflow/records.js";
import { readJson, runPaths } from "../workflow/run-dir.js";
import { BASELINE_USD, foldCost, formatCostReport } from "./cost.js";

export function costReportText(dataDir: string, runId: string, baselineUsd: number = BASELINE_USD): string {
  const file = runPaths(dataDir, runId).cost;
  const entries = readJson(file, z.array(CostEntrySchema));
  if (!entries) throw new Error(`run ${runId} has no cost.json at ${file}`);
  return formatCostReport(foldCost(entries, { asOf: new Date().toISOString(), baselineUsd }));
}

export function registerCostCommand(program: Command, write: (line: string) => void): void {
  program
    .command("cost <runId>")
    .description("Print a run's token and USD cost by stage and model, against the baseline")
    .option("--baseline-usd <usd>", "baseline cost to compare against", String(BASELINE_USD))
    .option("--data-dir <dir>", "data dir holding runs/ (default: per-user data dir)")
    .action((runId: string, opts: { baselineUsd: string; dataDir?: string }) => {
      const dataDir = opts.dataDir ?? appDirs("corpus-query").data;
      write(costReportText(dataDir, runId, Number(opts.baselineUsd)));
    });
}
