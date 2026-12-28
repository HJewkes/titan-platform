import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { partialFake } from "@titan-design/test-kit";
import { askKey, consolidate, depositItemId, prKey, type OwnerItem, type OwnerItemDeposit } from "@titan-design/owner-queue";
import { depositFileName, readAnswer, withdrawnFileName, writeAnswer, writeDeposit } from "@titan-design/owner-queue/spool";
import { restoreDeposit, withdrawDeposit } from "@titan-design/owner-queue/withdraw";
import { spoolQueueItems } from "./approval-items.js";
import { createDecisionLog, type DecisionLog, type HumanOnly } from "./decision-log.js";
import { sweepDeposits as sweepWith } from "./deposit-by-rec.js";
import type { WatchRow } from "./inbox-view.js";

const ASKER = "seat-alpha";
const HOUR = 3_600_000;
const SHA = "a".repeat(40);
const ROW = z.record(z.string(), z.unknown());

let dir: string;
const stateDir = () => path.join(dir, "state");
const inboxDir = () => path.join(dir, "deposits");
const idOf = (depositId = "pick-colour") => depositItemId(ASKER, depositId);

const known = (...initiatives: string[]) => async (): Promise<HumanOnly> => ({ known: true, initiatives: new Set(initiatives), shown: new Set(["sample-site"]) });
type SweepOptions = Parameters<typeof sweepWith>[0];
type Sources = SweepOptions["sources"];

/** An owner queue with an empty factory and rounds dir, no live heads, and this test's spool. */
const sourcesWith = (overrides: Partial<Sources> = {}): Sources => ({
  factory: { list: async () => ({ items: [], gaps: [] }) },
  rounds: { dir: path.join(dir, "rounds") },
  inbox: { dir: inboxDir() },
  shepherd: { list: async () => [] },
  ...overrides,
});
const sweepDeposits = (options: Partial<SweepOptions>) => sweepWith({ stateDir: stateDir(), sources: sourcesWith(), humanOnly: known(), ...options });
const OWNER = { class: "owner-remote", id: "titan-console", channel: "console:inbox" };

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "deposit-by-rec-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function deposit(overrides: Partial<OwnerItemDeposit> = {}): OwnerItemDeposit {
  return {
    depositId: "pick-colour",
    asker: ASKER,
    kind: "decide",
    door: "two-way",
    summary: "Which accent colour should the sample page use?",
    context: "Two palettes scored the same in the synthetic contrast check.",
    options: [
      { id: "teal", label: "Teal" },
      { id: "amber", label: "Amber" },
    ],
    recommended: { optionId: "amber", by: ASKER, rationale: "Higher contrast on dark" },
    ...overrides,
  };
}

/** Files a deposit and runs the pass that first sees it, so its wait starts at the returned time. */
async function file(overrides: Partial<OwnerItemDeposit> = {}): Promise<number> {
  await writeDeposit(inboxDir(), deposit(overrides));
  const [item] = (await spoolQueueItems(inboxDir())).open.filter((each) => each.id === idOf(overrides.depositId));
  const opened = Date.parse(item?.openedAt ?? "");
  await sweepDeposits({ now: () => opened });
  return opened;
}

async function setPolicy(policy: Record<string, unknown>): Promise<void> {
  await writeFile(path.join(stateDir(), "auto-by-rec-policy.json"), JSON.stringify({ schema: "titan/auto-by-rec-policy@1", ...policy }));
}

async function rows(): Promise<Array<Record<string, unknown>>> {
  const text = await readFile(path.join(stateDir(), "auto-by-rec.jsonl"), "utf8").catch(() => "");
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => ROW.parse(JSON.parse(line)));
}

function recordingLog(): DecisionLog & { calls: unknown[][] } {
  const calls: unknown[][] = [];
  return { calls, record: async (...args) => (calls.push(args), { ledger: "written", decisions: "not-configured" }) };
}

async function live(): Promise<void> {
  await mkdir(stateDir(), { recursive: true });
  await setPolicy({ mode: "live" });
}

