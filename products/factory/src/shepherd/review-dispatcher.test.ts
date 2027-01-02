import { fakeGitHub, githubPort } from "@titan-design/github";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prSnapshot } from "../workflows/pr-snapshot.js";
import { ReviewSuperseded } from "./review-dispatcher.js";
import { HEAD_A, HEAD_B, TICK_MS, flush, idle, scene, target } from "./review-dispatcher.test-helpers.js";
import { DEFAULT_HOLD_WAIT_MS, notStarted } from "./review-wait.js";
import { openHeadOnList, openHeadOnPort, spawnQueuePosition } from "./review-queue.js";
import { SpawnDeferred } from "./spawn-gate.js";

describe("the push dispatcher starts reviews from the one queue on its three triggers", () => {
  beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => void vi.useRealTimers());

  it("starts a review on enqueue when the machine has room, with no wait", async () => {
    const { state, queue } = scene();
    state.readings = idle;

    queue("rv-demo-7", { fixer: false, target: target(7) });
    await flush();

    expect(state.launched).toEqual(["rv-demo-7"]);
    expect(state.settled.get("rv-demo-7")).toBe("launched");
  });

  it("starts exactly the queue's front when a review ends and frees the slot", async () => {
    const { state, gate, queue } = scene();
    state.readings = idle;
    state.running = [0];
    queue("rv-demo-7", { fixer: false, intentAt: 10_000 });
    queue("rv-demo-8", { fixer: false, intentAt: 20_000 });
    await flush();
    expect(state.launched).toEqual([]);

    state.running = [];
    gate.reviewEnded();
    await flush();

    expect(state.launched).toEqual(["rv-demo-7"]);
  });

  it("starts exactly the queue's front on the tick once the machine settles, and nothing between ticks", async () => {
    const { state, queue } = scene();
    queue("rv-demo-8", { fixer: false, intentAt: 20_000 });
    queue("rv-demo-7", { fixer: false, intentAt: 10_000 });
    await flush();
    state.readings = idle;

    await vi.advanceTimersByTimeAsync(TICK_MS - 1);
    expect(state.launched).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);

    expect(state.launched).toEqual(["rv-demo-7"]);
  });

  it("never starts a queued review whose pull request moved to a new head, and tells its waiter at once", async () => {
    const list = { at: 0, prs: [{ number: 7, headSha: HEAD_A }] };
    const { state, gate, queue } = scene({ list: () => list });
    queue("rv-demo-7", { fixer: false, intentAt: 10_000, target: target(7) });
    await flush();
    expect(spawnQueuePosition("octo/demo", 7)).toBe("position 1 of 1");

    Object.assign(list, { at: Date.now(), prs: [{ number: 7, headSha: HEAD_B }] });
    state.readings = idle;
    gate.reviewEnded();
    await vi.advanceTimersByTimeAsync(TICK_MS);

    expect(state.launched).toEqual([]);
    expect(state.settled.get("rv-demo-7")).toBe(new ReviewSuperseded("").name);
    expect(spawnQueuePosition("octo/demo", 7)).toBeUndefined();
  });

  it("a gate-deferred review whose head moves finishes superseded and leaves the queue", async () => {
    const live = { head: HEAD_A };
    const { state, queue } = scene({ liveHead: async () => live.head });
    queue("rv-demo-7", { fixer: false, intentAt: 10_000, target: target(7) });
    await flush();
    expect(spawnQueuePosition("octo/demo", 7)).toBe("position 1 of 1");

    live.head = HEAD_B;
    await vi.advanceTimersByTimeAsync(TICK_MS);

    expect(state.launched).toEqual([]);
    expect(state.settled.get("rv-demo-7")).toBe(new ReviewSuperseded("").name);
    expect(notStarted(state.errors.get("rv-demo-7"), [])).toEqual({ kind: "none", reason: `superseded: the pull request moved from head ${HEAD_A} to ${HEAD_B}` });
    expect(spawnQueuePosition("octo/demo", 7)).toBeUndefined();
  });

  it("gives up on a review still queued after the hold, as a deferral its step reports", async () => {
    const hold = DEFAULT_HOLD_WAIT_MS;
    // One tick at the hold, not 180 of them: each fake tick yields to the real event loop, so a loaded runner turned the walk into minutes.
    const { state, queue } = scene({ tickMs: hold, holdMs: hold });
    queue("rv-demo-7", { fixer: false });

    await vi.advanceTimersByTimeAsync(hold);

    expect(state.launched).toEqual([]);
    expect(state.settled.get("rv-demo-7")).toBe(new SpawnDeferred("").name);
  });
});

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
