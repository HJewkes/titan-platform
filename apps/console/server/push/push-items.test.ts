import { describe, expect, it } from "vitest";
import { consolidate, mergeByKeys, type OwnerItem } from "@titan-design/owner-queue";
import { inboxItems, type WatchRow } from "../inbox-view.js";
import { pushItems } from "./items.js";
import { planSweep } from "./policy.js";

const MINUTE = 60_000;
const OPENED = new Date(2031, 0, 6, 10, 0).getTime();
const NOW = OPENED + 2 * MINUTE;

describe("an ask whose inbox row changes while it stays open", () => {
  const HEAD = "a".repeat(40);
  const MOVED = "b".repeat(40);
  const RUN = "11111111-0000-4000-8000-000000000001";
  const GATE = `${RUN}/approve-merge`;
  const PR = "example/repo#7";

  const ask = (id: string, system: "agent-chat" | "hitl" | "round" | "deposit", ref: string, keys: string[], overrides: Partial<OwnerItem> = {}): OwnerItem => ({
    id, sources: [{ system, ref }], kind: "approve", door: "two-way", summary: id, context: "", keys, personal: false, lens: "blocking-merge", unblocks: [],
    openedAt: new Date(OPENED).toISOString(), status: "open", ...overrides,
  });
  const roundAsk = (round: string, id: string, keys: string[] = []): OwnerItem => ask(`round:${round}/${id}`, "round", `${round}#${id}`, [`ask:${round}/${id}`, ...keys]);
  const gate = ask(`gate:${GATE}`, "hitl", GATE, [`gate:${GATE}`, `run:${RUN}`]);
  const gateAsk = ask("chat:m1", "agent-chat", "m1", [`gate:${GATE}`], { kind: "decide", lens: "blocking-agent" });
  const queue = [{ msgId: "m1", kind: "question", from: "seat", text: "", at: OPENED, meta: {} }];
  const shepherd: WatchRow = {
    repo: "example/repo", pr: 7, branch: "feat/7", runId: RUN, task: "EX-1", phase: "awaiting-approval", headSha: HEAD, phaseSince: "", nextAction: "", held: null, stalled: null,
    pendingGate: { gateId: GATE, stepId: "approve-merge", since: "" },
  };

  /** The console's own path: the factory merges its sources in `ownerQueueSources` order, then the flow consolidates. */
  const read = (factory: OwnerItem[], rounds: OwnerItem[] = [], head = HEAD) =>
    pushItems(inboxItems(consolidate([...mergeByKeys(factory), ...rounds], { heads: { [PR]: head } }).order, [shepherd]), queue);
  const planned = (reads: ReturnType<typeof read>[]) => {
    const history: ReturnType<typeof planSweep> = [];
    reads.forEach((each, index) => history.push(...planSweep({ ...each, history, now: NOW + index * 10 * MINUTE })));
    return history.map((entry) => (entry.type === "notice" ? entry.sentence : "Already answered"));
  };

  it("a round left with one open question is neither notified again nor called answered", () => {
    const rounds = [roundAsk("r1", "q1", [`pr:${PR}@${HEAD}`]), roundAsk("r1", "q2", [`pr:example/repo#8@${HEAD}`])];

    expect(planned([read([], rounds), read([], rounds, MOVED)])).toEqual(["A review round is ready"]);
  });

  it("a round whose question merges into another round's row stays open, and keeps its own notice", () => {
    const newer = [roundAsk("r2", "q1", [`pr:${PR}@${HEAD}`])];
    const both = [roundAsk("r1", "q1"), roundAsk("r1", "q2", [`pr:${PR}@${HEAD}`]), ...newer];

    expect(read([], both).open).toEqual(new Set(["round:r1", "round:r2"]));
    expect(planned([read([], newer), read([], both)])).toEqual(["A review round is ready", "A review round is ready"]);
  });

  it("gathers a merge approval whose gate also has a chat ask", () => {
    const { items } = read([gateAsk, gate]);

    expect(items.map(({ kind, keys }) => ({ kind, keys: [...keys].sort() }))).toEqual([{ kind: "merge", keys: ["agent-chat:m1", `hitl:${GATE}`] }]);
    expect(planned([read([gateAsk, gate])])).toEqual([]);
  });

  it("does not notify again when a notified chat ask merges with its gate, nor when they part", () => {
    const merged = read([gateAsk, gate]);

    expect(planned([read([gateAsk]), merged, read([gateAsk])])).toEqual(["An agent has a question"]);
  });

  it("a gate folded into a round's row stays open, with every ask merged into it", () => {
    const deposit = ask("z-deposit", "deposit", "seat/d-1", [`pr:${PR}@${HEAD}`]);
    const pinned = { ...gate, keys: [...gate.keys, `pr:${PR}@${HEAD}`] };

    expect(read([pinned], [deposit, roundAsk("r1", "q1", [`pr:${PR}@${HEAD}`]), roundAsk("r1", "q2")]).open).toEqual(new Set(["round:r1", `hitl:${GATE}`, "deposit:seat/d-1"]));
  });
});
