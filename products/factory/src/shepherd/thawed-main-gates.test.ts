import { fakeGitHub, fakeSha, githubPort } from "@titan-design/github";
import { openDatabase, runMigrations } from "@titan-design/store-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { openFactoryHost, type FactoryHost } from "../host.js";
import { H1, REPO, gateId } from "../test-support/land.js";
import { recordedGateWorkflow, waitingOnRecordedGate } from "../test-support/recorded-main-gate.js";
import { factoryRoutesFor } from "../workflows.js";
import { appendEvent, eventsSince, gateCancelKindMigration, reclassMarkMigration, shepherdEventMigration, widenEventKinds } from "./events.js";
import { freezeStoreRef } from "./freeze.js";
import type { FrozenGate } from "./recorded-main-gates.js";
import { resyncShepherd } from "./resync.js";
import { shepherdStoreRef } from "./store.js";

const RED_SHA = fakeSha("earlier-red");
const hosts: FactoryHost[] = [];
afterEach(() => hosts.splice(0).forEach((host) => host.close()));

/** An earlier build left PR 1's run waiting on `gate`, over a repo its red froze. */
async function waitingWorld(gate: FrozenGate) {
  const fake = fakeGitHub();
  fake.addPr({ headSha: H1 });
  let clock = 0;
  const store = shepherdStoreRef();
  const freeze = freezeStoreRef(() => clock);
  const routes = factoryRoutesFor({ port: githubPort(fake.wire), store, freeze, now: () => clock, sleep: async (ms, signal) => (signal.throwIfAborted(), void (clock += ms)) });
  const host = openFactoryHost({ dbPath: ":memory:", workflows: [recordedGateWorkflow(gate)], routes, gatePollMs: 5 });
  hosts.push(host);
  const runId = await waitingOnRecordedGate({ host, store }, gate);
  return { host, store, runId, services: routes.shepherd!, freezes: () => freeze.get() };
}

type World = Awaited<ReturnType<typeof waitingWorld>>;

const stepIds = (w: World, runId: string): string[] => Object.values(w.host.runtime.status(runId)!.stepResults).map((result) => result.stepId);
const gateCancels = (w: World, runId: string) => w.store.get().eventsOf(runId).filter((event) => event.kind === "gate-cancel");

describe("a main gate on a merged PR once its freeze episode thawed", () => {
  it.each(["main-red-again", "main-frozen"] as const)("cancels the %s gate with a gate-cancel event, and the run cleans up without thawing", async (gate) => {
    const w = await waitingWorld(gate);
    const { runId } = w;
    w.freezes().release(REPO, w.freezes().get(REPO)!.episode, "owner");

    const report = await resyncShepherd(w.host, w.services);

    expect(w.host.gates.get(gateId(runId, gate))?.status).toBe("cancelled");
    await w.host.runtime.wait(runId);
    expect(report.closedMainGates).toEqual([{ runId, gateId: gateId(runId, gate), episode: 1 }]);
    expect(w.host.runtime.status(runId)!.status).toBe("completed");
    expect(stepIds(w, runId)).toContain("sh-cleanup");
    expect(stepIds(w, runId)).not.toContain("sh-thaw");
    expect(gateCancels(w, runId)).toEqual([expect.objectContaining({ runId, pr: 1, reason: expect.stringContaining(`${gate} gate`) })]);
  });

  it("cancels an earlier episode's main-frozen gate once a later red froze the repo again, and leaves the new freeze", async () => {
    const w = await waitingWorld("main-frozen");
    const { runId } = w;
    const freezes = w.freezes();
    freezes.unfreeze(REPO, fakeSha("hand-fix"));
    freezes.freeze(REPO, RED_SHA);

    await resyncShepherd(w.host, w.services);

    expect(w.host.gates.get(gateId(runId, "main-frozen"))?.status).toBe("cancelled");
    await w.host.runtime.wait(runId);
    expect(freezes.get(REPO)).toMatchObject({ episode: 2, redSha: RED_SHA });
  });

  it("keeps the gate while the episode it asked about is still frozen", async () => {
    const w = await waitingWorld("main-frozen");
    const { runId } = w;

    const report = await resyncShepherd(w.host, w.services);

    expect(w.host.gates.get(gateId(runId, "main-frozen"))?.status).toBe("pending");
    expect(report.closedMainGates).toEqual([]);
    expect(gateCancels(w, runId)).toEqual([]);
  });

  it("a dry run lists the gate it would cancel and cancels nothing", async () => {
    const w = await waitingWorld("main-frozen");
    const { runId } = w;
    w.freezes().release(REPO, 1, "owner");

    const report = await resyncShepherd(w.host, w.services, { dryRun: true });

    expect(report.closedMainGates).toEqual([{ runId, gateId: gateId(runId, "main-frozen"), episode: 1 }]);
    expect(w.host.gates.get(gateId(runId, "main-frozen"))?.status).toBe("pending");
    expect(gateCancels(w, runId)).toEqual([]);
  });
});

describe("a main gate cancelled for another reason", () => {
  it("still fails the run, and records no gate-cancel event", async () => {
    const w = await waitingWorld("main-frozen");
    const { runId } = w;

    w.host.gates.cancel(gateId(runId, "main-frozen"), "abandoned by hand");
    await w.host.runtime.wait(runId).catch(() => undefined);

    expect(w.host.runtime.status(runId)!.status).toBe("failed");
    expect(stepIds(w, runId)).not.toContain("sh-cleanup");
    expect(gateCancels(w, runId)).toEqual([]);
  });
});

describe("gateCancelKindMigration", () => {
  it("keeps every earlier event row and takes the gate-cancel kind", () => {
    const db = openDatabase(":memory:");
    runMigrations(db, [shepherdEventMigration(16), reclassMarkMigration(25), { version: 31, name: "repair-stop kinds", up: widenEventKinds }]);
    appendEvent(db, { repo: REPO, kind: "repair-go", at: "2026-01-01T00:00:00.000Z" });

    runMigrations(db, [gateCancelKindMigration(39)]);
    appendEvent(db, { runId: "run-1", repo: REPO, pr: 1, kind: "gate-cancel", reason: "thawed: test", at: "2026-01-02T00:00:00.000Z" });

    expect(eventsSince(db).map((event) => event.kind)).toEqual(["repair-go", "gate-cancel"]);
    db.close();
  });
});
