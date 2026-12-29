import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { BetSchema } from "@titan-design/pm";
import { writePlanRecord } from "@titan-design/pm/node";
import { partialFake } from "@titan-design/test-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { EXIT } from "../../cli.js";
import type { Verbs } from "../../cli-types.js";
import { loadRuleFile } from "./rule-file.js";
import { shadowTick } from "./tick.js";
import { calm, enabledRules, fakeRpc, readRows, selectedBet, shadowHome, shadowTickCli, task, wiredPorts } from "./tick.test-helpers.js";

/*
 * The tick under the rule file's selection policy (TP-5755 S3): the relax list, the plan-read fallback for a daemon
 * without `plan.*` (amendment A6), and the owner-only lane refusal (amendment A7).
 */

const NOW = "2026-11-18T12:00:00Z";

const bet = selectedBet(1, 1, ["alpha/AL-1", "alpha/AL-2"]);

function homeWith(extra: Record<string, unknown> = {}) {
  const home = shadowHome();
  writeFileSync(join(home.dir, "dispatcher.json"), JSON.stringify(enabledRules(home, extra)));
  return home;
}

const rowsOf = (home: { shadowDir: string }) => readRows(home.shadowDir)[0]!.rows;

/** Answers `task.list` and fails every `plan.*` the way a network fault does. */
function planDown(tasks: Record<string, unknown>[]): typeof globalThis.fetch {
  const served = fakeRpc({ tasks, bets: [] }).fetch;
  const fetch: typeof globalThis.fetch = async (url, init) => {
    if (String(url).includes("/rpc/plan.")) throw new TypeError("fetch failed");
    return served(url, init);
  };
  return fetch;
}

describe("shadow tick plan read", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(NOW) }));
  afterEach(() => void vi.useRealTimers());

  it("labels the wake rpc when the daemon serves plan.*", async () => {
    const home = homeWith();

    await shadowTickCli(home, fakeRpc({ tasks: [task(1)], bets: [bet] }).fetch);

    expect(rowsOf(home)[0]).toMatchObject({ kind: "wake", plan_read: "rpc" });
  });

  it("an Unknown command answer falls back to the plan store and labels the wake file", async () => {
    const home = homeWith();
    await writePlanRecord(home.activeRoot, "bet", BetSchema.parse(bet));

    const { code } = await shadowTickCli(home, fakeRpc({ tasks: [task(1)], bets: [], plan: "unknown" }).fetch);

    expect(code).toBe(EXIT.OK);
    expect(rowsOf(home).map((row) => [row.kind, row.task ?? null])).toEqual([
      ["wake", null],
      ["would-dispatch", "alpha/AL-1"],
    ]);
    expect(rowsOf(home)[0]).toMatchObject({ plan_read: "file" });
  });

  it("an absent plan folder under the fallback reads as no bets, not as an error", async () => {
    const home = homeWith();

    const { code } = await shadowTickCli(home, fakeRpc({ tasks: [task(1)], bets: [], plan: "unknown" }).fetch);

    expect(code).toBe(EXIT.OK);
    expect(rowsOf(home).slice(1)).toEqual([expect.objectContaining({ kind: "refused", task: "alpha/AL-1", codes: ["bet-not-selected"] })]);
  });

  it("a network failure on plan.* does not fall back: the lane fails closed and the tick exits 69", async () => {
    const home = homeWith();
    await writePlanRecord(home.activeRoot, "bet", BetSchema.parse(bet));

    const { code } = await shadowTickCli(home, planDown([task(1)]));

    expect(code).toBe(EXIT.UNAVAILABLE);
    expect(rowsOf(home).slice(1)).toEqual([expect.objectContaining({ kind: "refused", task: null, codes: ["signal-unreadable"] })]);
    expect(rowsOf(home)[0]).not.toHaveProperty("plan_read");
  });
});

/** `fetch` that records the slug of every `task.list` it forwards. */
function slugRecording(fetch: typeof globalThis.fetch): { fetch: typeof globalThis.fetch; slugs: string[] } {
  const slugs: string[] = [];
  const recording: typeof globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/rpc/task.list")) slugs.push(z.object({ slug: z.string() }).parse(JSON.parse(String(init?.body))).slug);
    return fetch(url, init);
  };
  return { fetch: recording, slugs };
}

describe("shadow tick owner-only lanes", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(NOW) }));
  afterEach(() => void vi.useRealTimers());

  it("a lane whose initiative active-work withholds from agents writes one refused row and reads none of its tasks", async () => {
    const home = homeWith({ lanes: [{ initiative: "private-notes", tag: null }, { initiative: "alpha", tag: "lane-a" }] });
    const inventory = [{ slug: "alpha", withheld_from_agents: false }, { slug: "private-notes", withheld_from_agents: true }];
    const reads = slugRecording(fakeRpc({ tasks: [task(1)], bets: [bet], inventory }).fetch);

    await shadowTickCli(home, reads.fetch);

    expect(rowsOf(home).filter((row) => JSON.stringify(row.lane ?? null).includes('"private-notes"'))).toEqual([
      expect.objectContaining({ kind: "refused", task: null, stage: "eligibility", codes: ["owner-only-initiative"] }),
    ]);
    expect(reads.slugs).not.toHaveLength(0);
    expect(new Set(reads.slugs)).toEqual(new Set(["alpha"]));
  });

  it("an initiative missing its verdict, as from an older daemon, is refused and none of its tasks is read", async () => {
    const home = homeWith();
    const rpc = fakeRpc({ tasks: [task(1)], bets: [bet], inventory: [{ slug: "alpha" }] });

    await shadowTickCli(home, rpc.fetch);

    expect(rowsOf(home).slice(1).map((row) => row.codes)).toEqual([["owner-only-initiative"]]);
    expect(rpc.commands).toEqual(["inventory"]);
  });

  it("an unread inventory fails every lane closed and exits unavailable", async () => {
    const home = homeWith();
    const rpc = fakeRpc({ tasks: [task(1)], bets: [bet] });
    const failing = (async (url, init) => (String(url).endsWith("/rpc/inventory") ? Promise.reject(new Error("daemon down")) : rpc.fetch(url, init))) as typeof globalThis.fetch;

    const { code } = await shadowTickCli(home, failing);

    expect(code).toBe(EXIT.UNAVAILABLE);
    expect(rowsOf(home).slice(1)).toEqual([expect.objectContaining({ task: null, codes: ["signal-unreadable"] })]);
    expect(rpc.commands).toEqual([]);
  });
});

