import { fakeGitHub, fakeSha, githubPort, type FakeGitHub, type GitHubPort, type HeadRef } from "@titan-design/github";
import { openDatabase, runMigrations } from "@titan-design/store-sqlite";
import { describe, expect, it, vi } from "vitest";
import { holdSlotsMigration, lastSliceMigration } from "./store-migrations.js";
import { shepherdEventMigration } from "./events.js";
import { freshReviewerBase, runCleanup, SH_CLEANUP_GIVE_UP_MS, SH_CLEANUP_RETRY_MS, type MergedPr } from "./cleanup.js";
import { DispatchError, type AgentRow } from "@titan-design/agent-dispatch";
import { createRosterReader } from "./roster.js";
import { agentChatCleanupAgents, activeWorkTasks, type AgentChatCalls } from "./cleanup-ports.js";
import { LEAKY_MESSAGE, expectNoLeak } from "../test-support/leak.js";
import { OWNER_GATE_POLICY } from "./policy.js";
import type { EffectivePolicy } from "./policy-schema.js";
import { holdReviewerMigration, holdSatisfiedMigration, lineageMigration, shepherdMigration, ShepherdStore, sliceMigration, type RegistrationInput, type ShepherdStoreRef } from "./store.js";
import type { CleanupAgent, CleanupAgents, CleanupPorts, CleanupTasks, TaskSlicing, TaskState } from "./ports.js";

const REPO = "octo/demo";
const RUN = "run-1";
const IMPLEMENTER = "impl-a";
const STANDING = "rv-octo-demo-1";
const base: RegistrationInput = { repo: REPO, pr: 1, runId: RUN, task: "demo/TP-1", implementer: IMPLEMENTER, policy: OWNER_GATE_POLICY };

function storeRef(registration: RegistrationInput | undefined = base): { ref: ShepherdStoreRef; store: ShepherdStore } {
  const db = openDatabase(":memory:");
  runMigrations(db, [shepherdMigration(4), lineageMigration(5), sliceMigration(8), holdReviewerMigration(9), holdSatisfiedMigration(11), shepherdEventMigration(16), holdSlotsMigration(19), lastSliceMigration(43)]);
  const store = new ShepherdStore(db, () => 0);
  store.register(registration);
  return { store, ref: { get: () => store, bind: () => () => undefined } };
}

interface FakeAgent {
  name: string;
  exitAt: number;
  refusals?: string[];
}

/** A roster on the fake clock: an agent reads live until its `exitAt`, and leaves the roster once retired. */
function fakeAgents(clock: { now: number }, agents: FakeAgent[]): CleanupAgents & { retires: { name: string; at: number }[] } {
  const retired = new Set<string>();
  const retires: { name: string; at: number }[] = [];
  return {
    retires,
    invalidate: () => undefined,
    roster: async () => agents.filter((agent) => !retired.has(agent.name)).map((agent): CleanupAgent => ({ name: agent.name, presence: clock.now >= agent.exitAt ? "exited" : "live", status: "finished" })),
    retire: async (name) => {
      retires.push({ name, at: clock.now });
      const refusal = agents.find((agent) => agent.name === name)?.refusals?.shift();
      if (refusal !== undefined) throw new Error(refusal);
      retired.add(name);
    },
  };
}

const NO_SLICING: TaskSlicing = { tags: [], notes: "", plan: undefined };

function fakeTasks(state: TaskState, slicing: TaskSlicing = NO_SLICING): CleanupTasks & { closed: string[]; notes: string[] } {
  const closed: string[] = [];
  const notes: string[] = [];
  const appended: string[] = [];
  return { closed, notes, state: async () => state, slicing: async () => ({ ...slicing, notes: [slicing.notes, ...appended].join("\n") }), done: async (initiative, id) => void closed.push(`${initiative}/${id}`), reopen: async () => undefined, appendNote: async (initiative, id, line) => void (notes.push(`${initiative}/${id}: ${line}`), appended.push(line)) };
}

const planOf = (...names: string[]): string => `# Plan\n\n\`\`\`burndown-slices\n${JSON.stringify(names.map((n) => ({ n, title: `slice ${n}`, points: 1, doneWhen: "a test passes", owns: [`src/${n}.ts`] })))}\n\`\`\`\n`;

function world(options: { fake?: FakeGitHub; port?: GitHubPort; agents?: FakeAgent[]; task?: TaskState; taskClose?: "keep" | "last-slice-only"; slicing?: TaskSlicing; registration?: RegistrationInput; advisory?: (repo: string) => boolean; merged?: MergedPr } = {}) {
  const fake = options.fake ?? mergedPr(fakeGitHub({ repo: REPO }), { headRef: "feat/x", headRepo: REPO });
  const clock = { now: 0 };
  const agents = fakeAgents(clock, options.agents ?? []);
  const tasks = fakeTasks(options.task ?? "open", options.slicing);
  const { ref, store } = storeRef(options.registration);
  const cleanup: CleanupPorts = { agents, tasks };
  const deps = { port: options.port ?? githubPort(fake.wire), store: ref, now: () => clock.now, sleep: async (ms: number) => void (clock.now += ms), pollMs: 30_000, cleanup, ...(options.taskClose && { taskClose: options.taskClose }), ...(options.advisory && { advisory: options.advisory }) };
  const run = () => runCleanup(deps, { repo: REPO, pr: 1, runId: RUN, ...(options.merged && { merged: options.merged }) }, new AbortController().signal);
  return { fake, clock, agents, tasks, store, run };
}

function mergedPr(fake: FakeGitHub, head: { headRef: string; headRepo: string | null; body?: string }): FakeGitHub {
  fake.addPr({ ...head, headSha: fakeSha("head"), state: "closed", merged: true, mergeSha: fakeSha("merge") });
  if (!fake.refs.has(head.headRef)) fake.refs.set(head.headRef, fakeSha("head"));
  return fake;
}

