import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeGitHub, githubPort } from "@titan-design/github";
import { partialFake } from "@titan-design/test-kit";
import type { StepRoute } from "@titan-design/workflow";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Verbs } from "../../cli-types.js";
import { defineWorkflow, dispatchStepIds } from "../../definition.js";
import { openFactoryHost, type FactoryRoutes } from "../../host.js";
import { OWNER_GATE_POLICY } from "../../shepherd/policy.js";
import { shepherdStoreRef } from "../../shepherd/store.js";
import { factoryRoutesFor } from "../../workflows.js";
import { loadRuleFile } from "./rule-file.js";
import { liveStalledRuns } from "./rank-facts.js";
import { shadowTick } from "./tick.js";
import type { TickPorts } from "./tick-ports.js";
import { calm, enabledRules, fakeRpc, shadowHome, task } from "./tick.test-helpers.js";

/* What feeds rank v2 and the open-dep refusal from outside the lane (TP-6967). */

const NOW = "2026-11-18T12:00:00Z";

type Row = Record<string, unknown>;

interface Scene {
  tasks: Row[];
  /** Tasks only a lane's tag listing shows. */
  late?: Row[];
  /** `initiative/ID` of each archived task file. */
  archived?: string[];
  /** Digest files by name; absent, the rule file names no digest dir. */
  digests?: Record<string, string>;
  rules?: Row;
  ports?: Partial<TickPorts>;
}

async function wake({ tasks, late, archived = [], digests, rules = { rank: {} }, ports }: Scene) {
  const home = shadowHome();
  const digestDir = join(home.dir, "digests");
  if (digests) mkdirSync(digestDir);
  for (const [name, text] of Object.entries(digests ?? {})) writeFileSync(join(digestDir, name), text);
  for (const key of archived) {
    const [slug, id] = key.split("/");
    const dir = join(home.activeRoot, slug!, "tasks", "archive");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.yml`), "");
  }
  const file = join(home.dir, "dispatcher.json");
  writeFileSync(file, JSON.stringify(enabledRules(home, { bets: { source: "backlog", ...(digests && { digestDir }) }, ...rules })));
  const { fetch, commands } = fakeRpc({ tasks, bets: [], ...(late && { late }) });
  const verbs = partialFake<Verbs>({ io: { stdout: () => {}, stderr: () => {}, env: home.env }, deps: { workflows: [], routes: [], fetch, laneSignals: async () => calm } });
  const agentLanes: TickPorts["agentLanes"] = async () => ({ lanes: new Set(["alpha"]), read: "rpc" });
  const { rows } = await shadowTick({ loaded: loadRuleFile(file)!, verbs, now: new Date(NOW), wake: "w1", providers: [], ports: { agentLanes, stalledRuns: async () => [], ...ports } });
  const picks = rows.filter((row) => row.kind === "would-dispatch");
  const refused = rows.flatMap((row) => (row.kind === "refused" ? [{ task: row.task, codes: row.codes, details: row.details }] : []));
  return { wakeRow: rows[0]!, picks, refused, commands };
}

const SECTIONS = ["Standing direction", "Reasons", "Ruled out", "Taste", "Open questions", "Superseded"] as const;

function digest(sections: Partial<Record<(typeof SECTIONS)[number], string[]>>, slug = "alpha"): string {
  const front = ["---", "schema: titan-intent-digest/v1", `slug: ${slug}`, `initiative: ${slug}`, "built_from: synthetic rows", "---"];
  return [...front, ...SECTIONS.flatMap((name) => [`## ${name}`, ...(sections[name] ?? [])]), ""].join("\n");
}

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(NOW) }));
afterEach(() => void vi.useRealTimers());

