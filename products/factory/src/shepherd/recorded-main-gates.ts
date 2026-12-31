import type { WorkflowContext } from "@titan-design/workflow";
import { z } from "zod";
import { frozenDecision } from "../gate-brief.js";
import { step } from "../workflows/land.js";
import type { EpisodeInput } from "./main-red.js";
import { unlessThawed } from "./thawed-main-gates.js";

/**
 * True where the record goes on to `gate`, or the run is paused on it. Post-merge opens no main gate any more (TP-2400 b,
 * TP-6969), so only a run an earlier build left there reads true, and it replays the gate it recorded.
 */
export function recordedGate(ctx: WorkflowContext, gate: string): boolean {
  return (ctx.historyNext() ?? ctx.resumedGate()) === gate;
}

export type FrozenGate = "main-red-again" | "main-frozen";

/** Replays a recorded gate over a frozen repo, with the owner's release of its episode on offer until it thaws. */
export async function askFrozen(ctx: WorkflowContext, gate: FrozenGate, red: EpisodeInput, prompt: string): Promise<void> {
  const { schema, brief } = frozenDecision({ repo: red.repo, mergeSha: red.mergeSha, situation: prompt });
  const answer = unlessThawed(gate, await ctx.assisted(gate, prompt, { schema, brief, recordCancel: true }), schema);
  if (answer === undefined) return;
  if (answer.mergeSha !== red.mergeSha) throw new Error(`${gate} answer names a different merge sha than ${red.mergeSha}`);
  if (answer.decision === "unfreeze") await step(ctx, "sh-thaw", red, z.looseObject({ thawed: z.boolean() }));
}