describe("sh-cleanup task", () => {
  it("closes the task when the registration names no slice", async () => {
    const w = world();

    const result = await w.run();

    expect(result.task).toBe("done");
    expect(w.tasks.closed).toEqual(["demo/TP-1"]);
    expect(w.tasks.notes).toEqual([`demo/TP-1: closed by Shepherd: ${REPO}#1 at ${fakeSha("merge")} merged`]);
  });

  it("leaves a sliced task open when an unsliced PR merges, naming the slices still to land", async () => {
    const w = world({ slicing: { tags: [], notes: `b landed in ${REPO}#7 at ${fakeSha("b")}`, plan: planOf("a", "b", "c") } });

    const result = await w.run();

    expect(result.task).toBe("left-open");
    expect(w.tasks.closed).toEqual([]);
    expect(w.tasks.notes).toEqual([`demo/TP-1: PR ${REPO}#1 at ${fakeSha("merge")} merged; task left open: it has slices a, c`]);
  });

  it("leaves an epic open when an unsliced PR merges, though it has no plan", async () => {
    const w = world({ slicing: { ...NO_SLICING, tags: ["epic"] } });

    const result = await w.run();

    expect(result.task).toBe("left-open");
    expect(w.tasks.notes).toEqual([`demo/TP-1: PR ${REPO}#1 at ${fakeSha("merge")} merged; task left open: it is tagged epic`]);
  });

  it.each(["slices", "multi-slice"])("leaves a parent tagged %s open when one slice PR merges with no plan", async (tag) => {
    const w = world({ slicing: { ...NO_SLICING, tags: [tag] } });

    const result = await w.run();

    expect(result.task).toBe("left-open");
    expect(w.tasks.closed).toEqual([]);
    expect(w.tasks.notes).toEqual([`demo/TP-1: PR ${REPO}#1 at ${fakeSha("merge")} merged; task left open: it is tagged ${tag}`]);
  });

  describe("register --last-slice", () => {
    const last = { ...base, lastSlice: true };

    it.each(["slices", "multi-slice"])("closes a task tagged %s, noting the last slice", async (tag) => {
      const w = world({ registration: last, slicing: { ...NO_SLICING, tags: [tag] } });

      const result = await w.run();

      expect(result.task).toBe("done");
      expect(w.tasks.closed).toEqual(["demo/TP-1"]);
      expect(w.tasks.notes).toEqual([`demo/TP-1: closed by Shepherd: last slice ${REPO}#1 at ${fakeSha("merge")} merged`]);
    });

    it.each(["slices", "multi-slice"])("keeps a task tagged %s open without the flag", async (tag) => {
      const w = world({ slicing: { ...NO_SLICING, tags: [tag] } });

      const result = await w.run();

      expect(result.task).toBe("left-open");
      expect(w.tasks.closed).toEqual([]);
    });

    it("closes a tagged task in last-slice-only mode too", async () => {
      const w = world({ registration: last, slicing: { ...NO_SLICING, tags: ["slices"] }, taskClose: "last-slice-only" });

      const result = await w.run();

      expect(result.task).toBe("done");
      expect(w.tasks.notes).toEqual([`demo/TP-1: closed by Shepherd: last slice ${REPO}#1 at ${fakeSha("merge")} merged`]);
    });

    it("still holds an epic and an unlanded plan slice", async () => {
      const epic = world({ registration: last, slicing: { ...NO_SLICING, tags: ["epic", "slices"] } });
      const planned = world({ registration: last, slicing: { tags: ["slices"], notes: "", plan: planOf("a", "b") } });

      expect([(await epic.run()).task, (await planned.run()).task]).toEqual(["left-open", "left-open"]);
      expect([...epic.tasks.closed, ...planned.tasks.closed]).toEqual([]);
    });

    it("does nothing to a task that is already done", async () => {
      const w = world({ registration: last, task: "done", slicing: { ...NO_SLICING, tags: ["slices"] } });

      const result = await w.run();

      expect(result.task).toBe("already-done");
      expect(w.tasks.closed).toEqual([]);
      expect(w.tasks.notes).toEqual([]);
    });
  });

  it("closes a single-slice task that carries only unrelated tags", async () => {
    const w = world({ slicing: { ...NO_SLICING, tags: ["factory", "lite"] } });

    expect((await w.run()).task).toBe("done");
    expect(w.tasks.closed).toEqual(["demo/TP-1"]);
  });

  it("closes nothing when the registered initiative does not hold the task id, whatever another initiative holds", async () => {
    const w = world({ task: "missing" });

    expect((await w.run()).task).toBe("missing");
    expect(w.tasks.closed).toEqual([]);
    expect(w.tasks.notes).toEqual([]);
  });

  it("leaves a task open when its plan's slices block does not read", async () => {
    const w = world({ slicing: { ...NO_SLICING, plan: "```burndown-slices\n[{ \"n\": \n```\n" } });

    const result = await w.run();

    expect(result.task).toBe("left-open");
    expect(w.tasks.closed).toEqual([]);
  });

  it("closes a task whose plan has no slices block", async () => {
    const w = world({ slicing: { ...NO_SLICING, plan: "# Plan\nOne PR does it.\n" } });

    const result = await w.run();

    expect(result.task).toBe("done");
    expect(w.tasks.closed).toEqual(["demo/TP-1"]);
  });

  it("keeps a sliced task open, writing nothing, while the merge sha cannot be read", async () => {
    const fake = mergedPr(fakeGitHub({ repo: REPO }), { headRef: "feat/x", headRepo: REPO });
    const real = githubPort(fake.wire);
    let reads = 0;
    const port: GitHubPort = { ...real, getPr: async (repo, pr) => (++reads === 1 ? real.getPr(repo, pr) : Promise.reject(new Error("timeout"))) };
    const w = world({ fake, port, slicing: { ...NO_SLICING, plan: planOf("a", "b") } });

    const result = await w.run();

    expect(result.task).toBe("unread");
    expect(w.tasks.closed).toEqual([]);
    expect(w.tasks.notes).toEqual([]);
  });

  it("notes the landing and leaves the task open when the registration names a slice", async () => {
    const w = world({ registration: { ...base, slice: "S4" } });

    const result = await w.run();

    expect(result.task).toBe("noted");
    expect(w.tasks.closed).toEqual([]);
    expect(w.tasks.notes).toEqual([`demo/TP-1: S4 landed in ${REPO}#1 at ${fakeSha("merge")}`]);
  });

  describe("keep mode with a plan's slices", () => {
    const sliced = (notes: string) => ({ tags: [], notes, plan: planOf("S1", "S2", "S3") });
    const landed = (n: string) => `${n} landed in demo/x#9 at ${fakeSha("old")}`;

    it("closes the task when the slice that merges is the last unlanded one", async () => {
      const w = world({ registration: { ...base, slice: "S3" }, slicing: sliced(`${landed("S1")}\n${landed("S2")}`) });

      const result = await w.run();

      expect(result.task).toBe("done");
      expect(w.tasks.closed).toEqual(["demo/TP-1"]);
      expect(w.tasks.notes).toEqual([`demo/TP-1: S3 landed in ${REPO}#1 at ${fakeSha("merge")}`, `demo/TP-1: closed by Shepherd: ${REPO}#1 at ${fakeSha("merge")} merged`]);
    });

    it("leaves an epic-tagged task open when its last slice merges", async () => {
      const w = world({ registration: { ...base, slice: "S3" }, slicing: { ...sliced(`${landed("S1")}\n${landed("S2")}`), tags: ["epic"] } });

      const result = await w.run();

      expect(result.task).toBe("noted");
      expect(w.tasks.closed).toEqual([]);
    });

    it("only notes a middle slice while others are unlanded", async () => {
      const w = world({ registration: { ...base, slice: "S2" }, slicing: sliced(landed("S1")) });

      const result = await w.run();

      expect(result.task).toBe("noted");
      expect(w.tasks.closed).toEqual([]);
      expect(w.tasks.notes).toEqual([`demo/TP-1: S2 landed in ${REPO}#1 at ${fakeSha("merge")}`, "demo/TP-1: S2 merged; task left open: it has slices S3"]);
    });

    it("leaves the task open when the plan's slices block does not read", async () => {
      const w = world({ registration: { ...base, slice: "S3" }, slicing: { tags: [], notes: "", plan: "```burndown-slices\n[{ \"n\": \n```\n" } });

      const result = await w.run();

      expect(result.task).toBe("noted");
      expect(w.tasks.closed).toEqual([]);
    });

    it("keeps a slice-less registration open when the one slice left is only a guess, since the plan lists more", async () => {
      const w = world({ slicing: sliced(`${landed("S2")}\n${landed("S3")}`) });

      const result = await w.run();

      expect(result.task).toBe("left-open");
      expect(w.tasks.closed).toEqual([]);
    });

    it("keeps the task open when the body only mentions the unlanded slices", async () => {
      const fake = mergedPr(fakeGitHub({ repo: REPO }), { headRef: "feat/x", headRepo: REPO, body: "Slices b and c follow in later PRs." });
      const w = world({ fake, slicing: { tags: [], notes: "", plan: planOf("a", "b", "c") } });

      expect((await w.run()).task).toBe("left-open");
    });

    it("keeps a slice-less registration open while other slices are unlanded and its body names none", async () => {
      const w = world({ slicing: sliced(landed("S3")) });

      const result = await w.run();

      expect(result.task).toBe("left-open");
      expect(w.tasks.closed).toEqual([]);
      expect(w.tasks.notes).toEqual([`demo/TP-1: PR ${REPO}#1 at ${fakeSha("merge")} merged; task left open: it has slices S1, S2`]);
    });

    it("closes when the PR body declares every unlanded slice, as #3257 did for slices a and b", async () => {
      const fake = mergedPr(fakeGitHub({ repo: REPO }), { headRef: "feat/x", headRepo: REPO, body: "Slices a and b ship together.\n\nCarries slices: a, b" });
      const w = world({ fake, slicing: { tags: [], notes: "", plan: planOf("a", "b") } });

      expect((await w.run()).task).toBe("done");
    });

    it("keeps the task open when the PR body declares only some of the unlanded slices", async () => {
      const fake = mergedPr(fakeGitHub({ repo: REPO }), { headRef: "feat/x", headRepo: REPO, body: "Carries slices: a, b" });
      const w = world({ fake, slicing: { tags: [], notes: "", plan: planOf("a", "b", "c") } });

      expect((await w.run()).task).toBe("left-open");
      expect(w.tasks.closed).toEqual([]);
    });

    it("closes when a bridge PR carries the plan's only slice and its body names none, as #3250 did", async () => {
      const fake = mergedPr(fakeGitHub({ repo: REPO }), { headRef: "feat/x", headRepo: REPO, body: "Bridge task TP-1." });
      const w = world({ fake, slicing: { tags: [], notes: "", plan: planOf("a") } });

      expect((await w.run()).task).toBe("done");
    });

    it("keeps the sole unlanded slice's task open when the body says Last slice: no", async () => {
      const fake = mergedPr(fakeGitHub({ repo: REPO }), { headRef: "feat/x", headRepo: REPO, body: "Last slice: no" });
      const w = world({ fake, slicing: { tags: [], notes: "", plan: planOf("a") } });

      expect((await w.run()).task).toBe("left-open");
    });

    it("keeps the task open when another registered PR on it is still open", async () => {
      const fake = mergedPr(fakeGitHub({ repo: REPO }), { headRef: "feat/x", headRepo: REPO });
      fake.addPr({ headRef: "feat/y", headRepo: REPO, headSha: fakeSha("other") });
      const w = world({ fake, slicing: { tags: [], notes: "", plan: planOf("a") } });
      w.store.register({ ...base, pr: 2, runId: "run-2" });

      expect((await w.run()).task).toBe("left-open");
    });
  });

  describe("keep mode with a slices tag and no slices block", () => {
    const landed = (n: string) => `${n} landed in demo/x#9 at ${fakeSha("old")}`;
    const slicesTagged = (notes: string, plan?: string): TaskSlicing => ({ tags: ["slices"], notes, plan });
    const headedPlan = "# Plan\n\n## 4. Slices\n\n### S1: schema (est 1)\n\n### S2: store (est 1)\n\n### S3: GC (est 0.5)\n\n### S4: replay (est 0.5)\n";
    const planned = "planner: Slices S1 schema+migration (1, lite no), S2 store (1, lite yes), S3 GC (0.5, lite no), S4 replay (0.5, lite yes). Open O1-O5.";

    it.each([
      ["its plan's headings", slicesTagged(`${landed("S1")}\n${landed("S2")}\n${landed("S3")}`, headedPlan)],
      ["its notes, with no plan", slicesTagged(`${planned}\n${landed("S1")}\n${landed("S2")}\n${landed("S3")}`)],
    ])("closes after S4 lands when %s list S1-S4", async (_, slicing) => {
      const w = world({ registration: { ...base, slice: "S4" }, slicing });

      const result = await w.run();

      expect(result.task).toBe("done");
      expect(w.tasks.closed).toEqual(["demo/TP-1"]);
      expect(w.tasks.notes).toEqual([`demo/TP-1: S4 landed in ${REPO}#1 at ${fakeSha("merge")}`, `demo/TP-1: closed by Shepherd: ${REPO}#1 at ${fakeSha("merge")} merged`]);
    });

    it("stays open after S3 lands out of order, naming S2", async () => {
      const w = world({ registration: { ...base, slice: "S3" }, slicing: slicesTagged(`${landed("S1")}\n${landed("S4")}`, headedPlan) });

      const result = await w.run();

      expect(result.task).toBe("noted");
      expect(w.tasks.closed).toEqual([]);
      expect(w.tasks.notes.at(-1)).toBe("demo/TP-1: S3 merged; task left open: it has slices S2");
    });

    const chain = "re-plan: order j,g -> f1 -> k -> e (e = TP-9002 cut 1).";

    it("closes when the last slice lands and the notes hand the remaining slice to another task", async () => {
      const notes = [chain, landed("j"), landed("g"), landed("f1"), "operator: chain j,g,f1,k = #1,#2,#3,#4. Slice e left to TP-9002 (margin only)."].join("\n");
      const w = world({ registration: { ...base, slice: "k" }, slicing: slicesTagged(notes) });

      const result = await w.run();

      expect(result.task).toBe("done");
      expect(w.tasks.closed).toEqual(["demo/TP-1"]);
    });

    it("names the slice still holding the task when no note moves it", async () => {
      const notes = [chain, landed("j"), landed("g"), landed("f1")].join("\n");
      const w = world({ registration: { ...base, slice: "k" }, slicing: slicesTagged(notes) });

      const result = await w.run();

      expect(result.task).toBe("noted");
      expect(w.tasks.closed).toEqual([]);
      expect(w.tasks.notes.at(-1)).toBe("demo/TP-1: k merged; task left open: it has slices e");
    });

    it("does not let a moved slice hold a plan's burndown-slices block open", async () => {
      const notes = [landed("S1"), "Plan slice S2 moved to TP-9002."].join("\n");
      const w = world({ registration: { ...base, slice: "S3" }, slicing: { tags: [], notes, plan: planOf("S1", "S2", "S3") } });

      expect((await w.run()).task).toBe("done");
    });

    it("closes on a --last-slice slice PR though the headings list an unlanded slice", async () => {
      const w = world({ registration: { ...base, slice: "S4", lastSlice: true }, slicing: slicesTagged(landed("S1"), headedPlan) });

      expect((await w.run()).task).toBe("done");
      expect(w.tasks.closed).toEqual(["demo/TP-1"]);
    });

    it("closes on a --last-slice PR that names no slice though the notes list none landed", async () => {
      const w = world({ registration: { ...base, lastSlice: true }, slicing: slicesTagged(planned) });

      expect((await w.run()).task).toBe("done");
    });

    it("still holds on the bare tag when neither plan nor notes list slices, and says so on each slice", async () => {
      const w = world({ registration: { ...base, slice: "S1" }, slicing: slicesTagged("Filed from a review.", "# Plan\nOne PR does it.\n") });

      expect((await w.run()).task).toBe("noted");
      expect(w.tasks.notes.at(-1)).toBe("demo/TP-1: S1 merged; task left open: it is tagged slices");
    });

    it("holds on the tag when a slice landed outside the list, since the list is then partial", async () => {
      const notes = ["re-plan: order a -> b.", landed("a"), landed("z")].join("\n");
      const w = world({ registration: { ...base, slice: "b" }, slicing: slicesTagged(notes) });

      expect((await w.run()).task).toBe("noted");
      expect(w.tasks.closed).toEqual([]);
      expect(w.tasks.notes.at(-1)).toBe("demo/TP-1: b merged; task left open: it is tagged slices");
    });

    it("leaves an epic with a listed plan open once every slice has landed", async () => {
      const notes = [landed("S1"), landed("S2"), landed("S3")].join("\n");
      const w = world({ registration: { ...base, slice: "S4" }, slicing: { tags: ["slices", "epic"], notes, plan: headedPlan } });

      expect((await w.run()).task).toBe("noted");
      expect(w.tasks.closed).toEqual([]);
    });
  });

  it("writes no landing note while the merge sha cannot be read, so a retry cannot leave two lines", async () => {
    const fake = mergedPr(fakeGitHub({ repo: REPO }), { headRef: "feat/x", headRepo: REPO });
    const real = githubPort(fake.wire);
    let reads = 0;
    const port: GitHubPort = { ...real, getPr: async (repo, pr) => (++reads === 1 ? real.getPr(repo, pr) : Promise.reject(new Error("timeout"))) };
    const w = world({ fake, port, registration: { ...base, slice: "S4" } });

    const result = await w.run();

    expect(result.task).toBe("unread");
    expect(w.tasks.notes).toEqual([]);
  });

  it("leaves a slice's task alone when it is already done", async () => {
    const w = world({ registration: { ...base, slice: "S4" }, task: "done" });

    const result = await w.run();

    expect(result.task).toBe("already-done");
    expect(w.tasks.notes).toEqual([]);
  });
});

