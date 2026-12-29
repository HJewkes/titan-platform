import { fakeSha, type FakeGitHub } from "@titan-design/github";
import type { RoutedStepInput } from "@titan-design/workflow";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { REPO } from "../test-support/land.js";
import { HOUR, MERGE, TIP, mainWorld, pushMain, running, scheduled, settled, type MainEvents } from "../test-support/main-ci.js";
import { mainLateRoutes } from "./main-ci-late.js";

const MIN = 60_000;
const T0 = Date.parse("2026-10-25T10:00:00Z");

/** Runs the late step with this process at `restartedAt` ms after the step first started at T0. */
async function lateRead(restartedAt: number, events: MainEvents) {
  const fake = mainWorld();
  const clock = { now: T0 + restartedAt, waits: [] as number[] };
  const port = scheduled(fake, () => clock.now - T0, events(fake));
  const sleep = async (ms: number) => void ((clock.now += ms), clock.waits.push(ms / MIN));
  const route = mainLateRoutes(port, { now: () => clock.now, sleep }, undefined).find((candidate) => candidate.match === "sh-main-ci-late")!;
  const prompt = JSON.stringify({ repo: REPO, pr: 1, mergeSha: MERGE, baseRef: "main", after: [] });
  const routed: RoutedStepInput = { runId: "r", workflowName: "w", stepId: "sh-main-ci-late", iteration: 0, prompt, signal: new AbortController().signal, attempt: 0, requestKey: "k", firstStartedAt: new Date(T0).toISOString(), restarts: 1 };
  const outcome = z.object({ ok: z.literal(true), output: z.string() }).parse(await route.runner.run(routed));
  return { result: z.object({ result: z.looseObject({}) }).parse(JSON.parse(outcome.output)).result, endedAt: clock.now - T0, waits: clock.waits };
}

const from = (at: number, change: (fake: FakeGitHub) => void) => (fake: FakeGitHub): ReturnType<MainEvents> => [[at, () => change(fake)]];

describe("the late watch of main", () => {
  it("restarted after 24 h judges main once more: a red is answered, and an unread main ends it", async () => {
    const red = await lateRead(30 * HOUR, from(0, (fake) => fake.setRuns(MERGE, [settled(6, "failure", T0 + 20 * HOUR)])));
    const unread = await lateRead(30 * HOUR, () => []);

    expect(red).toMatchObject({ result: { verdict: "red" }, waits: [] });
    expect(unread).toMatchObject({ result: { verdict: "none" }, waits: [] });
  });

  it("restarted partway waits only what is left of the 24 h", async () => {
    expect(await lateRead(20 * HOUR, () => [])).toMatchObject({ result: { verdict: "none" }, endedAt: 24 * HOUR });
  });

  it("backs off from 5 to 60 min while main is unread", async () => {
    const { waits } = await lateRead(0, () => []);

    expect(waits.slice(0, 6)).toEqual([5, 10, 20, 40, 60, 60]);
  });

  it("re-reads a failed last read at the exit rate, not an hour later", async () => {
    const { result, endedAt } = await lateRead(24 * HOUR, (fake) => {
      fake.readFaults.listCheckRuns = [new Error("bad gateway")];
      fake.setRuns(MERGE, [settled(6, "failure", T0 + 20 * HOUR)]);
      return [];
    });

    expect(result).toMatchObject({ verdict: "red" });
    expect(endedAt).toBe(24 * HOUR + MIN / 2);
  });

  it("reads main every 5 min while it holds a red, and lets a fix that turns green within the hour clear it", async () => {
    const { result, waits } = await lateRead(20 * HOUR, (fake) => {
      fake.setRuns(MERGE, [settled(6, "failure", T0 + 20 * HOUR)]);
      return [[20.5 * HOUR, () => pushMain(fake, TIP, [MERGE], [settled(7, "success", T0 + 20.5 * HOUR)])]];
    });

    expect(result).toMatchObject({ verdict: "green", acknowledgedSha: TIP });
    expect(waits).toEqual([5, 5, 5, 5, 5, 5]);
  });

  it("holds a red for the full hour past the end of the watch rather than dropping it", async () => {
    const { result, endedAt } = await lateRead(23.5 * HOUR, (fake) => (fake.setRuns(MERGE, [settled(6, "failure", T0 + 23.5 * HOUR)]), []));

    expect(result).toMatchObject({ verdict: "red" });
    expect(endedAt).toBe(24.5 * HOUR);
  });

  it("counts a green on a later main commit that is no longer the tip, while the merge's own run still goes", async () => {
    const GREEN = fakeSha("green-then-passed");
    const { result } = await lateRead(0, (fake) => {
      fake.setRuns(MERGE, [running(5)]);
      fake.setRuns(GREEN, [settled(6, "success", T0)]);
      fake.compares.set(`${MERGE}...${GREEN}`, { mergeBaseSha: MERGE, files: [] });
      pushMain(fake, TIP, [GREEN, MERGE], [running(7)]);
      return [];
    });

    expect(result).toMatchObject({ verdict: "green", acknowledgedSha: GREEN });
  });

  it("never clears a red with a green main commit older than it", async () => {
    const GREEN = fakeSha("green-before-red");
    const { result } = await lateRead(0, (fake) => {
      fake.setRuns(MERGE, [settled(5, "cancelled", T0)]);
      pushMain(fake, TIP, [GREEN, MERGE], [settled(7, "failure", T0)]);
      return [[6 * MIN, () => (fake.compares.set(`${MERGE}...${GREEN}`, { mergeBaseSha: MERGE, files: [] }), fake.setRuns(GREEN, [settled(6, "success", T0)]))]];
    });

    expect(result).toMatchObject({ verdict: "red", readSha: TIP });
  });
});
