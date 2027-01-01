import { describe, expect, it } from "vitest";
import type { OwnerItem, OwnerOp } from "@titan-design/owner-queue";
import { pinOf } from "./inbox-blocking.js";
import { inboxItems, type InboxItem, type WatchRow } from "./inbox-view.js";

const REPO = "example/repo";
const HEAD = "1234567890abcdef1234567890abcdef12345678";
const OLD_HEAD = "abcdefabcdefabcdefabcdefabcdefabcdefabcd";
const RUN = "11111111-0000-4000-8000-000000000001";
const GATE = `${RUN}/approve-merge`;
const LIVE = "live-seat";
const GONE = "gone-seat";
const LIVE_AGENTS = new Set([LIVE]);

function item(id: string, overrides: Partial<OwnerItem> = {}): OwnerItem {
  return {
    id,
    sources: [{ system: "agent-chat", ref: id }],
    kind: "decide",
    door: "two-way",
    summary: `Settle ${id}?`,
    context: "",
    keys: [],
    personal: false,
    lens: "blocking-agent",
    unblocks: [],
    openedAt: "2026-10-01T00:00:00.000Z",
    status: "open",
    ...overrides,
  };
}

function row(overrides: Partial<WatchRow> = {}): WatchRow {
  return {
    repo: REPO,
    pr: 7,
    branch: "feat/7",
    runId: RUN,
    task: "EX-1",
    phase: "awaiting-approval",
    headSha: HEAD,
    phaseSince: "2026-10-01T00:00:00.000Z",
    nextAction: "owner: resolve approve-merge",
    pendingGate: { gateId: GATE, stepId: "approve-merge", since: "2026-10-01T00:00:00.000Z" },
    held: null,
    stalled: null,
    ...overrides,
  };
}

const gate = item(`gate:${GATE}`, { sources: [{ system: "hitl", ref: GATE }], kind: "approve", lens: "blocking-merge" });
const deposit = (asker: string, op?: OwnerOp): OwnerItem =>
  item(`deposit:${asker}-${op?.kind ?? "none"}`, { sources: [{ system: "deposit", ref: `${asker}/d-1` }], kind: "do", asker, unblocksNow: "the seat's next step", ...(op && { op }) });
const question = (roundId: string, questionId: string): OwnerItem =>
  item(`round:${roundId}/${questionId}`, { sources: [{ system: "round", ref: `${roundId}#${questionId}` }], kind: "review", lens: "planning", keys: [`ask:${roundId}/${questionId}`], options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] });

const sectionsOf = (items: readonly InboxItem[]): Record<string, string> => Object.fromEntries(items.map((each) => [each.id, each.section]));

describe("a multi-question round in the inbox", () => {
  it("is one blocking row carrying its question count and no per-question options", () => {
    const order = [question("calib-r2", "q1"), question("calib-r2", "q2"), question("calib-r2", "q3")];

    const items = inboxItems(order, [], { liveAgents: LIVE_AGENTS });

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: "round:calib-r2", section: "blocking", questionCount: 3, action: { kind: "open-round", roundId: "calib-r2" } });
    expect(items[0]!.keys).toEqual(["ask:calib-r2/q1", "ask:calib-r2/q2", "ask:calib-r2/q3"]);
    expect(items[0]!.options).toBeUndefined();
  });

  it("keeps a one-question round as its own question's row", () => {
    const items = inboxItems([question("solo-r1", "only")], [], { liveAgents: LIVE_AGENTS });

    expect(items.map((each) => [each.id, each.section, each.questionCount])).toEqual([["round:solo-r1/only", "blocking", undefined]]);
  });
});

describe("sources that never block", () => {
  it("lists a Morning line and an active-work task as planning even when asked as blocking", () => {
    const morning = item("morning:m-1", { sources: [{ system: "morning", ref: "m-1" }], lens: "blocking-merge", seat: LIVE });
    const task = item("task:EX-9", { sources: [{ system: "active-work", ref: "example/EX-9" }], lens: "blocking-agent", asker: LIVE });

    const items = inboxItems([morning, task], [], { liveAgents: LIVE_AGENTS });

    expect(sectionsOf(items)).toEqual({ "morning:m-1": "planning", "task:EX-9": "planning" });
  });
});

describe("a hitl gate in the inbox", () => {
  it("blocks when its live run is pending on it at a PR head", () => {
    expect(sectionsOf(inboxItems([gate], [row()]))).toEqual({ [gate.id]: "blocking" });
  });

  it("is planning when its PR is closed and Shepherd holds no live row for it", () => {
    expect(sectionsOf(inboxItems([gate], []))).toEqual({ [gate.id]: "planning" });
  });

  it("is planning when its live run waits on another gate", () => {
    const moved = row({ pendingGate: { gateId: `${RUN}/approve-merge:2`, stepId: "approve-merge", since: "2026-10-02T00:00:00.000Z" } });

    expect(sectionsOf(inboxItems([gate], [moved]))).toEqual({ [gate.id]: "planning" });
  });
});