describe("sh-cleanup head ref", () => {
  it("leaves an advisory repo's head branch in place after a human merge, and still closes the task", async () => {
    const w = world({ advisory: (repo) => repo === REPO });

    const result = await w.run();

    expect(result.ref).toBe("advisory");
    expect(w.fake.refs.has("feat/x")).toBe(true);
    expect(w.fake.effects.deleteRef).toBe(0);
    expect(w.tasks.closed).toEqual(["demo/TP-1"]);
  });

  it("deletes a same-repo head branch after the merge", async () => {
    const w = world();

    const result = await w.run();

    expect(result.ref).toBe("deleted");
    expect(w.fake.refs.has("feat/x")).toBe(false);
  });

  it("asks to delete a fork head in the head repo, so a base branch of the same name survives", async () => {
    const fake = mergedPr(fakeGitHub({ repo: REPO }), { headRef: "feat/x", headRepo: "someone/demo" });
    const port = githubPort(fake.wire);
    const deleteRef = vi.spyOn(port, "deleteRef");
    const w = world({ fake, port });

    const result = await w.run();

    expect(deleteRef).toHaveBeenCalledWith(REPO, { branch: "feat/x", repo: "someone/demo" } satisfies HeadRef);
    expect(result.ref).toBe("fork-head");
    expect(fake.refs.has("feat/x")).toBe(true);
    expect(fake.effects.deleteRef).toBe(0);
  });

  it("skips a head that is the default branch and deletes nothing", async () => {
    const fake = mergedPr(fakeGitHub({ repo: REPO }), { headRef: "main", headRepo: REPO });
    const w = world({ fake });

    const result = await w.run();

    expect(result.ref).toBe("default-branch");
    expect(fake.refs.has("main")).toBe(true);
    expect(fake.effects.deleteRef).toBe(0);
  });

  it("counts a head that is already gone as done", async () => {
    const w = world();
    w.fake.refs.delete("feat/x");

    expect((await w.run()).ref).toBe("absent");
  });
});

