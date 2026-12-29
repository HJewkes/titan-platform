import { FakeHttpError, fakeGitHub, fakeSha, githubPort, successRun, type FakeGitHub } from "@titan-design/github";
import type { RoutedStepInput } from "@titan-design/workflow";
import { describe, expect, it } from "vitest";
import { REPO } from "../test-support/land.js";
import { factoryRoutesFor } from "../workflows.js";
import { freezeStoreRef } from "./freeze.js";
import { readMainCi, type MainCiInput } from "./main-ci-judge.js";
import { shepherdStoreRef } from "./store.js";

type Run = ReturnType<typeof successRun>;

const MERGE = fakeSha("merge");
const TIP = fakeSha("newer-main-push");
const MIN = 60_000;
const STARTED = Date.parse("2026-10-25T10:00:00Z");
const input: MainCiInput = { repo: REPO, pr: 1, baseRef: "main", mergeSha: MERGE, after: [] };

/** A run that finished `atMin` minutes after the step first started. */
const finished = (id: number, conclusion: string, atMin: number): Run => successRun("validate", id, new Date(STARTED + atMin * MIN).toISOString(), conclusion);
const running = (id: number): Run => ({ ...finished(id, "success", 0), status: "in_progress", conclusion: null, completedAt: null });

interface World {
  mergeRuns: Run[];
  /** The runs at TIP, a later main push containing the merge; absent leaves main at the merge sha. */
  tipRuns?: Run[];
  /** When main moves to TIP, in minutes after the first start. */
  tipAtMin?: number;
  /** Check-run reads that throw before the first one that answers. */
  failedReads?: number;
}

function mainWorld({ mergeRuns, tipRuns, failedReads = 0 }: World): FakeGitHub {
  const fake = fakeGitHub();
  fake.rules = { contexts: ["validate"], strict: false };
  fake.addPr({ headSha: fakeSha("head"), baseRef: "main" });
  fake.setRuns(MERGE, mergeRuns);
  fake.setRuns(TIP, tipRuns ?? []);
  fake.refs.set("main", MERGE);
  fake.compares.set(`${MERGE}...${TIP}`, { mergeBaseSha: MERGE, files: [] });
  fake.readFaults.listCheckRuns = Array.from({ length: failedReads }, () => new FakeHttpError(502, "bad gateway"));
  return fake;
}

/** Reads main with the step first started at STARTED and this process at `nowMin` minutes after it. */
async function readFrom(nowMin: number, world: World) {
  const fake = mainWorld(world);
  let clock = STARTED + nowMin * MIN;
  const moveMain = () => void (world.tipRuns !== undefined && clock >= STARTED + (world.tipAtMin ?? 0) * MIN && fake.refs.set("main", TIP));
  moveMain();
  const timing = { now: () => clock, sleep: async (ms: number) => ((clock += ms), moveMain()), pollMs: MIN / 2, timeoutMs: 60 * MIN, startedAt: STARTED };
  const result = await readMainCi(githubPort(fake.wire), input, timing, new AbortController().signal);
  return { result, waitedMin: (clock - STARTED) / MIN - nowMin, reads: fake.calls.filter((call) => call === "listCheckRuns").length };
}

const RESTART = 5 * 60;