describe("a deposit or chat ask in the inbox", () => {
  it("blocks only while its asker is live", () => {
    const chat = item("chat:msg-1", { asker: GONE });

    const items = inboxItems([deposit(LIVE), deposit(GONE), chat], [], { liveAgents: LIVE_AGENTS });

    expect(sectionsOf(items)).toEqual({ "deposit:live-seat-none": "blocking", "deposit:gone-seat-none": "planning", "chat:msg-1": "planning" });
  });

  it("is planning when the roster was not read, since no asker can be shown live", () => {
    expect(sectionsOf(inboxItems([deposit(LIVE)], []))).toEqual({ "deposit:live-seat-none": "planning" });
  });

  it("blocks on a merge op only at the live run's head, and never for a cleanup op", () => {
    const merge = (headSha: string): OwnerOp => ({ kind: "merge-at-head", repo: REPO, pr: 7, headSha });
    const atHead = { ...deposit(GONE, merge(HEAD)), id: "deposit:at-head" };
    const stale = { ...deposit(LIVE, merge(OLD_HEAD)), id: "deposit:stale-head" };
    const close = deposit(LIVE, { kind: "close-pr", repo: REPO, pr: 7, headSha: HEAD });

    const items = inboxItems([atHead, stale, close], [row()], { liveAgents: LIVE_AGENTS });

    expect(sectionsOf(items)).toEqual({ "deposit:at-head": "blocking", "deposit:stale-head": "planning", "deposit:live-seat-close-pr": "planning" });
  });
});

const NOW = Date.parse("2026-10-20T12:00:00.000Z");
const HOUR = 60 * 60_000;
const ago = (ms: number): string => new Date(NOW - ms).toISOString();
const RUN_B = "22222222-0000-4000-8000-000000000002";
const sentBack = (runId: string, openedAt: string): OwnerItem =>
  item(`gate:${runId}/sh-sent-back`, { sources: [{ system: "hitl", ref: `${runId}/sh-sent-back` }], kind: "approve", lens: "blocking-merge", openedAt });
const sentBackRow = (runId: string, pr: number): WatchRow => row({ runId, pr, pendingGate: { gateId: `${runId}/sh-sent-back`, stepId: "sh-sent-back", since: ago(HOUR) } });
const mergeAsk = (openedAt: string, pr = 7): OwnerItem => ({ ...deposit(LIVE, { kind: "merge-at-head", repo: REPO, pr, headSha: HEAD }), id: `deposit:merge-${pr}`, openedAt });

describe("one row per PR", () => {
  it("keeps only the newest ask about a PR blocking, so a later deposit replaces the gate it restates", () => {
    const olderGate = { ...gate, openedAt: ago(48 * HOUR) };

    const items = inboxItems([olderGate, mergeAsk(ago(HOUR))], [row()], { liveAgents: LIVE_AGENTS, now: NOW });

    expect(sectionsOf(items)).toEqual({ [gate.id]: "planning", "deposit:merge-7": "blocking" });
  });

  it("never lets a newer ask that does not block itself demote a live gate on the same PR", () => {
    const olderGate = { ...gate, openedAt: ago(48 * HOUR) };
    const staleMerge = { ...deposit(LIVE, { kind: "merge-at-head", repo: REPO, pr: 7, headSha: OLD_HEAD }), openedAt: ago(HOUR) };
    const close = { ...deposit(LIVE, { kind: "close-pr", repo: REPO, pr: 7, headSha: HEAD }), openedAt: ago(HOUR) };

    const items = inboxItems([olderGate, staleMerge, close], [row()], { liveAgents: LIVE_AGENTS, now: NOW });

    expect(sectionsOf(items)).toEqual({ [gate.id]: "blocking", "deposit:live-seat-merge-at-head": "planning", "deposit:live-seat-close-pr": "planning" });
  });
});

describe("an sh-sent-back gate", () => {
  it("is the implementer's to clear unless an owner op on its PR asks the owner to act", () => {
    const alone = sentBack(RUN, ago(HOUR));
    const asked = sentBack(RUN_B, ago(HOUR));

    const items = inboxItems([alone, asked, mergeAsk(ago(2 * HOUR), 8)], [sentBackRow(RUN, 7), sentBackRow(RUN_B, 8)], { liveAgents: LIVE_AGENTS, now: NOW });

    expect(sectionsOf(items)).toEqual({ [alone.id]: "planning", [asked.id]: "blocking", "deposit:merge-8": "planning" });
  });

  it("stays the implementer's beside an owner op that does not block, such as a close-pr cleanup", () => {
    const gateItem = sentBack(RUN, ago(HOUR));
    const close = { ...deposit(LIVE, { kind: "close-pr", repo: REPO, pr: 7, headSha: HEAD }), openedAt: ago(2 * HOUR) };

    const items = inboxItems([gateItem, close], [sentBackRow(RUN, 7)], { liveAgents: LIVE_AGENTS, now: NOW });

    expect(sectionsOf(items)).toEqual({ [gateItem.id]: "planning", "deposit:live-seat-close-pr": "planning" });
  });

  it("does not take its PR's one blocking row with it when it is the newest ask", () => {
    const olderAsk = item("chat:pr-7", { asker: LIVE, keys: [`pr:${REPO}#7`], openedAt: ago(2 * HOUR) });
    const gateItem = sentBack(RUN, ago(HOUR));

    const items = inboxItems([olderAsk, gateItem], [sentBackRow(RUN, 7)], { liveAgents: LIVE_AGENTS, now: NOW });

    expect(sectionsOf(items)).toEqual({ "chat:pr-7": "blocking", [gateItem.id]: "planning" });
  });
});

