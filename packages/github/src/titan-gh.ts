#!/usr/bin/env node
import { nameGhCaller } from "./exec.js";
import { ghCliWire } from "./gh-cli.js";
import { gitMergeTree } from "./git-merge-tree.js";
import { githubPort } from "./github-port.js";
import { runTitanGh } from "./titan-gh-cli.js";

nameGhCaller("titan-gh");
process.exitCode = await runTitanGh(process.argv.slice(2), {
  port: githubPort(ghCliWire()),
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  mergeTree: gitMergeTree,
});
