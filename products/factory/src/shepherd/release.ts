import type { GitHubPort, RepoSlug } from "@titan-design/github";
import type { StepResult, StepRoute, WorkflowContext } from "@titan-design/workflow";
import { z } from "zod";
import type { StepDeclaration } from "../definition.js";
import type { GateDecision, PolicyRule } from "../gate-policy.js";
import { codeRoute, step, type LandOptions } from "../workflows/land.js";
import type { FreezeGuard } from "./freeze.js";
import { LeaveLand } from "./leave-land.js";
import type { FixTasks } from "./main-red.js";
import type { ShepherdDeps, Verdict } from "./phases.js";
import { publishReview } from "./publish-review.js";
import { RELEASE_AUTHOR_STEP, releaseAuthorRoute } from "./release-author.js";
import type { EffectivePolicy, MergeMode } from "./policy-schema.js";
import { PUBLISH_WAIT_STEP, publishWait, publishWaitRoute, type PackageRegistry } from "./release-publish-wait.js";
import { RELEASE_FOLLOW_STEP, followRelease, npmVersionRegistry, type VersionRegistry } from "./release-follow.js";
import { registryGet } from "./registry-get.js";
import type { ShepherdStore } from "./store.js";
import { readPath } from "../narrow.js";
import { VERSION_PACKAGES_BRANCH, manifestEditBlockers, nonReleaseFiles, readManifests, type ManifestPair } from "./release-diff.js";

export { VERSION_PACKAGES_BRANCH, nonReleaseFiles } from "./release-diff.js";
export type { PackageRegistry } from "./release-publish-wait.js";
/** The registration's implementer: no agent writes this PR, so a wake for it is never handled. */
export const RELEASE_IMPLEMENTER = "changesets";
const RELEASE_PREFLIGHT_STEP = "sh-release-preflight";
export const RELEASE_STEPS: readonly StepDeclaration[] = [
  { id: RELEASE_PREFLIGHT_STEP, kind: "dispatch" },
  { id: PUBLISH_WAIT_STEP, kind: "dispatch" },
  { id: RELEASE_FOLLOW_STEP, kind: "dispatch" },
  { id: RELEASE_AUTHOR_STEP, kind: "dispatch" },
];
/** How long a ready Version Packages head holds the repo's other Shepherd merges; a stuck release cannot hold them longer. */
export const RELEASE_FREEZE_MS = 30 * 60_000;

export function releaseTask(repo: RepoSlug): string {
  return `${repo.split("/")[1] ?? repo}/version-packages`;
}

const LatestVersion = z.looseObject({ _npmUser: z.looseObject({ trustedPublisher: z.unknown().optional() }).optional() });
const TrustedPublisher = z.looseObject({ id: z.string().min(1) });

export function npmRegistry(fetchImpl: typeof fetch = fetch): PackageRegistry {
  return async (name) => {
    const response = await registryGet(name, "latest", fetchImpl);
    if (!response) return "missing";
    const latest = LatestVersion.parse(await response.json());
    return TrustedPublisher.safeParse(latest._npmUser?.trustedPublisher).success ? "trusted" : "untrusted";
  };
}

/** Waits before each retry of an unreadable registry; the last failure is thrown after these run out. */
export const REGISTRY_BACKOFF_MS: readonly number[] = [2_000, 4_000, 8_000];

/** A 404 answers at once; a 5xx or network failure is read again after each backoff, and only the last failure is thrown. */
export function retryingRegistry(registry: PackageRegistry, sleep: (ms: number, signal: AbortSignal) => Promise<void>, signal: AbortSignal): PackageRegistry {
  return async (name) => {
    for (const ms of REGISTRY_BACKOFF_MS) {
      try {
        return await registry(name);
      } catch {
        await sleep(ms, signal);
      }
    }
    return registry(name);
  };
}

interface ReleaseTarget {
  repo: RepoSlug;
  pr: number;
  head: string;
}

