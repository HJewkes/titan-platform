import type { GitHubPort } from "@titan-design/github";
import { failureOf } from "./error-class.js";
import { greenHead, type Freeze, type FreezeStore } from "./freeze.js";

interface FreezeSweepNote {
  repo: string;
  outcome: "thawed" | "error";
  detail: string;
}

/**
 * Thaws every frozen repo whose default branch is green after its red, so a repo no seat watches, or with no run
 * waiting on it, does not stay frozen. It goes over the freezes rather than the watched repos for that reason.
 */
export async function sweepFreezes(port: GitHubPort, freezes: FreezeStore, now: number): Promise<FreezeSweepNote[]> {
  const notes: FreezeSweepNote[] = [];
  for (const freeze of freezes.activeFreezes()) {
    const { repo } = freeze;
    if (!freezes.claimRecheck(repo, now)) continue;
    try {
      const green = await thawIfGreen(port, freezes, freeze);
      if (green !== undefined) notes.push({ repo, outcome: "thawed", detail: `main is green at ${green}` });
    } catch (error) {
      notes.push({ repo, outcome: "error", detail: failureOf(error) });
    }
  }
  return notes;
}

/** The sha that thawed the repo, or undefined when the freeze stays. */
async function thawIfGreen(port: GitHubPort, freezes: FreezeStore, { repo, episode, redSha, cancelOnly }: Freeze): Promise<string | undefined> {
  const green = await greenHead(port, repo, await port.defaultBranch(repo), { redSha, cancelOnly });
  // A red recorded during the read may be newer than the head judged here.
  if (green === undefined || freezes.live(repo, episode)?.redSha !== redSha) return undefined;
  return freezes.unfreeze(repo, green) ? green : undefined;
}
