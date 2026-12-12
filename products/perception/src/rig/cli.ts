import type { Command } from "commander";
import { addAec3Offline } from "./aec3-offline.js";
import type { Aec3Factory } from "./aec3.js";

export interface RigCliDeps {
  write: (line: string) => void;
  aec3Factory?: Aec3Factory;
}

export const realRigDeps = (write: RigCliDeps["write"]): RigCliDeps => ({ write });

/** The `rig` group: one `add<Sub>` call per subcommand file. */
export function addRigCommands(program: Command, deps: RigCliDeps): void {
  const rig = program.command("rig").description("Acoustic loopback rig: echo cancellers, barge-in and capture cost on this machine");
  addAec3Offline(rig, { write: deps.write, factory: deps.aec3Factory });
}