describe("deposit by-rec sweep, live", () => {
  beforeEach(live);

  it("decides a deposit silent 24 h once, as the automation, and the asker reads the answer", async () => {
    const opened = await file();
    const decisionLog = recordingLog();
    const sweep = () => sweepDeposits({ decisionLog, now: () => opened + 24 * HOUR });

    const first = await sweep();
    const second = await sweep();

    expect(first.outcomes).toEqual([{ id: idOf(), result: "resolved" }]);
    expect(second.outcomes).toEqual([]);
    expect(await readAnswer(inboxDir(), idOf())).toMatchObject({ optionId: "amber", by: { class: "automation", id: "auto-by-rec", channel: "console-sweep" } });
    expect(decisionLog.calls).toHaveLength(1);
    expect((await spoolQueueItems(inboxDir())).answered.map(({ status }) => status)).toEqual(["decided"]);
    const [row, ...more] = await rows();
    expect(more).toEqual([]);
    expect(row).toMatchObject({ schema: "titan/auto-by-rec@1", mode: "live", result: "resolved", subject: { source: "deposit", id: idOf() }, recommendation: { answer: "amber", rationale: "Higher contrast on dark" } });
  });

  it("leaves a deposit at 23 h 59 m open", async () => {
    const opened = await file();

    const report = await sweepDeposits({ now: () => opened + 24 * HOUR - 60_000 });

    expect(report.outcomes).toEqual([{ id: idOf(), result: "skipped", reason: "too-early" }]);
    expect(await readAnswer(inboxDir(), idOf())).toBeUndefined();
  });

  it("takes the default at the asker's own apply-default 6 h", async () => {
    const opened = await file({ default: "amber", onSilence: { action: "apply-default", afterHours: 6 } });

    const early = await sweepDeposits({ now: () => opened + 6 * HOUR - 1 });
    const due = await sweepDeposits({ now: () => opened + 6 * HOUR });

    expect(early.outcomes.map(({ result }) => result)).toEqual(["skipped"]);
    expect(due.outcomes).toEqual([{ id: idOf(), result: "resolved" }]);
  });

  it("never overwrites an answer the owner filed first", async () => {
    const opened = await file();
    await writeAnswer(inboxDir(), idOf(), { optionId: "teal", by: { class: "owner-remote", id: "titan-console", channel: "console:inbox" }, at: new Date(opened).toISOString() });

    const report = await sweepDeposits({ now: () => opened + 48 * HOUR });

    expect(report.outcomes).toEqual([]);
    expect(await readAnswer(inboxDir(), idOf())).toMatchObject({ optionId: "teal" });
  });

  it("leaves a deposit that lapsed before its wait unanswered", async () => {
    const opened = await file({ expiresAt: new Date(Date.now() + HOUR).toISOString() });

    const report = await sweepDeposits({ now: () => opened + 24 * HOUR });

    expect(report.outcomes).toEqual([{ id: idOf(), result: "skipped", reason: "expired" }]);
    expect(await readAnswer(inboxDir(), idOf())).toBeUndefined();
    expect(await rows()).toEqual([]);
  });

  it("answers nothing while a withdrawal marker is malformed", async () => {
    const opened = await file();
    await writeFile(path.join(inboxDir(), withdrawnFileName(idOf())), "{not json");

    const report = await sweepDeposits({ now: () => opened + 48 * HOUR });

    expect(report).toMatchObject({ outcomes: [], gaps: [`spool: ${idOf()}: its withdrawal file is malformed`] });
    expect(await readAnswer(inboxDir(), idOf())).toBeUndefined();
    expect(await rows()).toEqual([]);
  });

  const exclusions: Array<[string, Partial<OwnerItemDeposit>, string]> = [
    ["onSilence wait", { onSilence: { action: "wait" } }, "floor:on-silence-wait"],
    ["a one-way door", { door: "one-way", irreversible: "Deletes the sample archive", onSilence: { action: "wait" } }, "floor:one-way"],
    ["an irreversible deposit", { irreversible: "Sends the sample mail" }, "floor:irreversible"],
    ["a deposit op", { kind: "approve", op: { kind: "close-pr", repo: "example/sample", pr: 7, headSha: SHA } }, "floor:owner-op"],
    ["a do step", { kind: "do" }, "floor:not-a-decision"],
    ["a personal item", { personal: true }, "floor:personal"],
    ["an operator-audience item", { audience: "operator" }, "floor:operator-audience"],
    ["no recommendation", { recommended: undefined }, "floor:no-recommendation"],
    ["no options", { options: undefined }, "floor:answer-unsound"],
    ["an anchor on a guard file", { anchors: ["head/packages/authority/src/table.json#L1"], pins: { repo: "example/sample", head: SHA } }, "floor:guard-path"],
    ["a guard file named in the text", { context: "Raises the cap in packages/authority/src/table.json from 3 to 5." }, "floor:guard-path"],
    ["a guard file as evidence", { evidenceRef: "https://github.com/example/sample/blob/main/.github/workflows/release.yml" }, "floor:guard-path"],
    ["an amount in the rationale", { recommended: { optionId: "amber", by: ASKER, rationale: "It costs only $40 a month" } }, "floor:money"],
    ["an amount in the command", { command: "buy-plan --cap '$40'" }, "floor:money"],
    ["a dollar amount", { context: "The sample plan costs $40 a month." }, "floor:money"],
  ];

  it.each(exclusions)("skips %s with a reason and files no answer", async (_name, overrides, reason) => {
    const opened = await file(overrides);

    const report = await sweepDeposits({ now: () => opened + 48 * HOUR });

    expect(report.outcomes).toEqual([{ id: idOf(), result: "skipped", reason }]);
    expect(await readAnswer(inboxDir(), idOf())).toBeUndefined();
    expect(await rows()).toEqual([]);
  });

  it("leaves the owner's one-way item in the queue when it shares the answered deposit's ask key", async () => {
    const keys = [askKey("shared/colour")];
    await file({ depositId: "delete-archive", summary: "Delete the sample archive?", door: "one-way", irreversible: "Deletes the sample archive", onSilence: { action: "wait" }, keys });
    const opened = await file({ keys });

    const report = await sweepDeposits({ now: () => opened + 24 * HOUR });
    const { open, answered } = await spoolQueueItems(inboxDir());
    const flow = consolidate(open, { answered });

    expect(report.outcomes).toContainEqual({ id: idOf(), result: "resolved" });
    expect(flow.order.map(({ id }) => id)).toEqual([idOf("delete-archive")]);
    expect(flow.dropped).toEqual([]);
  });

  it("ledgers the answer as the decider's, not the owner's, with the automation named", async () => {
    const opened = await file();
    const decisionLog = createDecisionLog({ stateDir: stateDir(), decisionsFile: null, humanOnly: async () => ({ known: true, initiatives: new Set() }) });

    await sweepDeposits({ decisionLog, now: () => opened + 24 * HOUR });

    const [ledger] = (await readFile(path.join(stateDir(), "answers.jsonl"), "utf8")).split("\n").map((line) => (line ? ROW.parse(JSON.parse(line)) : null));
    expect(ledger).toMatchObject({ answered_by: "decider", answer: "Amber", by: { class: "automation", id: "auto-by-rec" } });
  });
});

