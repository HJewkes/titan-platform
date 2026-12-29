import { hostCarryPorts } from "./carry-cache-adapter.js";
import { fakeGitHub, fakeSha, githubPort } from "@titan-design/github";
import { openDatabase, runMigrations } from "@titan-design/store-sqlite";
import { describe, expect, it } from "vitest";
import { shepherdEventMigration } from "./events.js";
import { FreezeStore, freezeCancelOnlyMigration, freezeFixPrMigration, freezeMigration } from "./freeze.js";
import { FixTaskRefused, fileFixTask, mainRedKey, type EpisodeInput, type FixTaskFields, type FixTasks, type MainRedWiring } from "./main-red.js";
import type { ShepherdDeps } from "./phases.js";
import { OWNER_GATE_POLICY } from "./policy.js";
import { repoFreezeMigration } from "./repo-freeze.js";
import { lineageMigration, shepherdMigration, shepherdStoreRef, sliceMigration } from "./store.js";

const REPO = "octo/widget";
const RED = fakeSha("red");
const LATER = fakeSha("later");
const red: EpisodeInput = { repo: REPO, pr: 1, mergeSha: RED, runId: "run-1", episode: 1 };
const signal = new AbortController().signal;

/** Run 1 is registered in the demo initiative; active-work finds a task by its initiative and tag, as the daemon does. */
function rig() {
  const db = openDatabase(":memory:");
  runMigrations(db, [shepherdMigration(4), lineageMigration(5), freezeMigration(6), sliceMigration(8), freezeCancelOnlyMigration(12), shepherdEventMigration(16), freezeFixPrMigration(23), repoFreezeMigration(33)]);
  const store = shepherdStoreRef();
  store.bind(db);
  store.get().register({ repo: REPO, pr: 1, runId: "run-1", task: "demo/TP-1", implementer: "impl-a", policy: OWNER_GATE_POLICY });
  let clock = 0;
  const deps: ShepherdDeps = { gitCache: hostCarryPorts, port: githubPort(fakeGitHub().wire), store, now: () => clock, sleep: async (ms) => void (clock += ms), agentChatBin: "agent-chat" };
  const freezes = new FreezeStore(db, () => clock);
  const added: { initiative: string; fields: FixTaskFields }[] = [];
  const tasks: FixTasks = {
    findByTag: async (initiative, tag) => {
      const index = added.findIndex((entry) => entry.initiative === initiative && entry.fields.tags.includes(tag));
      return index === -1 ? undefined : `FX-${index + 1}`;
    },
    add: async (initiative, fields) => `FX-${added.push({ initiative, fields })}`,
  };
  const wiring: MainRedWiring = { freezes: () => freezes, tasks };
  return { deps, freezes, added, wiring };
}

describe("the fix task of each red sha", () => {
  it("files a second task for a later red sha in the episode, and leaves the episode's own fix task in place", async () => {
    const r = rig();
    r.freezes.freeze(REPO, RED);
    await fileFixTask(r.deps, r.wiring, red, signal);
    r.freezes.freeze(REPO, LATER);

    const second = await fileFixTask(r.deps, r.wiring, { ...red, mergeSha: LATER }, signal);

    expect(second).toMatchObject({ task: "demo/FX-1", redTask: "demo/FX-2" });
    expect(r.added.map(({ fields }) => fields.tags)).toEqual([expect.arrayContaining([mainRedKey(REPO, RED)]), expect.arrayContaining([mainRedKey(REPO, LATER)])]);
    expect(r.freezes.get(REPO)?.fixTask).toBe("demo/FX-1");
  });

  it("files no second task for a red sha another run already filed, though that run's own task is in another initiative", async () => {
    const r = rig();
    r.freezes.freeze(REPO, RED);
    await fileFixTask(r.deps, r.wiring, red, signal);
    r.freezes.freeze(REPO, LATER);
    await fileFixTask(r.deps, r.wiring, { ...red, mergeSha: LATER }, signal);
    r.deps.store.get().register({ repo: REPO, pr: 2, runId: "run-2", task: "other/TP-2", implementer: "impl-b", policy: OWNER_GATE_POLICY });

    const again = await fileFixTask(r.deps, r.wiring, { ...red, pr: 2, runId: "run-2", mergeSha: LATER }, signal);

    expect(again.redTask).toBe("demo/FX-2");
    expect(r.added).toHaveLength(2);
  });

  it("keeps the episode's fix task when active-work refuses the task of a later red", async () => {
    const r = rig();
    r.freezes.freeze(REPO, RED);
    await fileFixTask(r.deps, r.wiring, red, signal);
    r.freezes.freeze(REPO, LATER);
    const refusing: FixTasks = { ...r.wiring.tasks!, add: async () => Promise.reject(new FixTaskRefused("bad value")) };

    const result = await fileFixTask(r.deps, { ...r.wiring, tasks: refusing }, { ...red, mergeSha: LATER }, signal);

    expect(result).toMatchObject({ task: "demo/FX-1", redTask: null, thawed: false, detail: expect.stringContaining("did not take the fix task") });
  });
});
