import { appendFile, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { silentLogger } from "@titan-design/daemon";
import type { BrokerEvent } from "@titan-design/chat-protocol/agents";
import { consolidate, mergeByKeys, type OwnerItem } from "@titan-design/owner-queue";
import { inboxItems, type InboxItem, type WatchRow } from "../inbox-view.js";
import { addressStore } from "./addresses.js";
import { pushItems, type PushRead } from "./items.js";
import { pushLog } from "./log.js";
import { planSweep, type PushMessage, type PushMode } from "./policy.js";
import type { PushSender } from "./sender.js";
import { createPushService, type PushService } from "./service.js";
import { pushCommands } from "./status.js";

const MINUTE = 60_000;
const OPENED = new Date(2031, 0, 6, 10, 0).getTime();
const NOW = OPENED + 2 * MINUTE;
const SECRET = "synthetic-secret-7f3a";

let dir: string;
let services: PushService[];

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "console-push-"));
  services = [];
});

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(services.map((service) => service.close()));
  await rm(dir, { recursive: true, force: true });
});

const logFile = (): string => path.join(dir, "push.jsonl");
const store = () => addressStore(path.join(dir, "addresses.json"));

function item(id: string, overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    id,
    sources: [{ system: "agent-chat", ref: id }],
    kind: "decide",
    door: "two-way",
    summary: `${SECRET} summary`,
    context: `${SECRET} context`,
    command: `${SECRET} command`,
    asker: `${SECRET}-asker`,
    keys: [],
    personal: false,
    lens: "blocking-agent",
    unblocks: [],
    openedAt: new Date(OPENED).toISOString(),
    status: "open",
    section: "blocking",
    action: { kind: "answer-chat", msgId: id },
    evidence: undefined,
    ...overrides,
  };
}

const row = (msgId: string, kind: string, meta: Record<string, string> = {}): BrokerEvent => ({ msgId, kind, from: `${SECRET}-asker`, text: `${SECRET} text`, at: OPENED, meta });

const question = (id: string): PushRead => ({ ...pushItems([item(id)], [row(id, "question")]), gaps: 0 });
const nothing: PushRead = { items: [], open: new Set(), gaps: 0 };

interface Recorded extends PushSender {
  messages: PushMessage[];
}

function recorder(send: PushSender["send"] = async () => ({ gone: [] })): Recorded {
  const messages: PushMessage[] = [];
  return {
    messages,
    send: (message, addresses, signal) => {
      messages.push(message);
      return send(message, addresses, signal);
    },
  };
}

function start(sender: PushSender | undefined, read: () => Promise<PushRead>, { mode = "shadow", now = () => NOW }: { mode?: PushMode; now?: () => number } = {}): PushService {
  const service = createPushService({ mode, read, log: pushLog(logFile()), addresses: store(), sender, logger: silentLogger, now });
  services.push(service);
  return service;
}

