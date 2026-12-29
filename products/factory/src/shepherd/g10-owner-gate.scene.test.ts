import { fakeSha, successRun, type PrFile } from "@titan-design/github";
import type { GateResolver } from "@titan-design/hitl";
import { describe, expect, it, vi } from "vitest";
import { OWNER } from "../test-support/resolver.js";
import { AUTO, HEAD, PR, REPO, plannedRun } from "./plan-approval.scene.test-helpers.js";
import { supersedeWidenedGates } from "./g10-owner-gate.js";
import type { CarryResult } from "./tree-carry.js";

/**
 * TP-7057: an adversary MERGE reading `Authority: widened` never lifts its hold, and nothing told the owner. The replayed run
 * went release (refused), rehold (nothing to do), merge-wait, order TTL, update-branch, and round again at each new head.
 */
const HELD = "g10-adversary: policy touch";
const PARKED = "g10-review: 900 changed lines";
const MOVED = fakeSha("outside-push");
const MAIN = fakeSha("main-tip");
const TREE = fakeSha("merge-tree");
const FILE = "packages/tool-guard/src/deny-rules.ts";
const files: PrFile[] = [{ path: FILE, status: "modified", additions: 4, deletions: 1 }];
const COORDINATOR: GateResolver = { class: "coordinator", id: "seat", channel: "test" };
const WAIT = { timeout: 15_000 };

const widenedRun = (seed: Parameters<typeof plannedRun>[1] = () => undefined) =>
  plannedRun({ files, policy: AUTO, reviewerLines: "", aboveVerdict: "Probes: a quoted word -> denied\nAuthority: widened\n", approve: () => undefined, held: HELD, roles: { g10: "bd-reviewer", standard: "reviewer" }, holdMember: true }, seed);

type Scene = ReturnType<typeof widenedRun>;

const asked = (scene: Scene) => vi.waitFor(() => expect(scene.approveMerge()?.status).toBe("pending"), WAIT);
const answer = (scene: Scene, decision: string, by = OWNER) => scene.host.runtime.signal(scene.runId, "approve-merge", { decision, headSha: HEAD }, by);
const steps = (scene: Scene): string[] => Object.values(scene.host.runtime.status(scene.runId)!.stepResults).map((result) => result.stepId);
const held = (scene: Scene) => scene.store.get().byRun(scene.runId)?.held;
const gateCount = (scene: Scene): number => scene.host.pendingGates().filter(({ runId }) => runId === scene.runId).length;

/** Main moved by a commit in the PR's own unit, which sends a green head to stale-green's reserve and update-branch. */
const baseMoved: Parameters<typeof plannedRun>[1] = (fake) => {
  fake.rules.strict = false;
  fake.refs.set("main", MAIN);
  fake.pr(PR).behind = true;
  fake.compares.set(`${HEAD}...main`, { mergeBaseSha: fakeSha("green-tip"), files: [FILE] });
};

function pushOutside(scene: Scene): void {
  scene.fake.pushHead(PR, MOVED);
  scene.fake.setRuns(MOVED, [successRun("validate", 11), successRun("dag-check", 12)]);
}

const sweep = (scene: Scene, probe: CarryResult) => supersedeWidenedGates(scene.host, { ...scene.services, carry: async () => probe });
const CLEAN: CarryResult = { equal: true, base: MAIN, firstParent: HEAD, headTree: TREE, mergeTree: TREE };

