#!/usr/bin/env node
// Queues aw-reinstall.service when the installed active-work is behind origin/main (TP-7052), and restarts a failed daemon
// when it is not. Run by aw-reinstall-check.timer.
// Env: AW_REPO, AW_STAGE_ROOT, AW_BIN_DIR, with the same defaults as aw-reinstall.sh.
import { spawnSync } from "node:child_process";
import { readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const PRODUCT = "products/active-work";
const SERVICE = "aw-reinstall.service";
const DAEMON = "active-work.service";

const run = (command) => (args) => spawnSync(command, args, { encoding: "utf8" });

const failure = (what, result) => new Error(`${what} failed: ${result.stderr?.trim() || result.error?.message || `exit ${result.status}`}`);

// aw-reinstall.sh stages each build under <stageRoot>/<sha>/, so the bin link names the installed sha.
function installedSha({ binDir, stageRoot, readlink }) {
  const link = join(binDir, "active-work");
  let target;
  try {
    target = readlink(link);
  } catch (error) {
    throw new Error(`cannot read ${link}: ${error.message}`);
  }
  const sha = relative(stageRoot, target).split("/")[0];
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`${link} points at ${target}, not a staged build under ${stageRoot}`);
  return sha;
}

function latestProductSha({ repo, git }) {
  const fetched = git(["-C", repo, "fetch", "--quiet", "origin", "main"]);
  if (fetched.status !== 0) throw failure("git fetch", fetched);
  const logged = git(["-C", repo, "log", "-1", "--format=%H", "origin/main", "--", PRODUCT]);
  if (logged.status !== 0) throw failure("git log", logged);
  const sha = logged.stdout.trim();
  if (!sha) throw new Error(`no commit on origin/main touches ${PRODUCT}`);
  return sha;
}

// Ancestry, not equality: the installed sha is whatever main's head was at reinstall time.
function contains({ repo, git }, installed, commit) {
  const result = git(["-C", repo, "merge-base", "--is-ancestor", commit, installed]);
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  throw failure("git merge-base", result);
}

// aw-reinstall.sh re-points the bins before it restarts the daemon, so a failed restart leaves a current install.
function restartFailedDaemon({ systemctl, log }) {
  const shown = systemctl(["--user", "show", "--property=ActiveState", "--value", DAEMON]);
  if (shown.status !== 0) throw failure(`systemctl show ${DAEMON}`, shown);
  if (shown.stdout.trim() !== "failed") return;
  log(`${DAEMON} is failed; restarting it`);
  const restarted = systemctl(["--user", "restart", DAEMON]);
  if (restarted.status !== 0) throw failure(`systemctl restart ${DAEMON}`, restarted);
}

function check(deps) {
  const installed = installedSha(deps);
  const latest = latestProductSha(deps);
  if (contains(deps, installed, latest)) {
    deps.log(`current: installed ${installed} contains ${latest}`);
    restartFailedDaemon(deps);
    return;
  }
  deps.log(`stale: installed ${installed} lacks ${latest} (${PRODUCT}); starting ${SERVICE}`);
  // Starting a oneshot that is still activating joins the running job, so a slow build is never queued twice.
  const started = deps.systemctl(["--user", "start", "--no-block", SERVICE]);
  if (started.status !== 0) throw failure(`systemctl start ${SERVICE}`, started);
}

export function checkAwReinstall({
  repo = process.env.AW_REPO || join(homedir(), "projects", "titan-platform"),
  stageRoot = process.env.AW_STAGE_ROOT || join(homedir(), ".local", "share", "aw-reinstall"),
  binDir = process.env.AW_BIN_DIR || join(homedir(), ".local", "bin"),
  readlink = readlinkSync,
  git = run("git"),
  systemctl = run("systemctl"),
  log = console.log,
} = {}) {
  try {
    check({ repo, stageRoot, binDir, readlink, git, systemctl, log });
    return 0;
  } catch (error) {
    log(`aw-reinstall-check: ${error.message}`);
    return 1;
  }
}

// Node resolves symlinks in import.meta.url but not in argv[1].
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = checkAwReinstall();