describe("sh-cleanup hold", () => {
  it("releases a hold its reviewer satisfied once the PR has landed", async () => {
    const w = world();
    w.store.hold(RUN, "awaiting a named review", "rv-sec");
    w.store.satisfyHold(RUN, "rv-sec", fakeSha("head"), { agentId: "agent-rv", sessionId: "session-rv", locator: {} });

    await w.run();

    expect(w.store.byRun(RUN)).toMatchObject({ held: false, holdReviewer: null, holdSatisfied: null });
  });

  it("keeps who satisfied the hold, and the merged head, in the release event", async () => {
    const w = world();
    w.store.hold(RUN, "awaiting a named review", "rv-sec");
    w.store.satisfyHold(RUN, "rv-sec", fakeSha("head"), { agentId: "agent-rv", sessionId: "session-rv", locator: {} });

    await w.run();

    const release = w.store.eventsOf(RUN).find((event) => event.kind === "release");
    expect(release).toMatchObject({
      actor: "shepherd:cleanup",
      headSha: fakeSha("head"),
      reason: `merged on rv-sec's MERGE at ${fakeSha("head")} (agent-rv/session-rv)`,
    });
  });

  it("records the lifted hold's reason when no reviewer satisfied it", async () => {
    const w = world();
    w.store.hold(RUN, "owner review");

    await w.run();

    const release = w.store.eventsOf(RUN).find((event) => event.kind === "release");
    expect(release).toMatchObject({ actor: "shepherd:cleanup", headSha: fakeSha("head"), reason: "owner review" });
  });

  it("keeps the hold on a PR that has not merged", async () => {
    const fake = fakeGitHub({ repo: REPO });
    fake.addPr({ headRef: "feat/x", headSha: fakeSha("head") });
    const w = world({ fake });
    w.store.hold(RUN, "awaiting a named review", "rv-sec");

    await w.run();

    expect(w.store.byRun(RUN)?.held).toBe(true);
  });
});