describe("shadow tick owner-intent quotes", () => {
  const tasks = [task(1, { severity: "critical", estimate: 1 }), task(2, { severity: "low", estimate: 8 })];

  it("a task an owner-intent digest quotes goes first as direction tier 3", async () => {
    const { picks, wakeRow } = await wake({ tasks, digests: { "alpha.md": digest({ "Standing direction": ['- I1 2026-11-10 "do AL-2 next" (quote: msg:aaa111)'] }) } });

    expect(picks.map((row) => row.task)).toEqual(["alpha/AL-2", "alpha/AL-1"]);
    expect(picks[0]!.why!.direction).toEqual({ d: 3, source: "owner-intent" });
    expect(wakeRow).not.toHaveProperty("rank_unread");
  });

  it("the latest line that quotes a task dates it, across digests", async () => {
    const old = digest({ "Standing direction": ['- I1 2026-08-01 "do AL-2" (quote: msg:aaa111)'] }, "zeta");
    const fresh = digest({ "Standing direction": ['- I1 2026-11-10 "do AL-2" (quote: msg:bbb222)'] });

    expect((await wake({ tasks, digests: { "a.md": fresh, "z.md": old } })).picks[0]!.task).toBe("alpha/AL-2");
    expect((await wake({ tasks, digests: { "z.md": old } })).picks[0]!.task).toBe("alpha/AL-1");
  });

  it("a quote ruled out or superseded lifts nothing", async () => {
    const text = digest({
      "Standing direction": ['- I1 2026-11-09 "do AL-2" (quote: msg:aaa111) superseded-by: I2', '- I2 2026-11-10 "do the other one" (quote: msg:bbb222)'],
      "Ruled out": ['- I3 2026-11-10 "never do AL-2" (quote: msg:ccc333)'],
    });

    expect((await wake({ tasks, digests: { "alpha.md": text } })).picks.map((row) => row.why!.direction.d)).toEqual([0, 0]);
  });

  it("a digest that does not parse lifts nothing, is named on the wake row and leaves the others read", async () => {
    const good = digest({ "Standing direction": ['- I1 2026-11-10 "do AL-2" (quote: msg:aaa111)'] });

    const { picks, wakeRow } = await wake({ tasks, digests: { "bad.md": "no front matter", "good.md": good } });

    expect(picks[0]!.task).toBe("alpha/AL-2");
    expect(wakeRow).toMatchObject({ rank_unread: ["owner-intent digest bad.md"] });
  });
});

describe("shadow tick stalled runs", () => {
  const stalledRuns: TickPorts["stalledRuns"] = async () => [{ runId: "sh-one", pr: "Acme/widgets#12" }, { runId: "sh-two" }];

  it("each stalled run a task names, by pull request or run id, adds a point of unblock", async () => {
    const tasks = [task(1, { notes: "acme/widgets#120 is unrelated" }), task(2, { notes: "Frees acme/widgets#12, again acme/widgets#12, and sh-two" })];

    const { picks } = await wake({ tasks, ports: { stalledRuns } });

    expect(picks.map((row) => [row.task, row.why!.value.unblock])).toEqual([["alpha/AL-2", 2], ["alpha/AL-1", 0]]);
  });

  it("unread runs add nothing, and the wake row says so", async () => {
    const { picks, wakeRow } = await wake({ tasks: [task(1)], ports: { stalledRuns: async () => Promise.reject(new Error("store locked")) } });

    expect(picks[0]!.why!.value.unblock).toBe(0);
    expect(wakeRow).toMatchObject({ rank_unread: ["stalled runs: store locked"] });
  });

  it("a rule file without a rank block reads no stalled run", async () => {
    const read = vi.fn(stalledRuns);

    await wake({ tasks: [task(1)], rules: {}, ports: { stalledRuns: read } });

    expect(read).not.toHaveBeenCalled();
  });

  it("the live reader names the run past its phase limit and not the fresh one", async () => {
    const waiting = defineWorkflow({ name: "stalled-waiting", steps: [{ id: "ci-wait", kind: "dispatch" }], run: async (ctx) => void (await ctx.dispatch("ci-wait", "wait")) });
    const shepherd = factoryRoutesFor({ port: githubPort(fakeGitHub().wire), store: shepherdStoreRef() });
    const steps: StepRoute[] = dispatchStepIds(waiting).map((match) => ({ match, onRestart: "repeat", runner: { run: () => new Promise(() => undefined) } }));
    const routes: FactoryRoutes = Object.assign(steps, { database: shepherd.database, shepherd: shepherd.shepherd });
    const host = openFactoryHost({ dbPath: ":memory:", workflows: [waiting], routes });
    try {
      const runs: string[] = [];
      for (const [pr, minutes] of [[7, 90], [8, 1]] as const) {
        vi.setSystemTime(Date.parse(NOW) - minutes * 60_000);
        const runId = host.runtime.start("stalled-waiting");
        routes.shepherd!.store.get().register({ repo: "acme/widgets", pr, runId, task: `demo/${pr}`, implementer: "impl-a", policy: OWNER_GATE_POLICY });
        await vi.waitFor(() => expect(host.runtime.status(runId)?.activeSteps["ci-wait"]).toBeDefined());
        runs.push(runId);
      }
      vi.setSystemTime(Date.parse(NOW));

      const stalled = await liveStalledRuns(partialFake<Verbs>({ withHost: async (fn) => void (await fn(host, routes)) }))();

      expect(stalled).toEqual([{ runId: runs[0], pr: "acme/widgets#7" }]);
    } finally {
      host.close();
    }
  });
});

