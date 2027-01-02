import { fakeGitHub, fakeSha, githubPort, successRun, type CheckRun, type FakeGitHub } from "@titan-design/github";
import { describe, expect, it } from "vitest";
import { prSnapshot } from "./pr-snapshot.js";

const REPO = "o/r";
const OPEN = 50;
const headOf = (number: number): string => fakeSha(`head${number}`);
const pending = (): CheckRun => ({ ...successRun("validate", 1), status: "in_progress", conclusion: null });
const settled = (runs: readonly CheckRun[]): boolean => runs.every((run) => run.status === "completed");

/** 50 open PRs with a waiting run on each, all read once; `poll` is one round of every run's ci-wait read, and answers the calls it cost. */
async function waiting() {
  const fake = fakeGitHub();
  const numbers = Array.from({ length: OPEN }, (_, i) => fake.addPr({ headSha: headOf(i + 1) }).number);
  for (const number of numbers) fake.setRuns(headOf(number), [pending()]);
  const port = githubPort(fake.wire);
  const snapshot = prSnapshot(port, { now: () => 0 });
  const read = async (number: number) => {
    const pr = await snapshot.getPr(REPO, number);
    return { pr, runs: await snapshot.checkRuns(REPO, pr.headSha, settled) };
  };
  const poll = async (runs: readonly number[] = numbers): Promise<Record<string, number>> => {
    const from = fake.calls.length;
    await Promise.all(runs.map(read));
    const made: Record<string, number> = {};
    for (const call of fake.calls.slice(from)) made[call] = (made[call] ?? 0) + 1;
    return made;
  };
  await poll();
  return { fake, port, snapshot, numbers, read, poll };
}

function land(fake: FakeGitHub, number: number): void {
  Object.assign(fake.pr(number), { state: "closed", merged: true });
}

describe("what one write costs 50 waiting runs", () => {
  it("re-reads only the written PR when one of 50 is pushed to", async () => {
    const { fake, snapshot, poll } = await waiting();
    fake.pushHead(7, fakeSha("pushed"));
    snapshot.invalidate(REPO, 7);

    expect(await poll()).toEqual({ revalidateOpenPrs: 1, getPr: 1, listCheckRuns: 1, listCommitStatuses: 1 });
  });

  it("re-reads each other PR once and no head's checks after one of 50 merges", async () => {
    const { fake, snapshot, numbers, poll } = await waiting();
    land(fake, 7);
    snapshot.invalidate(REPO, 7);
    const rest = numbers.filter((number) => number !== 7);

    expect(await poll(rest)).toEqual({ revalidateOpenPrs: 1, getPr: OPEN - 1 });
    expect(await poll(rest)).toEqual({});
  });
});

describe("a write to one PR hides nothing", () => {
  it("shows every other PR behind after the merge that moved its base", async () => {
    const { fake, snapshot, read } = await waiting();
    land(fake, 7);
    fake.pr(8).behind = true;
    snapshot.invalidate(REPO, 7);

    expect((await read(8)).pr.behind).toBe(true);
  });

  it("shows another PR's moved head on the next read", async () => {
    const { fake, snapshot, read } = await waiting();
    fake.pushHead(8, fakeSha("moved"));
    snapshot.invalidate(REPO, 7);

    expect((await read(8)).pr.headSha).toBe(fakeSha("moved"));
  });

  it.each([
    ["base", { baseRef: "release" }],
    ["draft state", { draft: true }],
    ["auto-merge", { autoMerge: true }],
  ])("shows another PR's changed %s on the next read", async (_field, change) => {
    const { fake, snapshot, read } = await waiting();
    Object.assign(fake.pr(8), change);
    snapshot.invalidate(REPO, 7);

    expect((await read(8)).pr).toMatchObject(change);
  });

  it("shows a stacked PR behind after a push to its parent, and reads no unrelated PR again", async () => {
    const { fake, snapshot, read, poll } = await waiting();
    fake.pr(7).headRepo = REPO;
    fake.pr(8).baseRef = fake.pr(7).headRef;
    snapshot.invalidate(REPO);
    await poll();
    fake.pushHead(7, fakeSha("pushed"));
    fake.pr(8).behind = true;
    snapshot.invalidate(REPO, 7);

    expect(await poll()).toMatchObject({ getPr: 2 });
    expect((await read(8)).pr.behind).toBe(true);
  });

  it("reads the written PR's checks again after a re-run at the same head", async () => {
    const { fake, snapshot, read } = await waiting();
    fake.setRuns(headOf(7), [successRun("validate", 2)]);
    snapshot.invalidate(REPO, 7);

    expect((await read(7)).runs.map((run) => run.status)).toEqual(["completed"]);
  });

  it("reads checks again at a head the open list does not show yet", async () => {
    const { fake, snapshot } = await waiting();
    const pushed = fakeSha("ahead of the list");
    fake.setRuns(pushed, [pending()]);
    await snapshot.checkRuns(REPO, pushed, settled);
    fake.setRuns(pushed, [successRun("validate", 2)]);
    snapshot.invalidate(REPO, 7);

    expect((await snapshot.checkRuns(REPO, pushed, settled)).map((run) => run.status)).toEqual(["completed"]);
  });

  it("does not keep a PR read that the write overtook", async () => {
    const { fake, port } = await waiting();
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const started = { read: (): void => undefined };
    const reading = new Promise<void>((resolve) => (started.read = resolve));
    const slow = { ...port, getPr: async (repo: string, number: number) => {
      const pr = { ...(await port.getPr(repo, number)) };
      started.read();
      await held;
      return pr;
    } };
    const snapshot = prSnapshot(slow, { now: () => 0 });

    const inFlight = snapshot.getPr(REPO, 7);
    await reading;
    fake.pr(7).behind = true;
    snapshot.invalidate(REPO, 7);
    release();
    await inFlight;

    expect((await snapshot.getPr(REPO, 7)).behind).toBe(true);
  });
});
