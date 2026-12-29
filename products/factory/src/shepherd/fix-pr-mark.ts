import type { RepoSlug } from "@titan-design/github";
import type { FactoryHost } from "../host.js";
import type { Freeze, FreezeStore } from "./freeze.js";
import { supersedeTransientGates } from "./resync.js";
import type { ShepherdServices } from "./services.js";

interface FixMark {
  repo: RepoSlug;
  pr: number;
  actor: string;
  runId: string;
}

interface FixMarked {
  outcome: ReturnType<FreezeStore["markFixPr"]>;
  /** Approve-merge gates a freeze alone held, cancelled so their runs ask the policy again with the mark in place. */
  supersededGates: string[];
}

/** The one path to a fix-PR mark, by hand or at registration; a refused mark sweeps no gate. */
export async function markEpisodeFix(host: FactoryHost, services: ShepherdServices, freezes: FreezeStore, live: Freeze, mark: FixMark): Promise<FixMarked> {
  const outcome = freezes.markFixPr(mark.repo, live.episode, mark.pr, mark.actor, mark.runId);
  if (outcome === "taken" || outcome === "not-live") return { outcome, supersededGates: [] };
  const superseded = await supersedeTransientGates(host, services, { repo: mark.repo });
  return { outcome, supersededGates: superseded.map((gate) => gate.gateId) };
}
