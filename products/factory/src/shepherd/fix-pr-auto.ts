import type { FactoryContext } from "../context.js";
import { taskRef } from "../old-path/task-tags.js";
import { failureOf } from "./error-class.js";
import { SHEPHERD_ACTOR } from "./events.js";
import { markEpisodeFix } from "./fix-pr-mark.js";
import type { Freeze, FreezeStore } from "./freeze.js";
import { mainRedKey } from "./main-red.js";
import type { ShepherdServices } from "./services.js";
import type { Registration } from "./store.js";

const MAIN_RED_TAG = "main-red";
const AGENT_BRANCH_PREFIX = "agent-chat/";

/** What a registration on a red-frozen repo did about the episode's fix; `marked` false says why a candidate was not marked. */
export interface AutoFixPr {
  episode: number;
  marked: boolean;
  detail: string;
}

type RegisteredPr = Registration & { pr: number };

/** Shepherd keys each fix task it files to one red, so a task keyed only to another red fixes that one, not this episode's. */
function tagsNameEpisode(tags: readonly string[], freezes: FreezeStore, live: Freeze): boolean {
  if (!tags.includes(MAIN_RED_TAG)) return false;
  const keys = tags.filter((tag) => tag.startsWith(`${MAIN_RED_TAG}:`));
  const reds = [live.redSha, freezes.episodes.firstRed(live.repo, live.episode) ?? live.redSha];
  return keys.length === 0 || reds.some((sha) => keys.includes(mainRedKey(live.repo, sha)));
}

async function taskTagged(services: ShepherdServices, freezes: FreezeStore, live: Freeze, task: string): Promise<boolean> {
  const ref = taskRef(task);
  if (!ref || !services.taskTags) return false;
  return tagsNameEpisode((await services.taskTags.tags(ref.initiative, ref.id)) ?? [], freezes, live);
}

/**
 * Which exact fact names an open PR as the live episode's fix, or undefined. The branch is GitHub's, not the caller's,
 * and must be in the repo itself, since anyone can name a fork's branch after the fixer.
 */
async function fixEvidence(services: ShepherdServices, freezes: FreezeStore, live: Freeze, { repo, pr, task }: RegisteredPr): Promise<string | undefined> {
  const found = await services.port.getPr(repo, pr);
  if (found.state !== "open") return undefined;
  const inRepo = found.headRepo?.toLowerCase() === repo.toLowerCase();
  if (live.fixer !== null && inRepo && found.headRef === `${AGENT_BRANCH_PREFIX}${live.fixer}`) return `its head branch is the fixer ${live.fixer}'s`;
  if (live.fixTask !== null && task === live.fixTask) return `it is registered on the fix task ${task}`;
  return (await taskTagged(services, freezes, live, task)) ? `its task ${task} is tagged ${MAIN_RED_TAG}` : undefined;
}

async function markCandidate(ctx: FactoryContext, services: ShepherdServices, freezes: FreezeStore, live: Freeze, registration: RegisteredPr): Promise<AutoFixPr | undefined> {
  const { repo, pr, runId } = registration;
  const { episode } = live;
  if (live.fixPr === pr) return undefined;
  const evidence = await fixEvidence(services, freezes, live, registration);
  if (evidence === undefined) return undefined;
  const { outcome } = await markEpisodeFix(ctx.host, services, freezes, live, { repo, pr, actor: SHEPHERD_ACTOR, runId });
  if (outcome === "marked") return { episode, marked: true, detail: evidence };
  if (outcome === "taken") return { episode, marked: false, detail: `${evidence}, but the episode already has fix PR #${freezes.live(repo, episode)?.fixPr ?? "?"}` };
  return undefined;
}

/** Marks a registered PR as its repo's open main-red episode's fix. A failed GitHub or task read never fails the registration, only reports what the store then holds. */
export async function autoMarkFixPr(ctx: FactoryContext, services: ShepherdServices, registration: Registration): Promise<AutoFixPr | undefined> {
  const { repo, pr } = registration;
  if (pr === null || !services.freeze) return undefined;
  const freezes = services.freeze.get();
  const live = freezes.get(repo);
  if (!live) return undefined;
  try {
    return await markCandidate(ctx, services, freezes, live, { ...registration, pr });
  } catch (error) {
    return { episode: live.episode, marked: freezes.live(repo, live.episode)?.fixPr === pr, detail: `a read failed: ${failureOf(error)}` };
  }
}