describe("readMainCi at its limit", () => {
  it("answers red when the merge run was cancelled and the newer main tip is red", async () => {
    const { result } = await readFrom(RESTART, { mergeRuns: [finished(1, "cancelled", 5)], tipRuns: [finished(2, "failure", 30)] });

    expect(result).toMatchObject({ verdict: "red", readSha: TIP });
  });

  it("answers green when the merge run was cancelled and the newer main tip is green", async () => {
    const { result } = await readFrom(RESTART, { mergeRuns: [finished(1, "cancelled", 5)], tipRuns: [finished(2, "success", 30)] });

    expect(result).toMatchObject({ verdict: "green", readSha: TIP });
  });

  it("answers red when the first read after the restart throws and main is red", async () => {
    const { result, waitedMin } = await readFrom(RESTART, { mergeRuns: [finished(1, "failure", 30)], failedReads: 1 });

    expect(result).toMatchObject({ verdict: "red", detail: "failed: validate" });
    expect(waitedMin).toBe(0.5);
  });

  it("answers none, naming main as unreadable, once ten exit reads have failed", async () => {
    const { result, reads, waitedMin } = await readFrom(RESTART, { mergeRuns: [finished(1, "failure", 30)], failedReads: 100 });

    expect(result).toMatchObject({ verdict: "none", detail: expect.stringContaining("main was unreadable") });
    expect(reads).toBe(11);
    expect(waitedMin).toBe(5);
  });

  it("without a restart, reads the newer commit when the last poll before the limit only found it", async () => {
    const { result, waitedMin } = await readFrom(0, { mergeRuns: [finished(1, "cancelled", 0)], tipRuns: [finished(2, "failure", 58)], tipAtMin: 60 });

    expect(result).toMatchObject({ verdict: "red", readSha: TIP });
    expect(waitedMin).toBeGreaterThanOrEqual(60);
  });
});

describe("readMainCi restarted partway through a wait", () => {
  it("a restart at 50 min waits only the 10 min left", async () => {
    const { result, waitedMin } = await readFrom(50, { mergeRuns: [] });

    expect(result).toMatchObject({ verdict: "none", detail: expect.stringContaining("within 60 min") });
    expect(waitedMin).toBe(10);
  });

  it("a restart inside the last re-check of a queued run grants no further one", async () => {
    const { result, waitedMin } = await readFrom(210, { mergeRuns: [running(1)] });

    expect(result).toMatchObject({ verdict: "none", detail: expect.stringContaining("within 240 min") });
    expect(waitedMin).toBe(30);
  });

  it("a restart 30 min into a red hold waits only the 30 min left", async () => {
    const { result, waitedMin } = await readFrom(RESTART, { mergeRuns: [finished(1, "failure", RESTART - 30)] });

    expect(result).toMatchObject({ verdict: "red", detail: "failed: validate" });
    expect(waitedMin).toBe(30);
  });

  it("holds a red a full hour from its first read when GitHub gives no finish time", async () => {
    const { result, waitedMin } = await readFrom(RESTART, { mergeRuns: [{ ...finished(1, "failure", 0), completedAt: null }] });

    expect(result.verdict).toBe("red");
    expect(waitedMin).toBe(60);
  });

  it("a red that finished over an hour ago stands at once, unless a later main commit is green", async () => {
    const mergeRuns = [finished(1, "failure", 30)];

    const alone = await readFrom(RESTART, { mergeRuns });
    const passed = await readFrom(RESTART, { mergeRuns, tipRuns: [finished(2, "success", 90)] });

    expect(alone).toMatchObject({ result: { verdict: "red" }, waitedMin: 0 });
    expect(passed).toMatchObject({ result: { verdict: "green", acknowledgedSha: TIP }, waitedMin: 0 });
  });

  it("a red waiting on a later main run that never settles stands four hours after its own runs finished", async () => {
    const { result, waitedMin } = await readFrom(RESTART, { mergeRuns: [finished(1, "failure", 120)], tipRuns: [running(2)] });

    expect(result).toMatchObject({ verdict: "red", awaitedSha: TIP });
    expect(waitedMin).toBe(60);
  });
});

describe("the sh-main-ci route", () => {
  it("counts its wait from the step's first start, not from the restart", async () => {
    const fake = mainWorld({ mergeRuns: [] });
    let clock = STARTED + 50 * MIN;
    const deps = { port: githubPort(fake.wire), store: shepherdStoreRef(), freeze: freezeStoreRef(() => clock), now: () => clock, sleep: async (ms: number) => void (clock += ms) };
    const route = factoryRoutesFor(deps).find((one) => one.match === "sh-main-ci")!;
    const restarted = { attempt: 1, firstStartedAt: new Date(STARTED).toISOString(), restarts: 1 };
    const step: RoutedStepInput = { runId: "r", workflowName: "w", stepId: "sh-main-ci", iteration: 0, prompt: JSON.stringify(input), signal: new AbortController().signal, requestKey: "k", ...restarted };

    await route.runner.run(step);

    expect(clock).toBe(STARTED + 60 * MIN);
  });
});