describe("deposit by-rec sweep, shadow and off", () => {
  it("writes one would-resolve row and no answer when no policy file exists", async () => {
    const opened = await file();
    const sweep = () => sweepDeposits({ now: () => opened + 24 * HOUR });

    const first = await sweep();
    const second = await sweep();

    expect(first).toMatchObject({ mode: "shadow", outcomes: [{ id: idOf(), result: "would-resolve" }] });
    expect(second.outcomes).toEqual([{ id: idOf(), result: "already" }]);
    expect(await readAnswer(inboxDir(), idOf())).toBeUndefined();
    expect((await rows()).map(({ mode, result }) => [mode, result])).toEqual([["shadow", "would-resolve"]]);
  });

  it("does nothing when the policy says off", async () => {
    const opened = await file();
    await mkdir(stateDir(), { recursive: true });
    await setPolicy({ mode: "off" });

    const report = await sweepDeposits({ now: () => opened + 48 * HOUR });

    expect(report).toEqual({ mode: "off", outcomes: [], gaps: [] });
    expect(await rows()).toEqual([]);
  });

  it("turns off, with a gap, when the policy file does not parse", async () => {
    const opened = await file();
    await mkdir(stateDir(), { recursive: true });
    await setPolicy({ mode: "live", allow: ["g10-hold"] });

    const report = await sweepDeposits({ now: () => opened + 48 * HOUR });

    expect(report.mode).toBe("off");
    expect(report.gaps).toEqual(["auto-by-rec-policy.json could not be read; the deposit sweep is off"]);
    expect(await readAnswer(inboxDir(), idOf())).toBeUndefined();
  });
});

describe("deposit by-rec sweep, human-only initiatives", () => {
  const withheld: Array<[string, Partial<OwnerItemDeposit>, SweepOptions["humanOnly"], string]> = [
    ["a human-only initiative", { initiative: "garden-plan" }, known("garden-plan"), "human-only-initiative"],
    ["an initiative active-work never listed", { initiative: "unlisted" }, known(), "human-only-initiative"],
    ["an unknown human-only list", {}, async () => ({ known: false }), "human-only unknown"],
    ["a human-only reader that throws", {}, () => Promise.reject(new Error("down")), "human-only unknown"],
  ];

  it.each(["live", "shadow"].flatMap((mode) => withheld.map((each) => [mode, ...each] as const)))("in %s, writes no answer and no row for %s", async (mode, _name, overrides, humanOnly, reason) => {
    const opened = await file(overrides);
    await mkdir(stateDir(), { recursive: true });
    await setPolicy({ mode });

    const report = await sweepDeposits({ humanOnly, now: () => opened + 48 * HOUR });

    expect(report.outcomes).toEqual([{ id: idOf(), result: "skipped", reason }]);
    expect(await readAnswer(inboxDir(), idOf())).toBeUndefined();
    expect(await rows()).toEqual([]);
  });

  it("answers a deposit of an initiative agents may see", async () => {
    const opened = await file({ initiative: "sample-site" });
    await live();

    const report = await sweepDeposits({ humanOnly: known("garden-plan"), now: () => opened + 24 * HOUR });

    expect(report.outcomes).toEqual([{ id: idOf(), result: "resolved" }]);
  });
});