describe("a personal deposit", () => {
  it("is planning even when its asker is live", () => {
    const personal = { ...deposit(LIVE), personal: true };

    expect(sectionsOf(inboxItems([personal], [], { liveAgents: LIVE_AGENTS, now: NOW }))).toEqual({ "deposit:live-seat-none": "planning" });
  });
});

describe("an agent-chat approval", () => {
  it("stops blocking a day after it was asked, since its prompt has timed out or been relayed", () => {
    const fresh = item("chat:fresh", { kind: "approve", asker: LIVE, openedAt: ago(23 * HOUR) });
    const stale = item("chat:stale", { kind: "approve", asker: LIVE, openedAt: ago(25 * HOUR) });

    expect(sectionsOf(inboxItems([fresh, stale], [], { liveAgents: LIVE_AGENTS, now: NOW }))).toEqual({ "chat:fresh": "blocking", "chat:stale": "planning" });
  });
});

describe("a blocking item past four days", () => {
  it("stays blocking, marked aged and listed after the fresh blockers", () => {
    const fresh = { ...deposit(LIVE), id: "deposit:fresh", openedAt: ago(HOUR) };
    const old = { ...deposit(LIVE), id: "deposit:old", openedAt: ago(97 * HOUR) };

    const items = inboxItems([old, fresh], [], { liveAgents: LIVE_AGENTS, now: NOW });

    expect(items.map((each) => [each.id, each.section, each.aged])).toEqual([
      ["deposit:fresh", "blocking", undefined],
      ["deposit:old", "blocking", true],
    ]);
  });

  it("keeps a coordinator's merge-at-head ask on a live PR visible as aged blocking, over the older gate it restates", () => {
    const olderGate = { ...gate, openedAt: ago(8 * 24 * HOUR) };
    const ask = mergeAsk(ago(4 * 24 * HOUR + HOUR));

    const items = inboxItems([olderGate, ask], [row()], { liveAgents: LIVE_AGENTS, now: NOW });

    expect(items.find((each) => each.id === "deposit:merge-7")).toMatchObject({ section: "blocking", aged: true, action: { kind: "owner-op" } });
  });
});

const sitting = (asker: string, op?: OwnerOp): OwnerItem => ({
  ...deposit(asker),
  id: `deposit:sitting-${asker}`,
  steps: [
    { title: "Done already", command: "example-cli first", outcome: "done" },
    { title: "Now", command: "example-cli second", ...(op && { op }) },
  ],
});
const mergeStep = (headSha: string): OwnerOp => ({ kind: "merge-at-head", repo: REPO, pr: 7, headSha });

describe("a sitting", () => {
  it("is sectioned by its current step's merge-at-head op, not by its asker's liveness", () => {
    const atHead = sitting(GONE, mergeStep(HEAD));
    const stale = sitting(LIVE, mergeStep(OLD_HEAD));

    const items = inboxItems([atHead, stale], [row()], { liveAgents: LIVE_AGENTS });

    expect(sectionsOf(items)).toEqual({ [atHead.id]: "blocking", [stale.id]: "planning" });
  });

  it("is kept per PR as an owner op, so a newer sh-sent-back gate on its PR blocks and takes the one row", () => {
    const gateItem = sentBack(RUN, ago(2 * HOUR));
    const ask = { ...sitting(LIVE, mergeStep(HEAD)), openedAt: ago(3 * HOUR) };

    const items = inboxItems([gateItem, ask], [sentBackRow(RUN, 7)], { liveAgents: LIVE_AGENTS, now: NOW });

    expect(sectionsOf(items)).toEqual({ [gateItem.id]: "blocking", [ask.id]: "planning" });
  });

  it("pins the PR its current step's op names when no live row carries it", () => {
    expect(pinOf(sitting(LIVE, mergeStep(HEAD)), undefined)).toBe(`${REPO}#7`);
  });

  it("with no op on its current step follows its asker's liveness and pins no PR", () => {
    const plain = [sitting(LIVE), sitting(GONE)];

    const items = inboxItems(plain, [row()], { liveAgents: LIVE_AGENTS });

    expect(sectionsOf(items)).toEqual({ "deposit:sitting-live-seat": "blocking", "deposit:sitting-gone-seat": "planning" });
    expect(pinOf(plain[0]!, undefined)).toBeUndefined();
  });
});