export interface ReleasePreflight {
  head: string;
  /** Each reason the release cannot land; empty means it may. */
  blockers: string[];
  /** The public packages this release publishes. */
  packages: string[];
  /** The packages npm answered 404 for; each is also one of `blockers`. */
  unpublished: string[];
  /** The packages whose latest version no trusted publisher published; each is also one of `blockers`. */
  untrusted?: string[];
  /** The package whose read failed; it is also one of `blockers`, and no package after it was read. */
  unreadable?: string[];
  /** Each public package whose version this release bumps, to its head version: what npm must serve once it publishes. */
  versions: Record<string, string>;
}

/**
 * Every public package in the release must already exist on npm with a trusted publisher, shown by its latest version,
 * because release.yml publishes through one and has no token. A registry that cannot be read is a blocker too, so the
 * release holds until npm answers.
 */
export async function releasePreflight(port: GitHubPort, registry: PackageRegistry, target: ReleaseTarget): Promise<ReleasePreflight> {
  const pr = await port.getPr(target.repo, target.pr);
  const blockers = headBlockers(target, pr.headRef, pr.headRepo, pr.headSha);
  const files = await port.listPrFiles(target.repo, target.pr);
  const foreign = nonReleaseFiles(files).map((file) => file.path);
  if (foreign.length > 0) blockers.push(`it changes files a release does not write: ${foreign.join(", ")}`);
  const manifests = await readManifests(port, target, pr.baseRef, files);
  blockers.push(...manifests.blockers, ...manifestEditBlockers(manifests.pairs));
  const packages = publicPackages(manifests.pairs);
  const { unpublished, untrusted, unreadable } = await npmPresence(registry, packages);
  blockers.push(...unpublished.map((name) => `${name} is not on registry.npmjs.org yet; publish its first version by hand (CLAUDE.md, Releasing)`));
  blockers.push(...untrusted.map((name) => `${name}'s latest version on registry.npmjs.org has no trusted publisher; the owner confirms one is saved (CLAUDE.md, Releasing)`));
  blockers.push(...unreadable.map((name) => `registry.npmjs.org could not be read for ${name}`));
  return { head: target.head, blockers, packages, unpublished, ...(untrusted.length > 0 && { untrusted }), ...(unreadable.length > 0 && { unreadable }), versions: bumpedVersions(manifests.pairs) };
}

/** Stops at the first failed read, because each one waits out every backoff. */
async function npmPresence(registry: PackageRegistry, packages: readonly string[]): Promise<{ unpublished: string[]; untrusted: string[]; unreadable: string[] }> {
  const unpublished: string[] = [];
  const untrusted: string[] = [];
  for (const name of packages) {
    const presence = await registry(name).catch(() => undefined);
    if (presence === undefined) return { unpublished, untrusted, unreadable: [name] };
    if (presence === "missing") unpublished.push(name);
    if (presence === "untrusted") untrusted.push(name);
  }
  return { unpublished, untrusted, unreadable: [] };
}

function headBlockers(target: ReleaseTarget, headRef: string, headRepo: string | null, headSha: string): string[] {
  const blockers: string[] = [];
  if (headRef !== VERSION_PACKAGES_BRANCH || headRepo?.toLowerCase() !== target.repo.toLowerCase()) blockers.push(`its head is not ${VERSION_PACKAGES_BRANCH} in ${target.repo}`);
  if (headSha !== target.head) blockers.push(`its head moved from ${target.head} to ${headSha}`);
  return blockers;
}

function publicPackages(pairs: readonly ManifestPair[]): string[] {
  return pairs.flatMap(({ head }) => (head.private !== true && head.name !== undefined ? [head.name] : [])).sort();
}

function bumpedVersions(pairs: readonly ManifestPair[]): Record<string, string> {
  const bumped = pairs.filter(({ base, head }) => head.private !== true && head.name !== undefined && head.version !== undefined && head.version !== base.version);
  return Object.fromEntries(bumped.map(({ head }) => [head.name, head.version]));
}

interface PreflightInput extends ReleaseTarget {
  runId: string;
  merge: MergeMode;
  release?: "grant";
}

interface FollowInput {
  repo: RepoSlug;
  pr: number;
  mergeSha: string;
  runId: string;
  versions: Record<string, string>;
}