describe("shadow tick selection policy", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(NOW) }));
  afterEach(() => void vi.useRealTimers());

  it("a relaxed pass would dispatch with its relaxations and the strict codes on the row", async () => {
    const home = homeWith({ relax: ["bet-field", "no-fold"] });

    await shadowTickCli(home, fakeRpc({ tasks: [task(1, { bet: undefined, fold: undefined })], bets: [bet] }).fetch);

    expect(rowsOf(home)[1]).toMatchObject({ kind: "would-dispatch", task: "alpha/AL-1", bet: "alpha/B1", relaxed: ["bet-field", "no-fold"], strict_codes: ["no-bet", "no-fold"] });
  });

  it("a follow-up from a stopped PR is refused through the stopped-PR port, and an unread port fails closed", async () => {
    const home = homeWith();
    const loaded = loadRuleFile(join(home.dir, "dispatcher.json"))!;
    const followUp = task(1, { source: "follow-up", severity: "high", source_ref: { from_pr: "acme/widgets#12", from_task: "AL-9" } });
    const verbs = partialFake<Verbs>({ io: { stdout: () => {}, stderr: () => {}, env: home.env }, deps: { workflows: [], routes: [], fetch: fakeRpc({ tasks: [followUp, task(2)], bets: [bet] }).fetch, laneSignals: async () => calm } });
    const input = { loaded, verbs, now: new Date(NOW), wake: "w", providers: [] };
    const asked: string[][] = [];

    const stopped = await shadowTick({ ...input, ports: { ...wiredPorts, stoppedPrs: async (prs) => (asked.push([...prs]), new Set(["acme/widgets#12"])) } });
    const unread = await shadowTick({ ...input, ports: { ...wiredPorts, stoppedPrs: async () => Promise.reject(new Error("store locked")) } });

    expect(asked).toEqual([["acme/widgets#12"]]);
    expect(stopped.rows.slice(1).map((row) => (row.kind === "wake" ? [] : [row.kind, row.task, row.kind === "refused" ? row.codes : []]))).toEqual([
      ["refused", "alpha/AL-1", ["intake-from-stopped-pr"]],
      ["would-dispatch", "alpha/AL-2", []],
    ]);
    expect(unread.rows[1]).toMatchObject({ task: "alpha/AL-1", codes: ["signal-unreadable"] });
  });
});

describe("shadow tick rank block", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(NOW) }));
  afterEach(() => void vi.useRealTimers());

  const tasks = [task(1, { severity: "low", estimate: 1 }), task(2, { severity: "high", estimate: 8 })];

  async function ranked(extra: Record<string, unknown>) {
    const home = homeWith();
    // One shadow dir for every run, so only the rank block can change the hash.
    const file = join(home.dir, "dispatcher.json");
    writeFileSync(file, JSON.stringify(enabledRules("/synthetic/shadow", extra)));
    const verbs = partialFake<Verbs>({ io: { stdout: () => {}, stderr: () => {}, env: home.env }, deps: { workflows: [], routes: [], fetch: fakeRpc({ tasks, bets: [bet] }).fetch, laneSignals: async () => calm } });
    const { rows } = await shadowTick({ loaded: loadRuleFile(file)!, verbs, now: new Date(NOW), wake: "w1", providers: [], ports: { ...wiredPorts, agentLanes: async () => ({ lanes: new Set(["alpha"]), read: "rpc" }) } });
    const picks = rows.filter((row) => row.kind === "would-dispatch");
    return { hash: rows.flatMap((row) => (row.kind === "wake" ? [row.rule_hash] : []))[0], picks };
  }

  it("changing a rank weight in the rule file changes the wake's rule_hash and the order", async () => {
    const starting = await ranked({ rank: {} });
    const heavier = await ranked({ rank: { severity: { high: 80 } } });

    expect(starting.picks.map((row) => row.task)).toEqual(["alpha/AL-1", "alpha/AL-2"]);
    expect(heavier.picks.map((row) => row.task)).toEqual(["alpha/AL-2", "alpha/AL-1"]);
    expect(heavier.hash).not.toBe(starting.hash);
    expect(heavier.picks[0]!.why).toMatchObject({ direction: { d: 3, source: "selected-bet" }, value: { severity: 80 }, cost: { estimate: 8, risk: 1 } });
  });

  it("a rule file without a rank block writes no why", async () => {
    const { picks } = await ranked({});

    expect(picks).toHaveLength(2);
    expect(picks.every((row) => !("why" in row))).toBe(true);
  });
});
