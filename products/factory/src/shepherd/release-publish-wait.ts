import type { RepoSlug } from "@titan-design/github";
import type { OwnerItemDeposit } from "@titan-design/owner-queue";
import type { StepRoute, WorkflowContext } from "@titan-design/workflow";
import { z } from "zod";
import { codeRoute, step } from "../workflows/land.js";
import { consoleTextOf } from "./error-class.js";
import type { ShepherdDeps } from "./phases.js";
import { headPoll, leftHead } from "./push-signal.js";

/**
 * `missing` when npm answers 404, `trusted` when its latest version was published by a trusted publisher, `untrusted`
 * otherwise; any other answer throws. Only a trusted publisher shows that release.yml can publish the next version;
 * provenance attestations do not, because a token publish can carry them too.
 */
type NpmPresence = "missing" | "untrusted" | "trusted";
export type PackageRegistry = (name: string) => Promise<NpmPresence>;

/** Carries no head in its id, so its iteration counts every publish hold of the run. */
export const PUBLISH_WAIT_STEP = "sh-release-publish-wait";
const PUBLISH_POLL_MS = 60_000;

interface PublishWaitInput {
  repo: RepoSlug;
  pr: number;
  head: string;
  /** The packages npm has not shown as published and trusted. */
  packages: string[];
}

const WaitResult = z.looseObject({ ended: z.enum(["published", "head-moved", "closed"]) });
type Waited = z.infer<typeof WaitResult>;

/**
 * Holds the run, with no gate, until npm shows every package published and trusted or the PR leaves the head. Undefined
 * when the record went on without this wait: that run asked the owner, and a replay asks as it did.
 */
export async function publishWait(ctx: WorkflowContext, input: PublishWaitInput): Promise<Waited["ended"] | undefined> {
  const next = ctx.historyNext();
  if (next !== undefined && next !== PUBLISH_WAIT_STEP) return undefined;
  return (await step(ctx, PUBLISH_WAIT_STEP, input, WaitResult)).ended;
}

interface UnreadyPackage {
  name: string;
  presence: Exclude<NpmPresence, "trusted">;
}

/** The packages npm does not show as trusted yet, or undefined when any read fails: a partial answer proves nothing. */
async function unreadyPackages(registry: PackageRegistry, names: readonly string[]): Promise<UnreadyPackage[] | undefined> {
  const unready: UnreadyPackage[] = [];
  try {
    for (const name of names) {
      const presence = await registry(name);
      if (presence !== "trusted") unready.push({ name, presence });
    }
    return unready;
  } catch {
    return undefined;
  }
}

/** Keyed on the package alone, so the write-once spool keeps one item per package whatever head or run asks again. */
function publishDeposit({ repo, pr }: PublishWaitInput, { name, presence }: UnreadyPackage): OwnerItemDeposit {
  const missing = presence === "missing";
  const why = missing ? `${name} is not on registry.npmjs.org yet` : `${name}'s latest version on registry.npmjs.org has no trusted publisher`;
  const first = missing ? "Publish its first version by hand from the built package's directory, then save" : "Save";
  return {
    depositId: `npm-first-publish-${name}`,
    asker: "titan-factory",
    kind: "do",
    door: "one-way",
    irreversible: "A version published to npm can never be published again.",
    summary: missing ? `Publish ${name} to npm by hand and save its trusted publisher` : `Save the npm trusted publisher of ${name}`,
    context:
      `${repo}#${pr} cannot release: ${why}. ${first} the trusted publisher on its npmjs.com settings page (CLAUDE.md, Releasing). ` +
      "Shepherd holds the release with no gate and lands it once npm shows a trusted publisher on every package. " +
      "npm shows one only on a version release.yml published, so a package published only by hand keeps the hold until you merge the pull request yourself.",
    ...(missing && { command: "pnpm publish --access public --no-git-checks" }),
    keys: [`npm-first-publish:${name}`],
  };
}

/** A deposit that cannot be written never ends the hold; the next poll files it again. */
async function fileDeposits(deps: ShepherdDeps, input: PublishWaitInput, unready: readonly UnreadyPackage[], filed: Set<string>): Promise<void> {
  if (!deps.tellOwner) return;
  for (const entry of unready) {
    if (filed.has(entry.name)) continue;
    try {
      await deps.tellOwner(publishDeposit(input, entry));
      filed.add(entry.name);
    } catch (error) {
      console.warn(`shepherd: the publish item for ${entry.name} was not filed: ${consoleTextOf(error)}`);
    }
  }
}

/** No timeout, because a first publish waits on the owner; a registry or PR read that fails keeps the hold. */
async function awaitPublished(deps: ShepherdDeps, registry: PackageRegistry, input: PublishWaitInput, signal: AbortSignal): Promise<Waited> {
  const poll = headPoll({ repo: input.repo, headSha: input.head, tickMs: PUBLISH_POLL_MS, read: () => deps.port.getPr(input.repo, input.pr).catch(() => undefined) });
  const filed = new Set<string>();
  for (;;) {
    signal.throwIfAborted();
    const polled = await poll.next();
    const pr = polled.read ? polled.pr : undefined;
    if (leftHead(pr, input.head)) return { ended: pr.state === "open" ? "head-moved" : "closed" };
    const unready = await unreadyPackages(registry, input.packages);
    if (unready?.length === 0) return { ended: "published" };
    if (unready) await fileDeposits(deps, input, unready, filed);
    await deps.sleep(poll.tickMs, signal);
  }
}

export const publishWaitRoute = (deps: ShepherdDeps, registry: PackageRegistry): StepRoute =>
  codeRoute(PUBLISH_WAIT_STEP, deps.now, (input: PublishWaitInput, signal) => awaitPublished(deps, registry, input, signal));
