import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeSha } from "@titan-design/github";
import type { OwnerItemDeposit } from "@titan-design/owner-queue";
import { readSpool, writeDeposit } from "@titan-design/owner-queue/spool";
import type { StepRoute } from "@titan-design/workflow";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineWorkflow, dispatchStepIds } from "../definition.js";
import { openFactoryHost, type FactoryHost } from "../host.js";
import { REPO, gateId, gateOpened } from "../test-support/land.js";
import { shepherdFixture } from "../test-support/shepherd.js";
import { OWNER_GATE_POLICY } from "./policy.js";
import type { EffectivePolicy } from "./policy-schema.js";
import { publishWait } from "./release-publish-wait.js";
import { VERSION_PACKAGES_BRANCH, type PackageRegistry } from "./release.js";
import { watchRow } from "./view.js";

const hosts: FactoryHost[] = [];
const dirs: string[] = [];
afterEach(() => {
  hosts.splice(0).forEach((host) => host.close());
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

const BASE = fakeSha("release-base");
const FIRST = fakeSha("release-first");
const SECOND = fakeSha("release-second");
const WAIT = "sh-release-publish-wait";
const RELEASE_POLICY: EffectivePolicy = { ...OWNER_GATE_POLICY, merge: "auto", seat: "trusted-seat", release: "grant" };
const NAMES = ["@demo/gadget", "@demo/widget"];

type Answer = Awaited<ReturnType<PackageRegistry>> | "unreadable";

/** A release of two public packages; `npm` holds what the registry answers for each, and starts with both missing. */
function releaseRun(policy: EffectivePolicy = RELEASE_POLICY) {
  const inbox = mkdtempSync(join(tmpdir(), "release-publish-wait-"));
  dirs.push(inbox);
  const npm = new Map<string, Answer>(NAMES.map((name) => [name, "missing"]));
  let reads = 0;
  const registry: PackageRegistry = async (name) => {
    reads += 1;
    const answer = npm.get(name) ?? "missing";
    if (answer === "unreadable") throw new Error("registry.npmjs.org answered 503");
    return answer;
  };
  const filed: OwnerItemDeposit[] = [];
  const tellOwner = async (deposit: OwnerItemDeposit) => (filed.push(deposit), void (await writeDeposit(inbox, deposit)));
  const { fake, routes, workflows } = shepherdFixture({ registry, tellOwner });
  const host = openFactoryHost({ dbPath: ":memory:", workflows, routes, gatePollMs: 5 });
  hosts.push(host);
  const paths = NAMES.map((name) => `packages/${name.split("/")[1]}/package.json`);
  const versionAt = (head: string, version: string) => {
    fake.compares.set(`main...${head}`, { mergeBaseSha: BASE, files: [] });
    NAMES.forEach((name, index) => fake.files.set(`${head}:${paths[index]}`, { content: JSON.stringify({ name, version }), blobSha: `${name}-${version}` }));
  };
  versionAt(BASE, "1.0.0");
  versionAt(FIRST, "1.1.0");
  const pr = fake.addPr({ headSha: FIRST, headRef: VERSION_PACKAGES_BRANCH, headRepo: REPO }).number;
  fake.prFiles.set(pr, paths.map((path) => ({ path, status: "modified" })));
  const runId = host.runtime.start("shepherd-pr", { repo: REPO, pr: String(pr), branch: VERSION_PACKAGES_BRANCH, policy: JSON.stringify(policy) });
  const store = routes.shepherd!.store.get();
  store.register({ repo: REPO, pr, branch: VERSION_PACKAGES_BRANCH, runId, task: "demo/version-packages", implementer: "changesets", policy });
  const run = () => host.runtime.status(runId)!;
  const stepIds = () => Object.values(run().stepResults).map((result) => result.stepId);
  const holding = () => vi.waitFor(() => expect(run().currentStep).toBe(WAIT), { timeout: 5_000 });
  const landed = () => vi.waitFor(() => expect(stepIds()).toContain("sh-landed"), { timeout: 5_000 });
  /** Waits until the registry was read again after now, so a poll has seen what `npm` holds. */
  const polled = async () => {
    const from = reads;
    await vi.waitFor(() => expect(reads).toBeGreaterThan(from + 2 * NAMES.length), { timeout: 5_000 });
  };
  const publish = (answer: Answer, names = NAMES) => names.forEach((name) => npm.set(name, answer));
  const open = async () => (await readSpool(inbox)).items;
  return { fake, host, store, pr, runId, run, stepIds, holding, landed, polled, publish, open, filed, versionAt };
}

type Release = ReturnType<typeof releaseRun>;

const gatesOf = (w: Release) => w.host.pendingGates().filter((pending) => pending.runId === w.runId);

describe("a release blocked only by npm (TP-6962)", () => {
  it("a preflight-blocked release opens no approve-merge gate and holds the run as waiting-on-publish", async () => {
    const w = releaseRun();

    await w.holding();
    await w.polled();

    expect(gatesOf(w)).toEqual([]);
    expect(w.host.gates.get(gateId(w.runId, "approve-merge"))).toBeUndefined();
    expect(w.run().status).toBe("running");
    expect(w.fake.effects.merge).toBe(0);
    expect(w.store.byRun(w.runId)?.releaseReady).toBeNull();
    expect(watchRow({ registration: w.store.byRun(w.runId)!, run: w.run() })).toMatchObject({ phase: "awaiting-approval", nextAction: expect.stringMatching(/^waiting-on-publish: @demo\/gadget is not on registry\.npmjs\.org yet/) });
  });

  it("one owner deposit per missing package, deduped by package name across head moves", async () => {
    const w = releaseRun();
    await vi.waitFor(async () => expect(await w.open()).toHaveLength(2));

    w.versionAt(SECOND, "1.2.0");
    w.fake.pushHead(w.pr, SECOND);
    await vi.waitFor(() => expect(w.filed.length).toBeGreaterThanOrEqual(4), { timeout: 5_000 });
    const items = await w.open();

    expect(items.map((item) => item.summary).sort()).toEqual(NAMES.map((name) => `Publish ${name} to npm by hand and save its trusted publisher`));
    expect(items.every((item) => item.kind === "do" && item.door === "one-way" && item.op === undefined)).toBe(true);
  });

  it("a head move re-checks preflight and raises no new deposit for the same package", async () => {
    const w = releaseRun();
    await vi.waitFor(async () => expect(await w.open()).toHaveLength(2));
    const before = (await w.open()).map((item) => item.id).sort();

    w.versionAt(SECOND, "1.2.0");
    w.fake.pushHead(w.pr, SECOND);
    await vi.waitFor(() => expect(w.stepIds()).toContain(`sh-release-preflight:${SECOND}`), { timeout: 5_000 });
    await w.holding();
    await w.polled();

    expect((await w.open()).map((item) => item.id).sort()).toEqual(before);
    expect(gatesOf(w)).toEqual([]);
  });

  it("the run lands on its own once every package reads as published and trusted", async () => {
    const w = releaseRun();
    await w.holding();
    w.publish("trusted", ["@demo/widget"]);
    await w.polled();
    const onePublished = { step: w.run().currentStep, merges: w.fake.effects.merge };
    w.publish("untrusted", ["@demo/gadget"]);
    await w.polled();
    const oneUntrusted = { step: w.run().currentStep, merges: w.fake.effects.merge };

    w.publish("trusted");
    await w.landed();

    expect([onePublished, oneUntrusted]).toEqual([{ step: WAIT, merges: 0 }, { step: WAIT, merges: 0 }]);
    expect(w.fake.effects.merge).toBe(1);
    expect(w.stepIds().filter((id) => id === `sh-release-preflight:${FIRST}`)).toHaveLength(2);
    expect(w.host.gates.get(gateId(w.runId, "approve-merge"))).toBeUndefined();
  });

  it("an unreadable registry read holds (fails closed) and raises no deposit", async () => {
    const w = releaseRun();
    w.publish("trusted", ["@demo/gadget"]);
    w.publish("unreadable", ["@demo/widget"]);

    await w.holding();
    await w.polled();
    const whileUnreadable = { status: w.run().status, merges: w.fake.effects.merge, gates: gatesOf(w), items: await w.open() };
    w.publish("trusted");
    await w.landed();

    expect(whileUnreadable).toEqual({ status: "running", merges: 0, gates: [], items: [] });
    expect(w.fake.effects.merge).toBe(1);
  });

  it("raises no deposit for a missing package while another package cannot be read", async () => {
    const w = releaseRun();
    w.publish("unreadable", ["@demo/widget"]);

    await w.holding();
    await w.polled();

    expect(await w.open()).toEqual([]);
    expect(w.run().currentStep).toBe(WAIT);
  });

  it("ends as merged when the owner merges the held release", async () => {
    const w = releaseRun();
    await w.holding();

    Object.assign(w.fake.pr(w.pr), { state: "closed", merged: true, mergeSha: fakeSha("by-hand") });
    await w.landed();

    expect(w.fake.effects.merge).toBe(0);
    expect(w.host.gates.get(gateId(w.runId, "approve-merge"))).toBeUndefined();
  });

  it("asks the owner under an owner-gate seat only after the publish hold ends", async () => {
    const w = releaseRun(OWNER_GATE_POLICY);
    await w.holding();
    const whileHeld = gatesOf(w);

    w.publish("trusted");
    await gateOpened(w.host, gateId(w.runId, "approve-merge"), 10_000);

    expect(whileHeld).toEqual([]);
    expect(w.host.gates.get(gateId(w.runId, "approve-merge"))?.prompt).toContain("Policy shepherd-release/owner-gate:");
  });

  it("still asks the owner when the release also changes a file a release does not write", async () => {
    const w = releaseRun();
    w.fake.prFiles.set(w.pr, [...w.fake.prFiles.get(w.pr)!, { path: "packages/widget/src/index.ts", status: "modified" }]);

    await gateOpened(w.host, gateId(w.runId, "approve-merge"), 10_000);

    expect(w.stepIds()).not.toContain(WAIT);
    expect(await w.open()).toEqual([]);
  });
});

describe("publishWait on a replayed run", () => {
  it("skips the wait and keeps the pending gate of a run an earlier build paused on the owner", async () => {
    const dir = mkdtempSync(join(tmpdir(), "release-publish-replay-"));
    dirs.push(dir);
    const brief = { summary: "A release npm blocks", evidenceRef: `https://github.com/${REPO}/pull/1` };
    const waits: unknown[] = [];
    const workflow = (holds: boolean) => defineWorkflow({
      name: "shepherd-pr",
      steps: [{ id: "sh-release-preflight", kind: "dispatch" }, { id: "sh-observe", kind: "dispatch" }, { id: WAIT, kind: "dispatch" }, { id: "approve-merge", kind: "assisted" }],
      run: async (ctx) => {
        await ctx.dispatch("sh-release-preflight", "preflight");
        if (holds) waits.push(await publishWait(ctx, { repo: REPO, pr: 1, head: FIRST, packages: NAMES }));
        await ctx.dispatch("sh-observe", "observe");
        await ctx.assisted("approve-merge", "Merge?", { brief });
      },
    });
    const open = (holds: boolean) => {
      const built = workflow(holds);
      const routes: StepRoute[] = dispatchStepIds(built).map((match) => ({ match, onRestart: "repeat", runner: { run: () => Promise.resolve({ ok: true, output: "done" }) } }));
      return openFactoryHost({ dbPath: join(dir, "factory.db"), workflows: [built], routes, gatePollMs: 5 });
    };
    const earlier = open(false);
    const runId = earlier.runtime.start("shepherd-pr");
    await gateOpened(earlier, gateId(runId, "approve-merge"));
    earlier.close();
    const later = open(true);
    hosts.push(later);

    await later.adopt();
    await vi.waitFor(() => expect(waits).toHaveLength(1), { timeout: 5_000 });

    expect(waits).toEqual([undefined]);
    expect(later.gates.get(gateId(runId, "approve-merge"))?.status).toBe("pending");
    expect(later.runtime.status(runId)?.status).toBe("paused");
  });
});