describe("sh-cleanup after its own merge", () => {
  const MERGED: MergedPr = { baseRef: "main", headRef: "feat/x", headRepo: REPO, headSha: fakeSha("head"), mergeSha: fakeSha("merge") };
  const getPrs = (fake: FakeGitHub): number => fake.calls.filter((call) => call === "getPr").length;

  it("reads no PR: deletes the head, releases the hold and closes the task from the merge's own result", async () => {
    const w = world({ merged: MERGED });
    w.store.hold(RUN, "owner review");

    const result = await w.run();

    expect(getPrs(w.fake)).toBe(0);
    expect(result).toMatchObject({ ref: "deleted", task: "done" });
    expect(w.fake.refs.has("feat/x")).toBe(false);
    expect(w.store.eventsOf(RUN).find((event) => event.kind === "release")).toMatchObject({ headSha: fakeSha("head") });
    expect(w.tasks.notes).toEqual([`demo/TP-1: closed by Shepherd: ${REPO}#1 at ${fakeSha("merge")} merged`]);
  });

  it("deletes a fork head in the head repo the merge named", async () => {
    const deleted: HeadRef[] = [];
    const fake = mergedPr(fakeGitHub({ repo: REPO }), { headRef: "feat/x", headRepo: REPO });
    const port: GitHubPort = { ...githubPort(fake.wire), deleteRef: async (_repo, head) => (deleted.push(head), { done: true }) };
    const w = world({ fake, port, merged: { ...MERGED, headRepo: "fork/demo" } });

    await w.run();

    expect(deleted).toEqual([{ branch: "feat/x", repo: "fork/demo" }]);
    expect(getPrs(fake)).toBe(0);
  });

  it("records the class and a scrubbed, bounded message when a retarget fails", async () => {
    const fake = mergedPr(fakeGitHub({ repo: REPO }), { headRef: "feat/x", headRepo: REPO });
    const child = fake.addPr({ headRef: "feat/y", headSha: fakeSha("y"), baseRef: "feat/x" }).number;
    const port: GitHubPort = { ...githubPort(fake.wire), setPrBase: async () => Promise.reject(new Error(`${LEAKY_MESSAGE} ${"x".repeat(400)}`)) };
    const w = world({ fake, port, merged: MERGED });

    const result = await w.run();

    const error = result.retargeted?.[0]?.error ?? "";
    expect(result.retargeted).toMatchObject([{ pr: child, ok: false }]);
    expect(error).toMatch(/^Error: GET /);
    expect(error.length).toBeLessThanOrEqual(200);
    expectNoLeak(error);
  });

  it("retargets no PR when the merged head is the default branch", async () => {
    const fake = mergedPr(fakeGitHub({ repo: REPO }), { headRef: "main", headRepo: REPO });
    const other = fake.addPr({ headRef: "feat/y", headSha: fakeSha("y"), baseRef: "main" }).number;
    const w = world({ fake, merged: { ...MERGED, baseRef: "release", headRef: "main" } });

    const result = await w.run();

    expect(result).toMatchObject({ ref: "default-branch", retargeted: [] });
    expect(fake.pr(other).baseRef).toBe("main");
  });
});

