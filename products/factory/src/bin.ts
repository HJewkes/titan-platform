#!/usr/bin/env node
import { nameGhCaller } from "@titan-design/github";
import { runCli } from "./cli.js";

const verb = process.argv.slice(2).find((arg) => /^[a-z][a-z-]*$/.test(arg));
nameGhCaller(verb === undefined ? "titan-factory" : `titan-factory ${verb}`);

process.exitCode = await runCli(process.argv.slice(2));