describe("shadow tick deps", () => {
  it("an open task outside the tag lane that waits on a lane task counts as its dependent", async () => {
    const outside = task(3, { tags: ["lane-b"], dep: ["AL-2"] });
    const tagged = task(4, { tags: ["lane-b", "blocked-by:AL-2"] });

    const { picks } = await wake({ tasks: [task(1), task(2), outside, tagged] });

    expect(picks.map((row) => [row.task, row.why!.value.unblock])).toEqual([["alpha/AL-2", 4], ["alpha/AL-1", 0]]);
  });

  it("a task with an open dep is refused as open-dep and names it", async () => {
    const { picks, refused } = await wake({ tasks: [task(1, { tags: ["lane-b"] }), task(2, { dep: ["AL-1"] }), task(3)] });

    expect(picks.map((row) => row.task)).toEqual(["alpha/AL-3"]);
    expect(refused).toEqual([{ task: "alpha/AL-2", codes: ["open-dep"], details: ["waits on open AL-1"] }]);
  });

  it("an open dep on another initiative refuses its task when no other task has a dep, though the daemon has no unblocked filter", async () => {
    const { picks, refused } = await wake({ tasks: [task(1, { dep: ["ZZ-9"] }), task(9, { id: "ZZ-9", slug: "zeta" })] });

    expect(picks).toEqual([]);
    expect(refused).toEqual([{ task: "alpha/AL-1", codes: ["open-dep"], details: ["waits on open ZZ-9"] }]);
  });

  it.each([
    ["does not parse as a task", { title: undefined }],
    ["has a status that is neither open nor closed", { status: "waiting" }],
  ])("a dep that %s refuses its task", async (_, fields) => {
    const { refused } = await wake({ tasks: [task(1, { dep: ["AL-5"] }), task(5, { tags: [], ...fields })] });

    expect(refused).toMatchObject([{ task: "alpha/AL-1", codes: ["open-dep"], details: ["waits on open AL-5"] }]);
  });

  it("a candidate filed after the initiative's backlog was read is still judged on its deps", async () => {
    const { picks, refused } = await wake({ tasks: [task(1)], late: [task(2, { dep: ["AL-1"] })] });

    expect(picks.map((row) => row.task)).toEqual(["alpha/AL-1"]);
    expect(refused).toMatchObject([{ task: "alpha/AL-2", codes: ["open-dep"] }]);
  });

  it("closed and archived deps pass, and an id found nowhere refuses", async () => {
    const tasks = [task(1, { dep: ["AL-7", "ZZ-3"] }), task(2, { dep: ["AL-7", "AL-90"] }), task(7, { status: "done" })];

    const { picks, refused } = await wake({ tasks, archived: ["zeta/ZZ-3"] });

    expect(picks.map((row) => row.task)).toEqual(["alpha/AL-1"]);
    expect(refused).toEqual([{ task: "alpha/AL-2", codes: ["open-dep"], details: ["waits on AL-90, not shown to be closed"] }]);
  });

  it("an id filed closed in one initiative and open in another counts as open", async () => {
    const twins = [task(7, { slug: "zeta" }), task(7, { status: "done" })];

    for (const pair of [twins, [...twins].reverse()]) {
      expect((await wake({ tasks: [task(1, { dep: ["AL-7"] }), ...pair] })).refused).toMatchObject([{ task: "alpha/AL-1", codes: ["open-dep"] }]);
    }
  });

  it("an open dep refuses under the selected basis and without a rank block too", async () => {
    const { refused } = await wake({ tasks: [task(1, { tags: ["lane-b"] }), task(2, { dep: ["AL-1"] })], rules: { bets: { source: "selected" }, relax: ["bet-field"] } });

    expect(refused).toMatchObject([{ task: "alpha/AL-2", codes: ["bet-not-selected", "open-dep"] }]);
  });

  it("two lanes of one initiative read its backlog once", async () => {
    const lanes = [{ initiative: "alpha", tag: "lane-a" }, { initiative: "alpha", tag: "lane-b" }];
    const one = await wake({ tasks: [task(1)] });
    const two = await wake({ tasks: [task(1)], rules: { rank: {}, lanes } });
    const lists = [one, two].map(({ commands }) => commands.filter((command) => command === "task.list").length);

    // Each lane lists its own tasks twice; the initiative's open list is read once a wake.
    expect(lists).toEqual([3, 5]);
  });
});
