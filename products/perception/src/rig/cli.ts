import type { Command } from "commander";
import { addCaptureCostCommand, type CaptureCostDeps } from "./capture-cost.js";

export type RigCliDeps = CaptureCostDeps;

/** The `rig` command group of the acoustic loopback rig: one `add<Sub>` call per subcommand file. */
export function addRigCommands(program: Command, deps: RigCliDeps): Command {
  const rig = program.command("rig").description("Acoustic loopback rig: echo, barge-in and capture-cost measurements");
  addCaptureCostCommand(rig, deps);
  return rig;
}
