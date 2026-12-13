import { Command, CommanderError } from "commander";
import { addBenchCommands, realBenchDeps, type BenchCliDeps } from "./bench/cli.js";
import { addCorpusCommands, type CorpusCliDeps, type Write } from "./corpus/cli.js";
import { execRunner } from "./corpus/command.js";
import { addImportCommands } from "./corpus/import-cli.js";
import { kokoroSpeechStep } from "./corpus/kokoro.js";
import { saySpeechStep } from "./corpus/say.js";
import { addReplayCommands, realReplayDeps, type ReplayCliDeps } from "./replay/cli.js";
import { bargeDetectors } from "./rig/barge.js";
import { addRigCommands, type RigCliDeps } from "./rig/cli.js";
import type { SpeechStep } from "./corpus/speech.js";

async function realSpeechSteps(): Promise<ReadonlyMap<string, SpeechStep>> {
  return new Map<string, SpeechStep>([
    ["kokoro", await kokoroSpeechStep()],
    ["say", saySpeechStep({ run: execRunner })],
  ]);
}

const realDeps = (write: Write): CorpusCliDeps => ({ write, run: execRunner, speechSteps: realSpeechSteps, env: process.env });

/**
 * Command groups: `corpus` (build, verify, push, fetch; import commands attach to the group it returns) and,
 * beside it, the `replay`, `bench` and `rig` groups.
 */
export async function runCli(argv: string[], write: Write = console.log, writeErr: Write = console.error, deps: CorpusCliDeps = realDeps(write),
  replayDeps: ReplayCliDeps = realReplayDeps(write, deps.env), benchDeps: BenchCliDeps = realBenchDeps(write, deps.env),
  rigDeps: RigCliDeps = { write, run: { detector: bargeDetectors({ env: deps.env ?? process.env, write }) } }): Promise<number> {
  const program = new Command("titan-perception").exitOverride().configureOutput({ writeOut: write, writeErr });
  const corpus = addCorpusCommands(program, deps);
  addImportCommands(corpus, deps);
  addReplayCommands(program, replayDeps);
  addBenchCommands(program, benchDeps);
  addRigCommands(program, rigDeps);
  try {
    await program.parseAsync(argv, { from: "user" });
    return 0;
  } catch (err) {
    if (err instanceof CommanderError) return err.exitCode;
    writeErr(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
