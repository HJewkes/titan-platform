import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeGitHub, fakeSha, githubPort, successRun } from "@titan-design/github";
import { openDatabase } from "@titan-design/store-sqlite";
import { DEFAULT_RUN_TABLE, WorkflowRunStore } from "@titan-design/workflow";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openFactoryHost, type FactoryHost } from "../host.js";
import { H1, REPO } from "../test-support/land.js";
import { factoryRoutesFor } from "../workflows.js";
import { sleep } from "../workflows/land.js";
import type { ShepherdPhases } from "./phases.js";
import type { EffectivePolicy } from "./policy-schema.js";
import type { ExitNoticePorts } from "./ports.js";
import { shepherdPrWorkflow } from "./pr.js";
import { shepherdStoreRef } from "./store.js";

const AUTO: EffectivePolicy = { merge: "auto", mergeMethod: "squash", fixer: true, seat: "repo-seat" };
const hosts: FactoryHost[] = [];
const dirs: string[] = [];
afterEach(() => {
  hosts.splice(0).forEach((host) => host.close());
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

/** A dirty PR whose conflict wake no agent takes, over a file-backed journal that a second host can replay. */
function untakenWorld() {
  const fake = fakeGitHub({ baseSha: fakeSha("base") });
  fake.onGetPr = (pr) => fake.setRuns(pr.headSha, [successRun("validate", 1), successRun("dag-check", 2)]);
  fake.addPr({ headSha: H1, mergeableState: "dirty" });
  const phases: ShepherdPhases = {
    wake: async () => ({ kind: "unhandled", reason: "the wake was refused: DispatchError" }),
    review: async () => ({ kind: "none", cause: "no-verdict" }),
  };
  const dir = mkdtempSync(join(tmpdir(), "factory-conflict-replay-"));
  dirs.push(dir);
  const dbPath = join(dir, "factory.sqlite3");
  const open = (exitNotice?: ExitNoticePorts) => {
    const store = shepherdStoreRef();
    let clock = 0;
    const routes = factoryRoutesFor({ port: githubPort(fake.wire), store, now: () => clock, sleep: async (ms, signal) => ((clock += ms), sleep(1, signal)), ...(exitNotice && { exitNotice }), park: async () => ({ lines: [] }) });
    const host = openFactoryHost({ dbPath, workflows: [shepherdPrWorkflow(phases)], routes, gatePollMs: 5 });
    hosts.push(host);
    return { host, store };
  };
  return { dbPath, open };
}

/** Puts a finished run back in flight without its seat notice: the journal code older than TP-3724 left between its stop and its end. */
function rewindToPreSeatNotice(dbPath: string, runId: string): void {
  const db = openDatabase(dbPath);
  const runs = new WorkflowRunStore(db);
  const run = runs.get(runId)!;
  const stepResults = Object.fromEntries(Object.entries(run.stepResults).filter(([, row]) => row.stepId !== "sh-seat-notice"));
  db.prepare(`DELETE FROM ${DEFAULT_RUN_TABLE} WHERE id = ?`).run(runId);
  runs.create({ ...run, stepResults, status: "running", completedAt: null });
  db.close();
}

const stoppedRow = (host: FactoryHost, runId: string) => Object.values(host.runtime.status(runId)!.stepResults).find((row) => row.stepId === "sh-stopped");

describe("TP-3724: a record made before the seat was told", () => {
  it("replays an untaken conflict wake to the same stop, with no seat notice", async () => {
    const world = untakenWorld();
    const first = world.open();
    const runId = first.host.runtime.start("shepherd-pr", { repo: REPO, pr: "1", policy: JSON.stringify(AUTO) });
    first.store.get().register({ repo: REPO, pr: 1, runId, task: "demo/1", implementer: "impl-a", policy: AUTO });
    await first.host.runtime.wait(runId);
    const recorded = stoppedRow(first.host, runId);
    first.host.close();
    rewindToPreSeatNotice(world.dbPath, runId);

    const sent: string[] = [];
    const second = world.open({ seatFor: () => "repo-seat", hubSeat: () => "hub-seat", lastReport: async () => undefined, send: async (seat) => void sent.push(seat) });
    await second.host.runtime.hydrate();
    await vi.waitFor(() => expect(second.host.runtime.status(runId)?.status).not.toBe("running"));

    expect(second.host.runtime.status(runId)?.status).toBe("completed");
    expect(recorded?.data).toMatchObject({ result: { kind: "stopped", reason: "not-mergeable", headSha: H1 } });
    expect(stoppedRow(second.host, runId)).toEqual(recorded);
    expect(Object.values(second.host.runtime.status(runId)!.stepResults).filter((row) => row.stepId === "sh-seat-notice")).toEqual([]);
    expect(sent).toEqual([]);
  });
});