describe("the push service", () => {
  it("a restart between the log line and the send does not repeat the notice", async () => {
    const stuck = recorder(() => new Promise(() => undefined));
    void start(stuck, async () => question("q1")).sweep();
    await vi.waitFor(() => expect(stuck.messages).toHaveLength(1));

    const restarted = recorder();
    await start(restarted, async () => question("q1"), { now: () => NOW + 10 * MINUTE }).sweep();

    expect(restarted.messages).toEqual([]);
  });

  it("a send that fails is not sent again", async () => {
    const failing = recorder(() => Promise.reject(new Error("synthetic refusal")));
    let now = NOW;
    const service = start(failing, async () => question("q1"), { now: () => now });

    await service.sweep();
    now += 10 * MINUTE;
    await service.sweep();

    expect(failing.messages).toHaveLength(1);
  });

  it("no push carries item text, only fixed words, a random number, a count and an expiry", async () => {
    const sender = recorder();
    const inbox = [
      item("chat-1", { kind: "approve", action: { kind: "approve-chat", msgId: "chat-1" } }),
      item("chat-2"),
      item("deposit-1", { sources: [{ system: "deposit", ref: "deposit-1" }], action: { kind: "answer-deposit" }, unblocksNow: `${SECRET} unblocks` }),
    ];
    const queue = [row("chat-1", "approval_request", { source: "hook", tool_name: SECRET }), row("chat-2", "question")];
    let now = NOW;
    let shown = 1;
    const service = start(sender, async () => ({ ...pushItems(inbox.slice(0, shown), queue), gaps: 0 }), { now: () => now });

    for (shown = 1; shown <= inbox.length; shown += 1) {
      await service.sweep();
      now += 6 * MINUTE;
    }

    expect(sender.messages.map(({ sentence, waiting }) => `${sentence}, ${waiting}`)).toEqual(["An agent needs a yes or no, 1", "An agent has a question, 2", "Work is waiting for your answer, 3"]);
    for (const message of sender.messages) expect(Object.keys(message).sort()).toEqual(["expiresAt", "number", "sentence", "sound", "waiting"]);
    expect(JSON.stringify(sender.messages)).not.toMatch(/synthetic|chat-|deposit-/);
    expect(new Set(sender.messages.map((message) => message.number)).size).toBe(3);
  });

  it("an inbox with gaps sends nothing new and replaces nothing", async () => {
    const sender = recorder();
    let read = question("q1");
    let now = NOW;
    const service = start(sender, async () => read, { now: () => now });
    await service.sweep();
    now += 10 * MINUTE;

    read = { ...question("q2"), gaps: 1 };
    await service.sweep();
    expect(sender.messages).toHaveLength(1);

    read = nothing;
    await service.sweep();
    expect(sender.messages.map((message) => message.sentence)).toEqual(["An agent has a question", "Already answered"]);
  });

  it("off reads nothing, and on without a sender or a phone logs nothing", async () => {
    const read = vi.fn(async () => question("q1"));
    await start(recorder(), read, { mode: "off" }).sweep();
    await start(undefined, read, { mode: "on" }).sweep();
    await start(recorder(), read, { mode: "on" }).sweep();

    expect(read).not.toHaveBeenCalled();
    expect(await pushLog(logFile()).entries()).toEqual([]);
  });

  it("on sends to each registered phone and forgets one that is gone", async () => {
    const addresses = store();
    const dead = await addresses.add("synthetic-address-1", NOW);
    const live = await addresses.add("synthetic-address-2", NOW);
    const seen: string[][] = [];
    const sender = recorder(async (_message, targets) => {
      seen.push(targets.map((target) => target.address));
      return { gone: [dead.id] };
    });

    await start(sender, async () => question("q1"), { mode: "on" }).sweep();

    expect(seen).toEqual([["synthetic-address-1", "synthetic-address-2"]]);
    expect(await addresses.list()).toEqual([live]);
  });

  it("close ends a send that starts after it, even when the sender never settles", async () => {
    const log = pushLog(logFile());
    const service: PushService = createPushService({
      mode: "shadow", read: async () => question("q1"), addresses: store(), logger: silentLogger, now: () => NOW,
      log: { entries: log.entries, append: async (entry) => { await log.append(entry); void service.close(); } },
      sender: { send: () => new Promise(() => undefined) },
    });
    const swept = service.sweep().then(() => "ended");

    expect(await Promise.race([swept, new Promise((resolve) => setTimeout(resolve, 1000, "stuck"))])).toBe("ended");
  });

  it("sweeps once a minute, and once shortly after a burst of frames", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    const read = vi.fn(async () => ({ ...nothing, gaps: 1 }));
    const service = start(recorder(), read);
    service.start();

    for (let frame = 0; frame < 5; frame += 1) service.moved();
    vi.advanceTimersByTime(10_000);
    await service.sweep();
    expect(read).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(50_000);
    await service.sweep();
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe("the push log", () => {
  it("drops a line cut off mid-write and keeps the whole ones, in a private file", async () => {
    await start(recorder(), async () => question("q1")).sweep();
    await appendFile(logFile(), '{"type":"notice","num');

    const log = pushLog(logFile());
    expect(await log.entries()).toHaveLength(1);
    await log.append({ type: "answered", number: 7, at: NOW, waiting: 0 });

    expect(await pushLog(logFile()).entries()).toHaveLength(2);
    expect((await stat(logFile())).mode & 0o077).toBe(0);
  });

  it("a whole line that does not parse stops every push", async () => {
    await writeFile(logFile(), "not a push line\n");
    const sender = recorder();
    const service = start(sender, async () => question("q1"));

    await service.sweep();

    expect(sender.messages).toEqual([]);
    expect(service.status.last.failed).toBe(true);
    expect(await readFile(logFile(), "utf8")).toBe("not a push line\n");
  });
});

describe("which inbox items may push", () => {
  const kinds = (inbox: InboxItem[], queue: BrokerEvent[] = []) => pushItems(inbox, queue).items.map(({ keys, kind }) => `${keys.join("+")}: ${kind}`);
  const head = { repo: "example/repo", pr: 1, headSha: "a".repeat(40) };

  it("reads a prompt's source from the broker row, so an interactive session's prompt never pushes", () => {
    const prompt = (id: string) => item(id, { kind: "approve", action: { kind: "approve-chat", msgId: id } });

    expect(kinds([prompt("background"), prompt("interactive")], [row("background", "approval_request", { source: "hook" }), row("interactive", "approval_request")])).toEqual(["agent-chat:background: prompt"]);
  });

  it("gathers merge approvals, even from a deposit that says what it unblocks", () => {
    const gate = item("gate", { sources: [{ system: "hitl", ref: "gate" }], action: { kind: "owner-release", ...head } });
    const deposit = item("merge-deposit", { sources: [{ system: "deposit", ref: "merge-deposit" }], unblocksNow: "the next step", action: { kind: "owner-op", op: { kind: "merge-at-head", ...head } } });

    expect(kinds([gate, deposit])).toEqual(["hitl:gate: merge", "deposit:merge-deposit: merge"]);
  });

  it("never pushes a personal item or one the console cannot answer", () => {
    const personal = item("personal", { sources: [{ system: "deposit", ref: "personal" }], personal: true, action: { kind: "answer-deposit" } });
    const terminal = item("terminal", { sources: [{ system: "hitl", ref: "terminal" }], action: { kind: "terminal", reason: "answered elsewhere" } });

    expect(kinds([personal, terminal])).toEqual([]);
  });

  it("a chat item the broker no longer lists counts as closed", () => {
    expect(pushItems([item("q1"), item("q2")], [row("q2", "question")]).open).toEqual(new Set(["agent-chat:q2"]));
  });
});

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
  const queue = [row("m1", "question")];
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

describe("push.status", () => {
  it("counts notices and phones and names no address or item", async () => {
    await store().add(`${SECRET}-address`, NOW);
    const service = start(recorder(), async () => question("q1"));
    await service.sweep();

    const status = await pushCommands(service.status)["push.status"].run({}, { warnings: [], format: "json" });

    expect(status).toEqual({ mode: "shadow", hasSender: true, phones: 1, sweptAt: NOW, gaps: 0, failed: false, sentToday: 1, dailyLimit: 8, recent: [{ at: NOW, lane: "now", items: 1 }] });
  });

  it("answers only the mode when push is off", async () => {
    await store().add(`${SECRET}-address`, NOW);

    const status = await pushCommands(start(undefined, async () => nothing, { mode: "off" }).status)["push.status"].run({}, { warnings: [], format: "json" });

    expect(status).toEqual({ mode: "off" });
  });
});
