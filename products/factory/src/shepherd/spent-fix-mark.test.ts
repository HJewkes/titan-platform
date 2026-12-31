import { fakeGitHub, fakeSha, githubPort } from "@titan-design/github";
import { describe, expect, it } from "vitest";
import { openDatabase, runMigrations } from "@titan-design/store-sqlite";
import { partialFake } from "@titan-design/test-kit";
import { eventsSince, shepherdEventMigration } from "./events.js";
import { FreezeStore, freezeCancelOnlyMigration, freezeFixPrMigration, freezeMigration } from "./freeze.js";
import type { EpisodeInput } from "./main-red.js";
import type { ShepherdDeps } from "./phases.js";
import { repoFreezeMigration } from "./repo-freeze.js";
import { clearSpentMark } from "./spent-fix-mark.js";

const REPO = "octo/widget";
const RED = fakeSha("mark-red");
const signal = new AbortController().signal;

/** Episode 1 has PR 1 marked as its fix; the red comes from PR 7's run. */
function markedRig() {
  const db = openDatabase(":memory:");
  runMigrations(db, [freezeMigration(6), freezeCancelOnlyMigration(12), shepherdEventMigration(16), freezeFixPrMigration(23), repoFreezeMigration(33)]);
  const fake = fakeGitHub();
  fake.addPr({ headSha: fakeSha("fix") });
  let clock = 0;
  const deps = partialFake<ShepherdDeps>({ port: githubPort(fake.wire), now: () => clock, sleep: async (ms) => void (clock += ms) });
  const freezes = new FreezeStore(db, () => clock);
  freezes.freeze(REPO, RED);
  freezes.markFixPr(REPO, 1, 1, "demo-seat");
  const input: EpisodeInput = { repo: REPO, pr: 7, mergeSha: RED, runId: "run-2", episode: 1 };
  const clear = (over: Partial<EpisodeInput> = {}) => clearSpentMark(deps, { freezes: () => freezes }, { ...input, ...over }, signal);
  return { db, fake, freezes, clear };
}

describe("sh-clear-fix-mark", () => {
  it("clears the mark of a fix PR that merged, and records it on that PR", async () => {
    const r = markedRig();
    Object.assign(r.fake.pr(1), { merged: true, state: "closed" });

    const result = await r.clear();

    expect(result).toMatchObject({ marked: null, thawed: false });
    expect(r.freezes.get(REPO)).toMatchObject({ fixPr: null, fixPrActor: null });
    expect(eventsSince(r.db).at(-1)).toMatchObject({ kind: "freeze", pr: 1, runId: "run-2", actor: "shepherd", reason: "fix PR #1 mark cleared: main is red again" });
  });

  it("keeps the mark of a fix PR that is still open, since it is the way out", async () => {
    const r = markedRig();

    expect(await r.clear()).toMatchObject({ marked: 1, thawed: false });
    expect(r.freezes.get(REPO)?.fixPr).toBe(1);
  });

  it("keeps the mark when GitHub never answers for the PR", async () => {
    const r = markedRig();
    r.fake.wire.getPr = async () => Promise.reject(new Error("down"));

    expect(await r.clear()).toMatchObject({ marked: 1, detail: expect.stringContaining("could not be read") });
  });

  it("keeps a new PR marked after a crash between the clear and its record", async () => {
    const r = markedRig();
    Object.assign(r.fake.pr(1), { merged: true, state: "closed" });
    await r.clear();
    const next = r.fake.addPr({ headSha: fakeSha("next-fix") }).number;
    r.freezes.markFixPr(REPO, 1, next, "demo-seat");

    expect(await r.clear()).toMatchObject({ marked: next });
    expect(r.freezes.get(REPO)?.fixPr).toBe(next);
  });

  it("writes nothing once the episode thawed", async () => {
    const r = markedRig();
    r.freezes.release(REPO, 1);

    expect(await r.clear()).toMatchObject({ thawed: true });
  });
});
