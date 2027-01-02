#!/usr/bin/env node
// Reports Known gaps rows in scripts/capabilities-data.json whose task is done (TP-7102). Run by hand or on a schedule:
// it needs the active-work workspace, which CI does not have.
// Exit 0: no row is done. Exit 1: at least one is. Exit 2: the statuses could not be read.
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const INITIATIVE = "titan-platform";
const DATA = new URL("./capabilities-data.json", import.meta.url);

const runActiveWork = (args) => spawnSync("active-work", args, { encoding: "utf8" });

function failure(verb, result, error) {
  const reason = error || result.stderr?.trim() || result.error?.message || `exit ${result.status}`;
  return new Error(`active-work task ${verb} failed: ${reason}`);
}

// With --json the CLI writes its error envelope to stdout.
function errorOf(stdout) {
  try {
    return JSON.parse(stdout).error;
  } catch {
    return undefined;
  }
}

// `task list` skips tasks/archive/, where done tasks move after 30 days; `task show` reads it.
function showArchivedStatus(id, run) {
  const result = run(["task", "show", INITIATIVE, id, "--json"]);
  if (result.status === 0) return JSON.parse(result.stdout).data.status;
  const error = errorOf(result.stdout);
  // Exit 66 also means a missing initiative, so only the message tells a missing task apart.
  if (error?.startsWith(`task ${id} not found in ${INITIATIVE}`)) return undefined;
  throw failure("show", result, error);
}

export function readTaskStatuses(ids, run = runActiveWork) {
  const result = run(["task", "list", INITIATIVE, "--id", ids.join(","), "--status", "all", "--json"]);
  if (result.status !== 0) throw failure("list", result, errorOf(result.stdout));
  const statuses = new Map(JSON.parse(result.stdout).data.tasks.map((task) => [task.id, task.status]));
  for (const id of ids.filter((id) => !statuses.has(id))) {
    const status = showArchivedStatus(id, run);
    if (status) statuses.set(id, status);
  }
  return statuses;
}

const knownGapIds = () => JSON.parse(readFileSync(DATA, "utf8")).knownGaps.map((gap) => gap.id);

function report(gapIds, statuses, log) {
  const done = gapIds.filter((id) => statuses.get(id) === "done");
  for (const id of gapIds.filter((id) => !statuses.has(id))) log(`unknown: ${id} (the task store has no such id)`);
  for (const id of done) log(`done: ${id} (remove its row from scripts/capabilities-data.json)`);
  if (done.length === 0) log(`no done task among ${gapIds.length} known gaps`);
  return done.length === 0 ? 0 : 1;
}

export function checkKnownGaps({ gapIds = knownGapIds(), readStatuses = readTaskStatuses, log = console.log } = {}) {
  try {
    return report(gapIds, readStatuses(gapIds), log);
  } catch (error) {
    log(`known-gaps-check: ${error.message}`);
    return 2;
  }
}

// Node resolves symlinks in import.meta.url but not in argv[1].
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = checkKnownGaps();