describe("sh-cleanup task", () => {
  it("marks the registration's open task done", async () => {
    const w = world({ task: "open" });

    const result = await w.run();

    expect(result.task).toBe("done");
    expect(w.tasks.closed).toEqual(["demo/TP-1"]);
  });

  it("records why a task stayed open when active-work is unreachable, and the run still completes", async () => {
    const w = world({ task: "open" });
    w.tasks.state = async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:7400");
    };

    const result = await w.run();

    expect(result.task).toBe("unread");
    expect(result.caveats).toEqual([expect.stringMatching(/^task demo\/TP-1 not closed: /)]);
    expect(w.tasks.closed).toEqual([]);
  });

  it("neither closes nor notes a second time when the run replays after a restart", async () => {
    const w = world({ task: "open" });
    Object.assign(w.tasks, { state: async (): Promise<TaskState> => (w.tasks.closed.length > 0 ? "done" : "open") });

    await w.run();
    const replay = await w.run();

    expect(replay.task).toBe("already-done");
    expect(w.tasks.closed).toEqual(["demo/TP-1"]);
    expect(w.tasks.notes).toHaveLength(1);
  });

  it("does not close a task that is already done", async () => {
    const w = world({ task: "done" });

    const result = await w.run();

    expect(result.task).toBe("already-done");
    expect(w.tasks.closed).toEqual([]);
  });

  it("closes nothing for a task that the initiative does not list", async () => {
    const w = world({ task: "missing" });

    expect((await w.run()).task).toBe("missing");
    expect(w.tasks.closed).toEqual([]);
  });
});