/** Marks the head ready only under an auto policy with the release-merge grant, so a release the owner must approve never holds other merges; a run not yet registered marks nothing. */
export function releaseRoutes(deps: ShepherdDeps, registry: PackageRegistry, versions: VersionRegistry = npmVersionRegistry(), tasks?: FixTasks): StepRoute[] {
  return [
    codeRoute(RELEASE_PREFLIGHT_STEP, deps.now, async (input: PreflightInput, signal) => {
      const preflight = await releasePreflight(deps.port, retryingRegistry(registry, deps.sleep, signal), input);
      const ready = preflight.blockers.length === 0 && input.merge === "auto" && input.release === "grant";
      const store = deps.store.get();
      if (store.byRun(input.runId)) store.setReleaseReady(input.runId, ready ? input.head : null);
      return preflight;
    }),
    publishWaitRoute(deps, registry),
    codeRoute(RELEASE_FOLLOW_STEP, deps.now, async (input: FollowInput, signal) => {
      const task = deps.store.get().byRun(input.runId)?.task;
      return followRelease({ ...deps, registry: versions, tasks }, { ...input, task }, signal);
    }),
    releaseAuthorRoute(deps),
  ];
}

const FollowResult = z.looseObject({ outcome: z.enum(["published", "failed", "timeout", "nothing"]), versions: z.record(z.string(), z.string()), missing: z.array(z.string()), task: z.string().nullable(), detail: z.string() });

/** Follows a merged release to npm and records how it ended; a failure or timeout is the result, never a gate. */
export async function releaseFollowStep(ctx: WorkflowContext, target: { repo: RepoSlug; pr: number; mergeSha: string }, versions: Record<string, string>): Promise<z.infer<typeof FollowResult>> {
  return step(ctx, RELEASE_FOLLOW_STEP, { ...target, runId: ctx.runId, versions }, FollowResult);
}

const PreflightResult = z.looseObject({ head: z.string(), blockers: z.array(z.string()), packages: z.array(z.string()), unpublished: z.array(z.string()).default([]), untrusted: z.array(z.string()).optional(), unreadable: z.array(z.string()).optional(), versions: z.record(z.string(), z.string()).default({}) });

const NPM_BLOCKED_ROW = "Policy shepherd-release/preflight-blocked:";

/** The preflight an owner gate asks about, when packages npm had not seen are its only blockers; a hand publish can clear exactly that. */
export function blockedOnlyByNpm(stepResults: Readonly<Record<string, StepResult>>, gatePrompt: string): ReleasePreflight | undefined {
  for (const result of Object.values(stepResults)) {
    if (!result.stepId.startsWith(`${RELEASE_PREFLIGHT_STEP}:`)) continue;
    const parsed = PreflightResult.safeParse(result.data?.result);
    if (!parsed.success || !gatePrompt.includes(`at head ${parsed.data.head}`) || !gatePrompt.includes(NPM_BLOCKED_ROW)) continue;
    const { blockers, unpublished } = parsed.data;
    return unpublished.length > 0 && unpublished.length === blockers.length ? parsed.data : undefined;
  }
  return undefined;
}

/** True once npm has every package that blocked the preflight; a registry that cannot be read is asked again on the next sweep. */
export async function publishedSince(registry: PackageRegistry, preflight: ReleasePreflight): Promise<boolean> {
  try {
    for (const name of preflight.unpublished) if ((await registry(name)) === "missing") return false;
    return true;
  } catch {
    return false;
  }
}

/** The packages the release waits on when npm is all that blocks it; empty when anything else does, since no publish clears that. */
function awaitingPublish({ blockers, unpublished, untrusted = [], unreadable = [] }: ReleasePreflight): string[] {
  const waiting = [...unpublished, ...untrusted, ...unreadable];
  return waiting.length === blockers.length ? waiting : [];
}

/**
 * The Version Packages PR is reviewed by its preflight, not by an agent: changesets wrote it, and the preflight checks
 * exactly that. A head blocked only by npm holds with no gate; when that hold ends with the PR still open, the next land
 * round reads CI and the preflight again, so nothing merges on what was read before the wait.
 */
