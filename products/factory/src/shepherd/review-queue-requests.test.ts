import { fakeGitHub, githubPort } from "@titan-design/github";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prSnapshot } from "../workflows/pr-snapshot.js";
import { ReviewSuperseded } from "./review-dispatcher.js";
import { HEAD_A, HEAD_B, TICK_MS, flush, idle, scene, target } from "./review-dispatcher.test-helpers.js";
import { openHeadOnList, openHeadOnPort } from "./review-queue.js";

const QUEUED = 50;

/** 50 reviews deferred on a busy machine, their heads read as production wires them. */
async function longQueue() {
  const fake = fakeGitHub({ repo: "octo/demo" });
  const port = githubPort(fake.wire);
  const wired = scene({ listedHead: openHeadOnList(port, prSnapshot(port)), liveHead: openHeadOnPort(port) });
  for (let pr = 1; pr <= QUEUED; pr += 1) {
    fake.addPr({ headSha: HEAD_A });
    wired.queue(`rv-demo-${pr}`, { fixer: false, intentAt: pr, target: target(pr) });
  }
  await flush();
  const prReads = () => fake.calls.filter((call) => call === "getPr").length;
  return { ...wired, fake, prReads };
}

describe("a long review queue reads GitHub no more than a short one", () => {
  beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => void vi.useRealTimers());

  it("reads one pull request a pass with 50 reviews queued", async () => {
    const { gate, prReads } = await longQueue();
    const queued = prReads();

    await vi.advanceTimersByTimeAsync(TICK_MS);
    gate.reviewEnded();
    await flush();

    expect(prReads() - queued).toBe(2);
  });

  it("drops a review whose head moved from the middle of the queue within a tick", async () => {
    const { state, fake } = await longQueue();

    fake.pushHead(25, HEAD_B);
    await vi.advanceTimersByTimeAsync(TICK_MS);

    expect([...state.settled]).toEqual([["rv-demo-25", new ReviewSuperseded("").name]]);
  });

  it("never starts the front at a head the shared list has not shown moving", async () => {
    const live = { head: HEAD_A };
    const { state, queue } = scene({ listedHead: async () => HEAD_A, liveHead: async () => live.head });
    queue("rv-demo-7", { fixer: false, target: target(7) });
    await flush();

    live.head = HEAD_B;
    state.readings = idle;
    await vi.advanceTimersByTimeAsync(TICK_MS);

    expect(state.launched).toEqual([]);
    expect(state.settled.get("rv-demo-7")).toBe(new ReviewSuperseded("").name);
  });
});
