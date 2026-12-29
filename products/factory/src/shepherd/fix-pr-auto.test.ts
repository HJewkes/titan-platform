import { fakeSha, githubPort, type PullRequest } from "@titan-design/github";
import { afterEach, describe, expect, it } from "vitest";
import { openFactoryHost, type FactoryHost } from "../host.js";
import { H1, REPO } from "../test-support/land.js";
import { callCommand, shepherdFixture } from "../test-support/shepherd.js";
import type { Registered } from "./commands.js";
import { formatShepherd } from "./format.js";
import { freezeGuard } from "./freeze.js";
import { mainRedKey } from "./main-red.js";

const RED_SHA = fakeSha("auto-fix-red");
const LATER_RED = fakeSha("auto-fix-later-red");
const FIXER = "fix-demo-abc1234";
const FIX_TASK = "demo/T-900";

const hosts: FactoryHost[] = [];
afterEach(() => hosts.splice(0).forEach((host) => host.close()));

/** Two open PRs on a repo whose main-red episode 1 has a fixer and a fix task; `tags` answers each task's tags. */
function world(tags: Record<string, string[]> | Error = {}, pr1: Partial<PullRequest> = {}) {
  const taskTags = {
    tags: async (initiative: string, id: string) => {
      if (tags instanceof Error) throw tags;
      return tags[`${initiative}/${id}`];
    },
  };
  const { fake, routes, workflows } = shepherdFixture({ frozen: true, taskTags });
  const host = openFactoryHost({ dbPath: ":memory:", workflows, routes, gatePollMs: 5 });
  hosts.push(host);
  fake.addPr({ headSha: H1, headRepo: REPO, ...pr1 });
  fake.addPr({ headSha: fakeSha("auto-fix-head-2") });
  const freezes = routes.shepherd!.freeze!.get();
  freezes.freeze(REPO, RED_SHA);
  freezes.setFixTask(REPO, 1, FIX_TASK);
  freezes.setFixer(REPO, 1, FIXER);
  const guard = freezeGuard({ freezes: () => freezes, registrations: () => routes.shepherd!.store.get() });
  const register = async (pr: number, task: string, implementer = `impl-${pr}`): Promise<Registered> => {
    const envelope = await callCommand<Registered>(host, routes, "shepherd.register", { repo: REPO, pr, task, implementer });
    if (!envelope.ok) throw new Error(envelope.error);
    return envelope.data;
  };
  return { fake, freezes, register, held: (pr: number) => guard.reason(githubPort(fake.wire), REPO, pr, "main"), fixPr: () => freezes.get(REPO)?.fixPr };
}

describe("registering a PR while main is red", () => {
  it("the fixer's own PR passes the freeze with no fix-pr call", async () => {
    const w = world({}, { headRef: `agent-chat/${FIXER}` });

    const registered = await w.register(1, "demo/T-1", "some-seat");

    expect(registered.fixPr).toMatchObject({ episode: 1, marked: true });
    expect(w.freezes.get(REPO)).toMatchObject({ fixPr: 1, fixPrActor: "shepherd" });
    expect(await w.held(1)).toBeUndefined();
    expect(w.freezes.isFrozen(REPO)).toBe(true);
  });

  it("a PR registered on the episode's fix task by another implementer is marked", async () => {
    const w = world();

    const registered = await w.register(1, FIX_TASK);

    expect(formatShepherd("shepherd.register", registered)).toContain(`marked as the fix of main-red episode 1: it is registered on the fix task ${FIX_TASK}`);
    expect(await w.held(1)).toBeUndefined();
  });

  it("a PR registered for a main-red-tagged task is marked", async () => {
    const w = world({ "demo/T-1": ["perf", "main-red"] });

    await w.register(1, "demo/T-1");

    expect(w.fixPr()).toBe(1);
    expect(await w.held(1)).toBeUndefined();
  });

  it("an unrelated PR stays held", async () => {
    const w = world({ "demo/T-1": ["main-red-adjacent", "shepherd"] });

    const registered = await w.register(1, "demo/T-1");

    expect(registered.fixPr).toBeUndefined();
    expect(w.fixPr()).toBeNull();
    expect(await w.held(1)).toContain("is frozen: main is red");
  });

  it("a second candidate in the episode is reported and stays held", async () => {
    const w = world({ "demo/T-1": ["main-red"], "demo/T-2": ["main-red"] });
    await w.register(1, "demo/T-1");

    const second = await w.register(2, "demo/T-2");

    expect(second.fixPr).toMatchObject({ marked: false, detail: expect.stringContaining("already has fix PR #1") });
    expect(formatShepherd("shepherd.register", second)).toContain("not marked as the fix of main-red episode 1");
    expect(w.fixPr()).toBe(1);
    expect(await w.held(2)).toContain("is frozen: main is red");
  });

  it("a repeat registration marks a PR first registered before its task was tagged", async () => {
    const tags: Record<string, string[]> = {};
    const w = world(tags);
    await w.register(1, "demo/T-1");
    tags["demo/T-1"] = ["main-red"];

    const repeat = await w.register(1, "demo/T-1");

    expect(repeat).toMatchObject({ created: false, fixPr: { marked: true } });
  });
});

describe("a near match is never marked", () => {
  it.each([
    ["a fork's branch named after the fixer", { headRef: `agent-chat/${FIXER}`, headRepo: "stranger/fork" }],
    ["a branch that only starts with the fixer's name", { headRef: `agent-chat/${FIXER}-2` }],
    ["the fixer's name outside agent-chat/", { headRef: FIXER }],
    ["the fixer's PR once it is closed", { headRef: `agent-chat/${FIXER}`, state: "closed" as const }],
  ])("%s", async (_name, pr1) => {
    const w = world({}, pr1);

    await w.register(1, "demo/T-1");

    expect(w.fixPr()).toBeNull();
  });

  it("a task keyed only to another red", async () => {
    const w = world({ "demo/T-1": ["main-red", mainRedKey("octo/other", RED_SHA)] });

    await w.register(1, "demo/T-1");

    expect(w.fixPr()).toBeNull();
  });

  it("while a task keyed to the red that opened the episode still is, after a later red", async () => {
    const w = world({ "demo/T-1": ["main-red", mainRedKey(REPO, RED_SHA)] });
    w.freezes.freeze(REPO, LATER_RED);

    await w.register(1, "demo/T-1");

    expect(w.fixPr()).toBe(1);
  });

  it("a task whose tags cannot be read, which registers and says so", async () => {
    const w = world(new Error("active-work is down"));

    const registered = await w.register(1, "demo/T-1");

    expect(registered.fixPr).toEqual({ episode: 1, marked: false, detail: "a read failed: Error" });
    expect(w.fixPr()).toBeNull();
  });
});
