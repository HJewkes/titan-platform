import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "@titan-design/daemon";
import { fakeGitHub, fakeSha, githubPort, successRun, type GitHubPort } from "@titan-design/github";
import { openDatabase, runMigrations } from "@titan-design/store-sqlite";
import { partialFake } from "@titan-design/test-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shepherdEventMigration } from "./events.js";
import { FREEZE_RECHECK_MS, FreezeStore, freezeCancelOnlyMigration, freezeFixPrMigration, freezeMigration, freezeStoreRef } from "./freeze.js";
import { sweepFreezes } from "./freeze-sweep.js";
import { openMainWatch } from "./main-watch.js";
import { repoFreezeMigration } from "./repo-freeze.js";
import type { ShepherdServices } from "./services.js";

const RED = fakeSha("red");
const NEWER = fakeSha("newer");
const A = "octo/a";
const B = "octo/b";
const MIGRATIONS = [freezeMigration(6), freezeCancelOnlyMigration(12), shepherdEventMigration(16), freezeFixPrMigration(23), repoFreezeMigration(33)];

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function rig(head: string) {
  const db = openDatabase(":memory:");
  runMigrations(db, MIGRATIONS);
  const freezes = new FreezeStore(db);
  const fake = fakeGitHub();
  fake.refs.set("main", head);
  return { db, fake, freezes, port: githubPort(fake.wire) };
}

const green = (sha: string) => ["validate", "dag-check"].map((name, id) => successRun(name, id + 1, undefined, undefined, undefined, sha));

describe("freeze sweep", () => {
  it("thaws on a green newer main sha", async () => {
    const r = rig(NEWER);
    r.freezes.freeze(A, RED);
    r.fake.setRuns(NEWER, green(NEWER));

    const notes = await sweepFreezes(r.port, r.freezes, 0);

    expect(r.freezes.isFrozen(A)).toBe(false);
    expect(notes).toEqual([{ repo: A, outcome: "thawed", detail: `main is green at ${NEWER}` }]);
  });

  it("stays frozen on a green red sha", async () => {
    const r = rig(RED);
    r.freezes.freeze(A, RED);
    r.fake.setRuns(RED, green(RED));

    const notes = await sweepFreezes(r.port, r.freezes, 0);

    expect(r.freezes.isFrozen(A)).toBe(true);
    expect(notes).toEqual([]);
  });

  it("stays frozen on a newer head with a failed check", async () => {
    const r = rig(NEWER);
    r.freezes.freeze(A, RED);
    r.fake.setRuns(NEWER, [successRun("validate", 1, undefined, "failure"), successRun("dag-check", 2)]);

    const notes = await sweepFreezes(r.port, r.freezes, 0);

    expect(r.freezes.isFrozen(A)).toBe(true);
    expect(notes).toEqual([]);
  });

  it("stays frozen on a newer head with an unfinished check", async () => {
    const r = rig(NEWER);
    r.freezes.freeze(A, RED);
    r.fake.setRuns(NEWER, [{ ...successRun("validate", 1), status: "in_progress", conclusion: null, completedAt: null }, successRun("dag-check", 2)]);

    const notes = await sweepFreezes(r.port, r.freezes, 0);

    expect(r.freezes.isFrozen(A)).toBe(true);
    expect(notes).toEqual([]);
  });

  it("thaws a cancel-only red at its own sha", async () => {
    const r = rig(RED);
    r.freezes.freeze(A, RED, true);
    r.fake.setRuns(RED, green(RED));

    await sweepFreezes(r.port, r.freezes, 0);

    expect(r.freezes.isFrozen(A)).toBe(false);
  });

  it("two ticks within 5 min read main once", async () => {
    const r = rig(RED);
    r.freezes.freeze(A, RED);
    const headReads = () => r.fake.calls.filter((call) => call === "getRef").length;

    await sweepFreezes(r.port, r.freezes, 0);
    await sweepFreezes(r.port, r.freezes, FREEZE_RECHECK_MS - 1);

    expect(headReads()).toBe(1);
    await sweepFreezes(r.port, r.freezes, FREEZE_RECHECK_MS);
    expect(headReads()).toBe(2);
  });

  it("one unreadable repo does not stop the others", async () => {
    const r = rig(NEWER);
    r.freezes.freeze(A, RED);
    r.freezes.freeze(B, RED);
    r.fake.setRuns(NEWER, green(NEWER));
    const port: GitHubPort = { ...r.port, getHeadSha: (repo, branch) => (repo === A ? Promise.reject(new Error("boom")) : r.port.getHeadSha(repo, branch)) };

    const notes = await sweepFreezes(port, r.freezes, 0);

    expect(r.freezes.isFrozen(A)).toBe(true);
    expect(r.freezes.isFrozen(B)).toBe(false);
    expect(notes).toContainEqual({ repo: A, outcome: "error", detail: "Error" });
  });

  it("keeps the freeze when a newer red lands while main is being read", async () => {
    const r = rig(NEWER);
    r.freezes.freeze(A, RED);
    r.fake.setRuns(NEWER, green(NEWER));
    const port: GitHubPort = {
      ...r.port,
      getHeadSha: async (repo, branch) => {
        const head = await r.port.getHeadSha(repo, branch);
        r.freezes.freeze(A, fakeSha("later-red"));
        return head;
      },
    };

    await sweepFreezes(port, r.freezes, 0);

    expect(r.freezes.isFrozen(A)).toBe(true);
  });

  it("the main watch tick thaws a repo no seat watches", async () => {
    const r = rig(NEWER);
    r.fake.setRuns(NEWER, green(NEWER));
    const freeze = freezeStoreRef();
    freeze.bind(r.db);
    freeze.get().freeze(A, RED);
    const dir = mkdtempSync(join(tmpdir(), "freeze-sweep-"));
    dirs.push(dir);
    const log = partialFake<Logger>({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
    const services = partialFake<ShepherdServices>({ port: r.port, freeze, seats: () => ({ seats: [], denied: [] }) });
    const watch = openMainWatch(services, { hubSeat: () => undefined, send: async () => undefined }, dir, log, freeze);

    await watch.tick();
    watch.close();

    expect(freeze.get().isFrozen(A)).toBe(false);
  });
});