describe("deposit by-rec sweep, the owner's own queue", () => {
  beforeEach(live);

  const untouched = async (depositId?: string) => {
    expect(await readAnswer(inboxDir(), idOf(depositId))).toBeUndefined();
    expect(await rows()).toEqual([]);
  };

  it("never answers a deposit whose ask key the owner answered on another", async () => {
    const keys = [askKey("shared/colour")];
    await file({ depositId: "first-ask", keys });
    const opened = await file({ keys });
    await writeAnswer(inboxDir(), idOf("first-ask"), { optionId: "teal", by: OWNER, at: new Date(opened + HOUR).toISOString() });

    const report = await sweepDeposits({ now: () => opened + 25 * HOUR });

    expect(report).toMatchObject({ outcomes: [], gaps: [] });
    await untouched();
  });

  it("never answers a deposit pinned to a superseded head", async () => {
    const list = async () => [partialFake<WatchRow>({ repo: "example/sample", pr: 7, headSha: "b".repeat(40) })];
    const opened = await file({ kind: "approve", keys: [prKey("example/sample", 7, SHA)] });

    const report = await sweepDeposits({ sources: sourcesWith({ shepherd: { list } }), now: () => opened + 48 * HOUR });

    expect(report).toMatchObject({ outcomes: [], gaps: [] });
    await untouched();
  });

  it("starts the wait again when a withdrawn deposit is restored, even between two passes", async () => {
    const opened = await file();
    const as = { as: ASKER, actor: ASKER };
    await withdrawDeposit(inboxDir(), idOf(), { ...as, reason: "obsolete", now: new Date(opened + 1) });
    await restoreDeposit(inboxDir(), idOf(), { ...as, now: new Date(opened + 25 * HOUR) });

    const early = await sweepDeposits({ now: () => opened + 25 * HOUR });
    const due = await sweepDeposits({ now: () => opened + 49 * HOUR });

    expect(early.outcomes).toEqual([{ id: idOf(), result: "skipped", reason: "too-early" }]);
    expect(due.outcomes).toEqual([{ id: idOf(), result: "resolved" }]);
  });

  it("starts the wait of a repeated alarm when it comes out from behind the newer one", async () => {
    const keys = ["alarm:sample-check"];
    const earlier = new Date((await file({ keys })) - HOUR);
    await utimes(path.join(inboxDir(), depositFileName(ASKER, "pick-colour")), earlier, earlier);
    const opened = await file({ depositId: "newer-alarm", keys });
    await sweepDeposits({ now: () => opened + HOUR });
    await writeAnswer(inboxDir(), idOf("newer-alarm"), { optionId: "teal", by: OWNER, at: new Date(opened + 25 * HOUR).toISOString() });

    const report = await sweepDeposits({ now: () => opened + 25 * HOUR });

    expect(report.outcomes).toEqual([{ id: idOf(), result: "skipped", reason: "too-early" }]);
  });

  it("leaves a row that merged two deposits to the owner", async () => {
    const keys = ["task:sample/S-1"];
    await file({ depositId: "delete-archive", summary: "Delete the sample archive?", door: "one-way", irreversible: "Deletes the sample archive", keys });
    const opened = await file({ keys });

    const report = await sweepDeposits({ now: () => opened + 48 * HOUR });

    expect(report).toMatchObject({ outcomes: [], gaps: [] });
    await untouched();
  });

  const down = async (): Promise<never> => Promise.reject(new Error("down"));
  const unread: Array<[string, () => Partial<Sources> | Promise<Partial<Sources>>, string]> = [
    ["the live heads", () => ({ shepherd: { list: down } }), "the owner's queue could not be read: down"],
    ["the factory", () => ({ factory: { list: down } }), "factory: down"],
    ["a factory source", () => ({ factory: { list: async () => ({ items: new Array<OwnerItem>(), gaps: ["hitl: down"] }) } }), "factory: hitl: down"],
    ["the rounds dir", async () => (await writeFile(path.join(dir, "rounds"), ""), {}), "rounds: the rounds dir could not be read"],
    ["the withdrawal log", async () => (await writeFile(path.join(inboxDir(), "withdrawals.jsonl"), "{}\n"), {}), "the owner's queue could not be read: "],
  ];

  it.each(unread)("answers nothing, with a gap, when %s cannot be read", async (_name, broken, gap) => {
    const opened = await file();
    const sources = sourcesWith(await broken());

    const report = await sweepDeposits({ sources, now: () => opened + 48 * HOUR });

    expect(report.outcomes).toEqual([]);
    expect(report.gaps).toEqual([expect.stringContaining(gap)]);
    await untouched();
  });
});
