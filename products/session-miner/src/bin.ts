#!/usr/bin/env node
import { nameGhCaller } from "@titan-design/github";
import { runCli } from "./cli.js";

nameGhCaller("session-miner");

process.exitCode = await runCli(process.argv.slice(2));
