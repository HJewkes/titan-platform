import { ArRunSummarySchema, ArRunViewSchema } from "@titan-design/autoresearch/reader-schemas";
import { z } from "zod";

/**
 * The autoresearch run page's read model, as titan-factory's `autoresearch.run` replays it from the run store. The console
 * depends on no factory source; the run and summary schemas are the engine's own reader side.
 */

export { ArRunSummarySchema, ArRunViewSchema };

/** `autoresearch.diff`: the idea branch against the head it forked from, with the patch capped by the factory. */
export const ArDiffSchema = z.object({
  stat: z.object({ files: z.number().int().nonnegative(), insertions: z.number().int().nonnegative(), deletions: z.number().int().nonnegative() }),
  patch: z.string(),
  truncated: z.boolean(),
});

export type ArRunView = z.infer<typeof ArRunViewSchema>;
export type ArRound = ArRunView["rounds"][number];
export type ArLadder = ArRound["ladders"][number];
export type ArImplementer = NonNullable<ArLadder["implementer"]>;
export type ArPlanner = NonNullable<ArRound["planner"]>;
export type ArIdea = ArRound["queue"][number];
export type ArOutcome = NonNullable<ArLadder["outcome"]>;
export type ArAgainst = NonNullable<ArOutcome["against"]>;
export type ArL0Check = NonNullable<NonNullable<ArLadder["l0"]>["checks"]>[number];
export type ArRunSummary = z.infer<typeof ArRunSummarySchema>;
export type ArMove = ArRound["moves"][number];
export type ArReeval = ArRound["reevals"][number];
export type ArSnapshot = ArRunView["snapshots"][number];
export type ArSync = ArRunView["syncs"][number];
export type ArRegistries = ArRunView["registries"];
export type ArValidator = NonNullable<ArRunView["validator"]>;
export type ArDiff = z.infer<typeof ArDiffSchema>;
