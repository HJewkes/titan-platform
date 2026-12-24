import type { Command } from "commander";
import { addAec3Offline } from "./aec3-offline.js";
import type { Aec3Factory } from "./aec3.js";
import { addCaptureCostCommand, type CaptureCostDeps } from "./capture-cost.js";
import { addRunCommand, type RunDeps } from "./run.js";
import { addScoreCommand } from "./score.js";

export type RigCliDeps = CaptureCostDeps & { aec3Factory?: Aec3Factory; run?: Omit<RunDeps, "write" | "aec3Factory"> };

/** The `rig` command group of the acoustic loopback rig: one `add<Sub>` call per subcommand file. */
export function addRigCommands(program: Command, deps: RigCliDeps): Command {
  const rig = program.command("rig").description("Acoustic loopback rig: echo, barge-in and capture-cost measurements");
  addCaptureCostCommand(rig, deps);
  addAec3Offline(rig, { write: deps.write, factory: deps.aec3Factory });
  addRunCommand(rig, { ...deps.run, write: deps.write, aec3Factory: deps.aec3Factory });
  addScoreCommand(rig, { write: deps.write, env: deps.run?.env });
  return rig;
}