export async function releaseVerdict(ctx: WorkflowContext, target: ReleaseTarget, { merge, release }: Pick<EffectivePolicy, "merge" | "release">): Promise<Verdict> {
  const preflight = await step(ctx, `${RELEASE_PREFLIGHT_STEP}:${target.head}`, { ...target, runId: ctx.runId, merge, ...(release && { release }) }, PreflightResult);
  await publishReview(ctx, target, { outcome: "MERGE", verdictHead: preflight.head, head: target.head, releaseBlockers: preflight.blockers.length });
  const packages = awaitingPublish(preflight);
  if (packages.length > 0 && merge !== "never") {
    const ended = await publishWait(ctx, { ...target, packages });
    if (ended === "published" || ended === "head-moved") throw new LeaveLand();
  }
  return { kind: "MERGE", headSha: target.head, evidence: { release: preflight } };
}

const releaseRule = (rowId: string): PolicyRule => ({ table: "shepherd-release", rowId, version: 1 });

/** The release gate: a passed preflight at this exact head merges under an auto seat with the release-merge grant; every other row is the owner's. */
export function decideRelease(effective: EffectivePolicy, headSha: string | undefined, preflight: ReleasePreflight | undefined): GateDecision {
  if (effective.merge === "never") return { outcome: "deny", rule: releaseRule("never"), reason: `seat ${effective.seat} policy never allows a merge` };
  if (headSha === undefined || preflight?.head !== headSha) return { outcome: "gate", rule: releaseRule("no-preflight"), reason: `no release preflight ran at ${headSha ?? "an unknown head"}` };
  if (preflight.blockers.length > 0) return { outcome: "gate", rule: releaseRule("preflight-blocked"), reason: `the release cannot land yet: ${preflight.blockers.join("; ")}` };
  if (effective.merge !== "auto") return { outcome: "gate", rule: releaseRule("owner-gate"), reason: `seat ${effective.seat} policy ${effective.merge} waits for the owner` };
  if (effective.release !== "grant") return { outcome: "gate", rule: releaseRule("no-release-grant"), reason: `seat ${effective.seat} lacks the release-merge grant, so the release waits for the owner` };
  return { outcome: "allow", rule: releaseRule("version-packages"), reason: `the release preflight passed at ${headSha} for ${preflight.packages.length} public packages` };
}

/** The passed preflight a MERGE verdict at `headSha` carries; a merged release reads its bumped versions here. */
export function releasePreflightAt(headSha: string, verdictFor: (headSha: string) => Verdict | undefined): ReleasePreflight | undefined {
  const verdict = verdictFor(headSha);
  const parsed = verdict?.kind === "MERGE" ? PreflightResult.safeParse(readPath(verdict.evidence, "release")) : undefined;
  return parsed?.success ? parsed.data : undefined;
}

export function releaseLandOptions(effective: () => EffectivePolicy, verdictFor: (headSha: string) => Verdict | undefined): LandOptions {
  const decide = (_action: string, target?: { headSha?: string }): GateDecision => {
    const headSha = target?.headSha;
    return decideRelease(effective(), headSha, headSha === undefined ? undefined : releasePreflightAt(headSha, verdictFor));
  };
  return { policy: { decide }, allowEvidence: (merge) => ({ release: releasePreflightAt(merge.headSha, verdictFor) }) };
}

/** Each main push regenerates the Version Packages PR, so while one is ready the repo's other Shepherd merges wait for it to land. */
export function releaseGuard(registrations: () => ShepherdStore, now: () => number = Date.now): FreezeGuard {
  return {
    async reason(port, repo, pr) {
      const release = registrations().byBranch(repo, VERSION_PACKAGES_BRANCH);
      const ready = release?.releaseReady;
      if (!release || release.pr === null || release.pr === pr || !ready) return undefined;
      if (now() - Date.parse(ready.at) > RELEASE_FREEZE_MS) return undefined;
      // A held release cannot land first, so freezing the repo behind it only stalls every other merge until the freeze runs out.
      if (registrations().heldReason(repo, release.pr, VERSION_PACKAGES_BRANCH, ready.head) !== undefined) return undefined;
      const live = await port.getPr(repo, release.pr);
      if (live.state !== "open" || live.headSha !== ready.head) return undefined;
      return `the Version Packages PR #${release.pr} is ready at ${ready.head} and lands first`;
    },
  };
}
