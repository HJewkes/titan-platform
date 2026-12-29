import type { GitHubPort } from "@titan-design/github";
import { redOnlyFromCancels } from "./freeze.js";
import { freezeStep, patiently, type Froze, type MainRedWiring, type RedInput } from "./main-red.js";
import type { ShepherdDeps } from "./phases.js";
import { contains } from "./stale-red.js";

/** A read that fails records an ordinary red, which only a later green sha clears. */
const cancelOnlyAt = (port: GitHubPort, input: RedInput): Promise<boolean> => redOnlyFromCancels(port, input.repo, input.mergeSha).catch(() => false);

/**
 * Freezes at the red sha, unless the live freeze's red already contains it: a late red on an older merge must not replace
 * a newer red, or the older commit's green rerun would thaw a main still red. A compare that stays unreadable keeps the
 * live red too. The freeze is read again after the compare, so one that thawed or moved meanwhile is judged afresh.
 */
export async function freezeAtNewestRed(deps: ShepherdDeps, wiring: MainRedWiring | undefined, input: RedInput, signal: AbortSignal): Promise<Froze> {
  if (!wiring) return freezeStep(wiring, input);
  const cancelOnly = await cancelOnlyAt(deps.port, input);
  for (;;) {
    const live = wiring.freezes().get(input.repo);
    if (live === undefined || live.redSha === input.mergeSha) return freezeStep(wiring, input, cancelOnly);
    const stands = () => wiring.freezes().live(input.repo, live.episode)?.redSha === live.redSha;
    const older = await patiently(deps, signal, async () => stands() && (await contains(deps.port, input.repo, live.redSha, input.mergeSha)));
    if (stands()) return freezeStep(wiring, input, cancelOnly, "error" in older || older.value);
  }
}
