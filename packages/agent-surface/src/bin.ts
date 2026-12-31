#!/usr/bin/env node
import path from "node:path";
import { parseLaunchArgs } from "./launch-args.js";
import { readLaunchPlan, runLaunchPlan } from "./run-agent.js";

const parsed = parseLaunchArgs(process.argv.slice(2));
if ("error" in parsed) {
  process.stderr.write(`titan-agent-launch: ${parsed.error}\n`);
  process.exit(64);
}

try {
  const plan = readLaunchPlan(parsed.planFile);
  runLaunchPlan(plan, {
    agentDir: path.dirname(parsed.planFile),
    ...(parsed.launcherPidEnv === undefined ? {} : { launcherPidEnv: parsed.launcherPidEnv }),
  });
} catch (err) {
  process.stderr.write(`titan-agent-launch: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(66);
}