describe("an adversary MERGE that widens authority", () => {
  it("asks the owner once at the head, and the approve lifts that hold and merges there", async () => {
    const scene = widenedRun();

    await asked(scene);
    expect(scene.approveMerge()?.prompt).toContain(`Merge PR #${PR} in ${REPO} at head ${HEAD}? CI is green. Policy shepherd-merge-guard/owner-tier: Authority widened: `);
    expect(held(scene)).toBe(true);
    answer(scene, "merge");

    await vi.waitFor(() => expect(scene.fake.effects.merge).toBe(1), WAIT);
    expect(scene.fake.pr(PR).headSha).toBe(HEAD);
    expect(scene.store.get().eventsOf(scene.runId).filter(({ kind }) => kind === "release")).toEqual([expect.objectContaining({ reason: HELD, actor: "owner:approve-merge", headSha: HEAD })]);
    expect(steps(scene).filter((id) => id.startsWith("sh-g10-owner-release"))).toHaveLength(1);
  });

  it("judges a g10-review hold the approve uncovers at once on the MERGE in hand, before any merge wait", async () => {
    const scene = widenedRun();
    scene.store.get().hold(scene.runId, PARKED, undefined, { actor: "shepherd" });
    await asked(scene);
    expect(scene.store.get().byRun(scene.runId)?.holdReason).toBe(HELD);

    answer(scene, "merge");

    await vi.waitFor(() => expect(scene.fake.effects.merge).toBe(1), WAIT);
    const releases = scene.store.get().eventsOf(scene.runId).filter(({ kind }) => kind === "release");
    expect(releases).toMatchObject([{ reason: HELD, actor: "owner:approve-merge" }, { reason: PARKED, actor: "shepherd", headSha: HEAD }]);
    const ran = steps(scene);
    expect(ran[ran.indexOf(`sh-g10-owner-release:${HEAD}`) + 1]).toMatch(/^sh-g10-release:/);
    expect(ran).not.toContain("ci-wait:1");
  });

  it("reserves nothing and never updates the branch while it waits, though the base moved under the green head", async () => {
    const scene = widenedRun(baseMoved);

    await asked(scene);

    expect(steps(scene).filter((id) => /^(?:sh-order-reserve|sh-stale-green|update-branch|merge)\b/.test(id))).toEqual([]);
    expect(scene.fake.effects).toMatchObject({ updateBranch: 0, merge: 0 });
    answer(scene, "merge");
    await vi.waitFor(() => expect(steps(scene)).toContain("sh-stale-green:0"), WAIT);
  });

  it("takes no answer from a coordinator, and the hold stays", async () => {
    const scene = widenedRun();
    await asked(scene);

    expect(() => answer(scene, "merge", COORDINATOR)).toThrow();

    expect(held(scene)).toBe(true);
    expect(scene.approveMerge()?.status).toBe("pending");
  });

  it("ends the run on abandon with the hold still on and nothing merged", async () => {
    const scene = widenedRun();
    await asked(scene);

    answer(scene, "abandon");

    await vi.waitFor(() => expect(scene.host.runtime.status(scene.runId)?.completedAt).toBeTruthy(), WAIT);
    expect(held(scene)).toBe(true);
    expect(scene.fake.effects.merge).toBe(0);
  });
});

describe("the sweep over a widened gate", () => {
  it("keeps the same gate across a clean merge-up someone else pushed", async () => {
    const scene = widenedRun();
    await asked(scene);
    pushOutside(scene);

    expect(await sweep(scene, CLEAN)).toEqual([]);

    expect(scene.approveMerge()?.status).toBe("pending");
    expect(gateCount(scene)).toBe(1);
    expect(scene.store.get().vouchedLine(scene.runId, HEAD, "main")).toContain(MOVED);
  });

  it.each<[string, CarryResult]>([
    ["a fix push", { ...CLEAN, equal: false, headTree: fakeSha("fix-tree") }],
    ["a merge-up over a head nobody reviewed", { ...CLEAN, firstParent: fakeSha("unreviewed") }],
  ])("takes the gate back after %s, and the hold stays on", async (_case, probe) => {
    const scene = widenedRun();
    await asked(scene);
    pushOutside(scene);

    expect(await sweep(scene, probe)).toMatchObject([{ runId: scene.runId, why: `the pull request moved from head ${HEAD} to ${MOVED}` }]);

    expect(scene.approveMerge()?.status).toBe("cancelled");
    expect(held(scene)).toBe(true);
    expect(scene.fake.effects.merge).toBe(0);
  });

  it("takes the gate back once a seat lifts the hold at the head, and the PR merges", async () => {
    const scene = widenedRun();
    await asked(scene);
    scene.store.get().release(scene.runId, { actor: "seat", headSha: HEAD });

    expect(await sweep(scene, CLEAN)).toMatchObject([{ why: "the g10-adversary hold was lifted" }]);

    await vi.waitFor(() => expect(scene.fake.effects.merge).toBe(1), WAIT);
  });

  it("leaves a gate at an unmoved head alone", async () => {
    const scene = widenedRun();
    await asked(scene);

    expect(await sweep(scene, CLEAN)).toEqual([]);
  });
});
