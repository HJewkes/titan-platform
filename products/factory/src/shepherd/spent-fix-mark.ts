import { z } from "zod";
import { THAWED, patiently, type EpisodeInput, type MainRedWiring } from "./main-red.js";
import type { ShepherdDeps } from "./phases.js";

export const CLEAR_FIX_MARK_STEP = "sh-clear-fix-mark";

/** `marked` is the fix PR the episode still has after the step; null leaves the seat free to mark a new one. */
export const ClearMarkResult = z.looseObject({ marked: z.number().nullable(), thawed: z.boolean(), detail: z.string() });
type ClearMarkResult = z.infer<typeof ClearMarkResult>;

/**
 * A marked fix PR that merged and left main red has nothing left to exempt, yet its mark would refuse the next fix. An
 * open one is still the way out, so it keeps its mark, and so does one GitHub cannot tell us about.
 */
export async function clearSpentMark(deps: ShepherdDeps, wiring: MainRedWiring | undefined, input: EpisodeInput, signal: AbortSignal): Promise<ClearMarkResult> {
  const live = wiring?.freezes().live(input.repo, input.episode);
  if (!wiring || !live) return { marked: null, thawed: true, detail: THAWED };
  const { fixPr } = live;
  if (fixPr === null) return { marked: null, thawed: false, detail: "no fix PR is marked" };
  const open = fixPr === input.pr ? { value: false } : await patiently(deps, signal, async () => (await deps.port.getPr(input.repo, fixPr)).state === "open");
  if ("error" in open) return { marked: fixPr, thawed: false, detail: `fix PR #${fixPr} could not be read, so it keeps its mark: ${open.error}` };
  if (open.value) return { marked: fixPr, thawed: false, detail: `fix PR #${fixPr} is still open, so it keeps its mark` };
  wiring.freezes().episodes.clearFixPr(input.repo, live.episode, fixPr, input.runId);
  const now = wiring.freezes().live(input.repo, live.episode);
  return { marked: now?.fixPr ?? null, thawed: now === undefined, detail: `fix PR #${fixPr} is no longer open and main is red again, so its mark was cleared` };
}
