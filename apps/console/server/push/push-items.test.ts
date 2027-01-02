import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { silentLogger } from "@titan-design/daemon";
import { alarmKey, consolidate, mergeByKeys, type OwnerItem } from "@titan-design/owner-queue";
import { writeDeposit } from "@titan-design/owner-queue/spool";
import { partialFake } from "@titan-design/test-kit";
import type { AgentsSource } from "../agents.js";
import { inboxItems, type WatchRow } from "../inbox-view.js";
import type { ShepherdSource } from "../shepherd.js";
import { addressStore } from "./addresses.js";
import { pushItems, readPushItems } from "./items.js";
import { pushLog } from "./log.js";
import { planSweep } from "./policy.js";
import { createPushService } from "./service.js";
import { pushCommands } from "./status.js";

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

  describe("a new ask that merges into an already notified row", () => {
    const chat = (ref: string, keys: string[], openedAt = OPENED): OwnerItem => ask(`chat:${ref}`, "agent-chat", ref, keys, { kind: "decide", lens: "blocking-agent", openedAt: new Date(openedAt).toISOString() });
    const row = (msgId: string, kind: string, at = OPENED, meta: Record<string, string> = {}) => ({ msgId, kind, from: "seat", text: "", at, meta });
    const prompt = (msgId: string, at = OPENED) => row(msgId, "approval_request", at, { source: "hook" });
    type Sweep = [now: number, factory: OwnerItem[], rows: ReturnType<typeof row>[]];
    const sent = (...sweeps: Sweep[]) => {
      const history: ReturnType<typeof planSweep> = [];
      for (const [now, factory, rows] of sweeps) history.push(...planSweep({ ...pushItems(inboxItems(consolidate(mergeByKeys(factory)).order, [shepherd]), rows), history, now }));
      return history.map((entry) => (entry.type === "notice" ? `${entry.sentence}: ${entry.items.flat().join("+")}` : "Already answered"));
    };
    const LATER = OPENED + 10 * MINUTE;
    const NOON = new Date(2031, 0, 6, 12, 0).getTime();
    const AFTERNOON = NOON + 30 * MINUTE;
    const gateNotice = `Items are waiting in the inbox: hitl:${GATE}`;

    it("a later question sharing a notified question's task gets its own notice", () => {
      const first = chat("m2", ["task:EX-1"]);
      const both = [first, chat("m3", ["task:EX-1"], LATER)];

      expect(sent([NOW, [first], [row("m2", "question")]], [LATER + 2 * MINUTE, both, [row("m2", "question"), row("m3", "question", LATER)]])).toEqual([
        "An agent has a question: agent-chat:m2",
        "An agent has a question: agent-chat:m3",
      ]);
    });

    it("a later question sharing a notified merge gate's run is notified at once", () => {
      const later = chat("m2", [`run:${RUN}`], AFTERNOON);

      expect(sent([NOON, [gate], []], [AFTERNOON + 2 * MINUTE, [later, gate], [row("m2", "question", AFTERNOON)]])).toEqual([gateNotice, "An agent has a question: agent-chat:m2"]);
    });

    it("a later background prompt sharing a notified merge gate's run is notified at once", () => {
      const later = chat("m2", [`run:${RUN}`], AFTERNOON);

      expect(sent([NOON, [gate], []], [AFTERNOON + 2 * MINUTE, [later, gate], [prompt("m2", AFTERNOON)]])).toEqual([gateNotice, "An agent needs a yes or no: agent-chat:m2"]);
    });

    it("a gate's own notifier ask does not notify again, while a question beside it does", () => {
      const own = row("m1", "question", AFTERNOON, { task: `gate:${GATE}` });
      const other = chat("m2", [`run:${RUN}`], AFTERNOON);

      expect(sent([NOON, [gate], []], [AFTERNOON + 2 * MINUTE, [gateAsk, other, gate], [own, row("m2", "question", AFTERNOON)]])).toEqual([gateNotice, "An agent has a question: agent-chat:m2"]);
    });

    it("a prompt opened after its row's first prompt expired is notified before its own expiry", () => {
      const first = chat("m2", ["task:EX-1"]);
      const late = OPENED + 40 * MINUTE;
      const both = [first, chat("m3", ["task:EX-1"], late)];

      expect(sent([NOW, [first], [prompt("m2")]], [late + 2 * MINUTE, both, [prompt("m2"), prompt("m3", late)]])).toEqual([
        "An agent needs a yes or no: agent-chat:m2",
        "An agent needs a yes or no: agent-chat:m3",
      ]);
    });
  });

  it("a gate folded into a round's row stays open, with every ask merged into it", () => {
    const deposit = ask("z-deposit", "deposit", "seat/d-1", [`pr:${PR}@${HEAD}`]);
    const pinned = { ...gate, keys: [...gate.keys, `pr:${PR}@${HEAD}`] };

    expect(read([pinned], [deposit, roundAsk("r1", "q1", [`pr:${PR}@${HEAD}`]), roundAsk("r1", "q2")]).open).toEqual(new Set(["round:r1", `hitl:${GATE}`, "deposit:seat/d-1"]));
  });
});