describe("sh-cleanup retire", () => {
  const policy: EffectivePolicy = { ...OWNER_GATE_POLICY, reviewer: STANDING };

  it("retires successors, then the implementer, then fresh reviewers, and never the standing reviewer", async () => {
    const names = [IMPLEMENTER, `${IMPLEMENTER}-s1`, `${IMPLEMENTER}-s2`, "rv-octo-demo-1-2", STANDING, "rv-octo-demo-12", "x-rv-octo-demo-1", "rv-other-demo-1", `old-${IMPLEMENTER}-s3`, `${IMPLEMENTER}-s1x`];
    const w = world({ registration: { ...base, policy }, agents: names.map((name) => ({ name, exitAt: 0 })) });

    const result = await w.run();

    expect(result.retired).toEqual([`${IMPLEMENTER}-s2`, `${IMPLEMENTER}-s1`, IMPLEMENTER, "rv-octo-demo-1-2"]);
    expect(w.agents.retires.map((retire) => retire.name)).not.toContain(STANDING);
  });

  it("retires the panel members a standing reviewer's review named after this PR, and never the standing reviewer", async () => {
    const names = [STANDING, "rv-octo-demo-1-adversary", "rv-octo-demo-1-perf-2"];
    const w = world({ registration: { ...base, policy }, agents: names.map((name) => ({ name, exitAt: 0 })) });

    const result = await w.run();

    expect(result.retired).toEqual(expect.arrayContaining(["rv-octo-demo-1-adversary", "rv-octo-demo-1-perf-2"]));
    expect(result.retired).not.toContain(STANDING);
  });

  it("retires a fresh reviewer's panel members, and no name that only looks like one", async () => {
    const names = ["rv-octo-demo-1-2-adversary", "rv-octo-demo-1-2-perf-2", "rv-octo-demo-1-2-review", "rv-octo-demo-1-2-adversary-x"];
    const w = world({ registration: { ...base, policy }, agents: names.map((name) => ({ name, exitAt: 0 })) });

    const result = await w.run();

    expect(result.retired).toEqual(expect.arrayContaining(["rv-octo-demo-1-2-adversary", "rv-octo-demo-1-2-perf-2"]));
    expect(result.retired).not.toContain("rv-octo-demo-1-2-review");
    expect(result.retired).not.toContain("rv-octo-demo-1-2-adversary-x");
  });

  it("retires no sooner than 3 minutes after the agent is seen exited", async () => {
    const exitAt = 7 * 60_000;
    const w = world({ agents: [{ name: IMPLEMENTER, exitAt }] });

    await w.run();

    expect(w.agents.retires).toHaveLength(1);
    expect(w.agents.retires[0]!.at).toBe(exitAt + 3 * 60_000);
  });

  it("retires an agent that is already exited at the moment it is first seen only after the literal 3 minute grace", async () => {
    const w = world({ agents: [{ name: IMPLEMENTER, exitAt: 0 }] });

    await w.run();

    expect(w.agents.retires.map((retire) => retire.at)).toEqual([180_000]);
  });

  it("counts an agent the broker no longer knows as retired", async () => {
    const w = world({ agents: [{ name: IMPLEMENTER, exitAt: 0, refusals: ['no agent named "impl-a"'] }] });

    const result = await w.run();

    expect(result.retired).toEqual([IMPLEMENTER]);
    expect(result.caveats).toEqual([]);
    expect(w.agents.retires).toHaveLength(1);
  });

  it("counts an agent the broker reports as already retired as retired, without a second try", async () => {
    const w = world({ agents: [{ name: IMPLEMENTER, exitAt: 0, refusals: ["Already Retired"] }] });

    const result = await w.run();

    expect(result.retired).toEqual([IMPLEMENTER]);
    expect(w.agents.retires).toHaveLength(1);
  });

  it("does not take an unrelated refusal that merely mentions an agent for a retired one", async () => {
    const w = world({ agents: [{ name: IMPLEMENTER, exitAt: 0, refusals: ["worktree of agent named impl-a is dirty"] }] });

    await w.run();

    expect(w.agents.retires).toHaveLength(2);
  });

  it("still closes the task and retires the agent after a GitHub outage used up its hour", async () => {
    const fake = mergedPr(fakeGitHub({ repo: REPO }), { headRef: "feat/x", headRepo: REPO });
    const port = githubPort(fake.wire);
    vi.spyOn(port, "getPr").mockRejectedValue(new Error("github is down"));
    const w = world({ fake, port, agents: [{ name: IMPLEMENTER, exitAt: 0 }] });

    const result = await w.run();

    expect(result).toMatchObject({ ref: "unread", task: "done", retired: [IMPLEMENTER] });
    expect(result.caveats).toEqual(["head ref of #1: Error", "merge sha of #1: Error"]);
    expect(w.agents.retires[0]!.at).toBeGreaterThanOrEqual(SH_CLEANUP_GIVE_UP_MS + 180_000);
  });

  it("reports the fixed class fallback when a retire refusal's message getter throws", async () => {
    const w = world({ agents: [{ name: IMPLEMENTER, exitAt: 0 }] });
    w.agents.retire = async () => {
      const refusal = new Error("x");
      Object.defineProperty(refusal, "message", { get: () => { throw new Error(LEAKY_MESSAGE); } });
      throw refusal;
    };

    const result = await w.run();

    expect(result.caveats).toEqual([`retire ${IMPLEMENTER}: Error`]);
  });

  it("retries a refusal at most every 10 minutes and finishes with a caveat after an hour", async () => {
    const refusals = Array.from({ length: 20 }, () => "worktree has unpushed commits");
    const w = world({ agents: [{ name: IMPLEMENTER, exitAt: 0, refusals }] });

    const result = await w.run();

    const gaps = w.agents.retires.slice(1).map((retire, i) => retire.at - w.agents.retires[i]!.at);
    expect(gaps.every((gap) => gap >= SH_CLEANUP_RETRY_MS)).toBe(true);
    expect(w.clock.now).toBeGreaterThanOrEqual(SH_CLEANUP_GIVE_UP_MS);
    expect(result.retired).toEqual([]);
    expect(result.caveats).toEqual([`retire ${IMPLEMENTER}: the worktree has unpushed commits`]);
  });

  it("keeps a URL and a token in a GitHub or retire error out of the caveats", async () => {
    const fake = mergedPr(fakeGitHub({ repo: REPO }), { headRef: "feat/x", headRepo: REPO });
    const port = githubPort(fake.wire);
    vi.spyOn(port, "getPr").mockRejectedValue(new Error(LEAKY_MESSAGE));
    const w = world({ fake, port, agents: [{ name: IMPLEMENTER, exitAt: 0, refusals: Array.from({ length: 20 }, () => LEAKY_MESSAGE) }] });

    const result = await w.run();

    expect(result.caveats).toEqual(["head ref of #1: Error", "merge sha of #1: Error", `retire ${IMPLEMENTER}: Error`]);
    expectNoLeak(result);
  });

  it("names a known retire refusal in fixed words, carrying none of its text", async () => {
    const refusals = Array.from({ length: 20 }, () => `${LEAKY_MESSAGE}: unpushed commits`);
    const w = world({ agents: [{ name: IMPLEMENTER, exitAt: 0, refusals }] });

    const result = await w.run();

    expect(result.caveats).toEqual([`retire ${IMPLEMENTER}: the worktree has unpushed commits`]);
    expectNoLeak(result);
  });

  it("names only the error class when the roster cannot be read while waiting to retire", async () => {
    const w = world({ agents: [{ name: IMPLEMENTER, exitAt: 0 }] });
    const firstRoster = w.agents.roster;
    let reads = 0;
    w.agents.roster = async () => (reads++ === 0 ? firstRoster() : Promise.reject(new Error(LEAKY_MESSAGE)));

    const result = await w.run();

    expect(w.agents.retires).toEqual([]);
    expect(result.caveats).toEqual([`retire ${IMPLEMENTER}: Error`]);
    expectNoLeak(result);
  });

  it("does not retire an agent resumed inside the roster cache window", async () => {
    const clock = { now: 0 };
    const rowAt = (): AgentRow => ({ name: IMPLEMENTER, agentId: "id", state: "live", presence: clock.now < 100_000 ? "exited" : "live", status: "finished", profile: "implementer", surface: "headless", model: null, cwd: "/repo", sessionId: "s", transcriptPath: null, transcriptExists: false, spawnedBy: null, account: null, generation: 1, teleportFrom: null });
    const calls: AgentChatCalls = { listAgents: vi.fn(async () => [rowAt()]), retire: vi.fn(async () => ({ name: IMPLEMENTER, caveats: [] })) };
    const roster = createRosterReader(async () => calls.listAgents("/bin/agent-chat", 1_000), { now: () => clock.now, ttlMs: SH_CLEANUP_GIVE_UP_MS * 2 });
    const agents = agentChatCleanupAgents("/bin/agent-chat", calls, 1_000, roster);
    const w = world();
    const deps = { port: githubPort(w.fake.wire), store: storeRef().ref, now: () => clock.now, sleep: async (ms: number) => void (clock.now += ms), pollMs: 30_000, cleanup: { agents, tasks: fakeTasks("open") } };

    const result = await runCleanup(deps, { repo: REPO, pr: 1, runId: RUN }, new AbortController().signal);

    expect(calls.retire).not.toHaveBeenCalled();
    expect(result.retired).toEqual([]);
  });

  it("does not retire when the fresh roster read right before the retire is unreadable, and says so", async () => {
    const w = world({ agents: [{ name: IMPLEMENTER, exitAt: 0 }] });
    let fresh = false;
    const cachedRoster = w.agents.roster;
    w.agents.invalidate = () => void (fresh = true);
    w.agents.roster = async () => {
      if (fresh) {
        fresh = false;
        throw new Error("broker unreachable");
      }
      return cachedRoster();
    };

    const result = await w.run();

    expect(w.agents.retires).toEqual([]);
    expect(result.retired).toEqual([]);
    expect(result.caveats).toEqual([`retire ${IMPLEMENTER}: roster unreadable before retire: Error`]);
  });

  it("leaves the task and the agents alone when no ports are wired", async () => {
    const w = world({ agents: [{ name: IMPLEMENTER, exitAt: 0 }] });
    const deps = { port: githubPort(w.fake.wire), store: storeRef().ref, now: () => 0, sleep: async () => undefined };

    const result = await runCleanup(deps, { repo: REPO, pr: 1, runId: RUN }, new AbortController().signal);

    expect(result).toMatchObject({ ref: "deleted", task: "no cleanup ports wired", retired: [] });
  });
});

describe("fresh reviewer names", () => {
  it("keeps the repo owner, so two owners' same-named repos get distinct names", () => {
    expect(freshReviewerBase("a/demo", 1)).toBe("rv-a-demo-1");
    expect(freshReviewerBase("b/demo", 1)).toBe("rv-b-demo-1");
  });
});