describe("a rounds dir holding more closed rounds than are read", () => {
  let root: string;
  let rounds: string;

  const plant = async (id: string, file: string, text: string): Promise<void> => {
    await mkdir(path.join(rounds, id), { recursive: true });
    await writeFile(path.join(rounds, id, file), text);
  };
  const withdrawn = JSON.stringify({ schema: "titan-review/withdrawn@0.1", reason: "synthetic", at: new Date(OPENED).toISOString() });
  const chatAsk: OwnerItem = {
    id: "chat:m1", sources: [{ system: "agent-chat", ref: "m1" }], kind: "decide", door: "two-way", summary: "synthetic ask", context: "", keys: [],
    personal: false, lens: "blocking-agent", unblocks: [], openedAt: new Date(OPENED).toISOString(), status: "open",
  };
  const readPush = () =>
    readPushItems({
      agents: partialFake<AgentsSource>({ broker: partialFake<AgentsSource["broker"]>({ queue: async () => [{ msgId: "m1", kind: "question", from: "seat", text: "", at: OPENED, meta: {} }] }) }),
      factory: { list: async () => ({ items: [chatAsk], gaps: [], fyiCount: 0 }) },
      inbox: { dir: path.join(root, "inbox") },
      rounds: { dir: rounds },
      shepherd: partialFake<ShepherdSource>({ list: async () => [] }),
    });

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "console-push-cap-"));
    rounds = path.join(root, "rounds");
    await Promise.all(Array.from({ length: 501 }, (_, index) => plant(`closed-${index}-r1`, "withdrawn.json", withdrawn)));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("reads the cap line as more rounds existing, so the notice goes out and the card reports no unreadable source", async () => {
    const sent: string[] = [];
    const service = createPushService({
      mode: "shadow", read: readPush, log: pushLog(path.join(root, "push.jsonl")), addresses: addressStore(path.join(root, "addresses.json")),
      sender: { send: async ({ sentence }) => (sent.push(sentence), { gone: [] }) }, logger: silentLogger, now: () => NOW,
    });

    await service.sweep();
    const status = await pushCommands(service.status)["push.status"].run({}, { warnings: [], format: "json" });

    expect(sent).toEqual(["An agent has a question"]);
    expect(status).toMatchObject({ gaps: 0, failed: false });
  });

  it("still counts a round it could not read beside the cap line", async () => {
    await plant("broken-r1", "round.json", "not json");

    expect((await readPush()).gaps).toBe(1);
  });

  it("still counts a rounds dir that cannot be listed", async () => {
    await rm(rounds, { recursive: true });
    await writeFile(rounds, "synthetic");

    expect((await readPush()).gaps).toBe(1);
  });
});

describe("a repeating alarm", () => {
  let root: string;
  let clock: number;

  const raise = (depositId: string) =>
    writeDeposit(path.join(root, "inbox"), {
      depositId, asker: "example-watch", kind: "do", door: "two-way", summary: "synthetic deploys stalled", context: "synthetic",
      command: "true", keys: [alarmKey("deploy-alarm:example")],
    });
  const readPush = () =>
    readPushItems({
      agents: partialFake<AgentsSource>({ broker: partialFake<AgentsSource["broker"]>({ queue: async () => [] }) }),
      factory: { list: async () => ({ items: [], gaps: [], fyiCount: 0 }) },
      inbox: { dir: path.join(root, "inbox") },
      rounds: { dir: path.join(root, "rounds") },
      shepherd: partialFake<ShepherdSource>({ list: async () => [] }),
    });
  /** The first 12:30 or 18:30 after the deposit, which is stamped with the real clock; both are past a gather hour. */
  const after = (time: number, hour: number) => {
    const at = new Date(time).setHours(hour, 30, 0, 0);
    return at > time + MINUTE ? at : at + 24 * 60 * MINUTE;
  };

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "console-push-alarm-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("sends one notice across two sweeps and does not call it answered", async () => {
    const sent: string[] = [];
    const service = createPushService({
      mode: "shadow", read: readPush, log: pushLog(path.join(root, "push.jsonl")), addresses: addressStore(path.join(root, "addresses.json")),
      sender: { send: async ({ sentence }) => (sent.push(sentence), { gone: [] }) }, logger: silentLogger, now: () => clock,
    });

    await raise("stall-1");
    clock = after(Date.now(), 12);
    await service.sweep();
    await raise("stall-2");
    clock = after(clock, 18);
    await service.sweep();

    expect(sent).toEqual(["Items are waiting in the inbox"]);
  });
});