describe("cleanup ports", () => {
  it("retires through agent-chat without --force", async () => {
    const calls: AgentChatCalls = { listAgents: vi.fn(async () => []), retire: vi.fn(async () => ({ name: IMPLEMENTER, caveats: [] })) };

    await agentChatCleanupAgents("/bin/agent-chat", calls, 1_000).retire(IMPLEMENTER);

    expect(calls.retire).toHaveBeenCalledTimes(1);
    const options = vi.mocked(calls.retire).mock.calls[0]![3];
    expect(options?.force).not.toBe(true);
  });

  it("a refused retire rejects the cleanup adapter's retire", async () => {
    const calls: AgentChatCalls = { listAgents: vi.fn(async () => []), retire: vi.fn(async () => { throw new DispatchError("agent-chat refused agent retire: dirty tree"); }) };

    await expect(agentChatCleanupAgents("/bin/agent-chat", calls, 1_000).retire(IMPLEMENTER)).rejects.toThrow(/dirty tree/);
  });

  it("reads a task's state from its initiative's list and closes it over loopback rpc", async () => {
    const bodies: { url: string; body: unknown }[] = [];
    const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      bodies.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      const data = String(url).endsWith("task.list") ? { tasks: [{ id: "TP-1", status: "done" }, { id: "TP-2", status: "open" }] } : {};
      return new Response(JSON.stringify({ ok: true, data }));
    });
    const tasks = activeWorkTasks({ origin: "http://127.0.0.1:7400", fetch });

    const states = [await tasks.state("demo", "TP-1"), await tasks.state("demo", "TP-2"), await tasks.state("demo", "TP-3")];
    await tasks.done("demo", "TP-2");

    expect(states).toEqual(["done", "open", "missing"]);
    expect(bodies.at(-1)).toEqual({ url: "http://127.0.0.1:7400/rpc/task.done", body: { slug: "demo", id: "TP-2" } });
    expect(bodies[0]!.body).toEqual({ slug: "demo", status: "all" });
  });

  it("appends a note to the task's notes once, through task.edit", async () => {
    const bodies: { url: string; body: unknown }[] = [];
    const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      bodies.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ ok: true, data: { tasks: [{ id: "TP-2", status: "open", notes: "first" }] } }));
    });
    const tasks = activeWorkTasks({ origin: "http://127.0.0.1:7400", fetch });

    await tasks.appendNote("demo", "TP-2", "S1 landed");
    await tasks.appendNote("demo", "TP-2", "first");

    const edits = bodies.filter((call) => call.url.endsWith("task.edit"));
    expect(edits).toEqual([{ url: "http://127.0.0.1:7400/rpc/task.edit", body: { slug: "demo", id: "TP-2", field: "notes", value: "first\nS1 landed" } }]);
  });

  it("reads a task's tags, notes and plan, and reads no plan the initiative's sources do not list", async () => {
    const reads: unknown[] = [];
    const answers: Record<string, unknown> = {
      "task.list": { tasks: [{ id: "TP-2", status: "open", notes: "a landed in x", tags: ["epic"] }, { id: "TP-3", status: "open" }] },
      "source.list": { sources: [{ filename: "TP-2-plan.md" }, { filename: "TP-30-plan.md" }] },
      "source.read": { content: "# Plan" },
    };
    const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const command = String(url).split("/rpc/")[1]!;
      if (command === "source.read") reads.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ ok: true, data: answers[command] }));
    });
    const tasks = activeWorkTasks({ origin: "http://127.0.0.1:7400", fetch });

    const [planned, unplanned] = [await tasks.slicing("demo", "TP-2"), await tasks.slicing("demo", "TP-3")];

    expect(planned).toEqual({ tags: ["epic"], notes: "a landed in x", plan: "# Plan" });
    expect(unplanned).toEqual({ tags: [], notes: "", plan: undefined });
    expect(reads).toEqual([{ slug: "demo", path: "sources/TP-2-plan.md" }]);
  });
});

describe("sh-cleanup head ref", () => {
  const reused = (merged?: MergedPr) => {
    const w = world({ ...(merged && { merged }) });
    const open = w.fake.addPr({ headRef: "feat/x", headSha: fakeSha("again") });
    return { ...w, open: open.number };
  };
  const fromRun: MergedPr = { baseRef: "main", headRef: "feat/x", headRepo: REPO, headSha: fakeSha("head"), mergeSha: fakeSha("merge") };

  it.each([
    ["the merged PR is read from GitHub", undefined],
    ["the run's own merge names the merged PR", fromRun],
  ])("keeps a re-created branch that heads another open PR, when %s", async (_how, merged) => {
    const w = reused(merged);

    const result = await w.run();

    expect(result.ref).toBe("head-open");
    expect(result.caveats).toEqual([`head ref of #1 kept: it heads open #${w.open}`]);
    expect(w.fake.effects.deleteRef).toBe(0);
    expect(w.fake.refs.has("feat/x")).toBe(true);
    expect(w.fake.pr(w.open).state).toBe("open");
  });

  it("leaves the base of a PR stacked on a re-created branch alone", async () => {
    const w = reused();
    const child = w.fake.addPr({ headRef: "feat/child", baseRef: "feat/x", headSha: fakeSha("child") });

    const result = await w.run();

    expect(result).toMatchObject({ ref: "head-open", retargeted: [] });
    expect(w.fake.pr(child.number).baseRef).toBe("feat/x");
  });

  it("keeps the branch when a PR opens on it after the first list", async () => {
    const fake = mergedPr(fakeGitHub({ repo: REPO }), { headRef: "feat/x", headRepo: REPO });
    const real = githubPort(fake.wire);
    let lists = 0;
    const listOpenPrs: GitHubPort["listOpenPrs"] = async (repo) => {
      if (++lists === 2) fake.addPr({ headRef: "feat/x", headSha: fakeSha("again") });
      return real.listOpenPrs(repo);
    };
    const w = world({ fake, port: { ...real, listOpenPrs } });

    const result = await w.run();

    expect(result.ref).toBe("head-open");
    expect(fake.effects.deleteRef).toBe(0);
  });

  it.each([
    ["only a fork's open PR uses the same branch name", "stranger/demo"],
    ["an open PR's head repo is gone", null],
  ])("deletes the merged head branch when %s", async (_why, headRepo) => {
    const w = world();
    w.fake.addPr({ headRef: "feat/x", headRepo, headSha: fakeSha("fork") });

    const result = await w.run();

    expect(result.ref).toBe("deleted");
    expect(w.fake.refs.has("feat/x")).toBe(false);
  });

  it("deletes the branch when a lagging open list still shows the merged PR", async () => {
    const fake = mergedPr(fakeGitHub({ repo: REPO }), { headRef: "feat/x", headRepo: REPO });
    const real = githubPort(fake.wire);
    const w = world({ fake, port: { ...real, listOpenPrs: async () => [{ ...(await real.getPr(REPO, 1)), state: "open" as const }] } });

    const result = await w.run();

    expect(result.ref).toBe("deleted");
  });
});
