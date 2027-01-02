import { EXIT } from "@titan-design/registry";
import { describe, expect, it } from "vitest";
import type { ActiveWork, ReadName, ReadResult } from "./active-work.js";
import { cachedActiveWork } from "./active-work-cache.js";
import { createInvalidation } from "./invalidation.js";
import { keepWarm } from "./keep-warm.js";

interface Recorded {
  reads: Array<[string, unknown]>;
  activeWork: ActiveWork;
  inbox: Parameters<typeof keepWarm>[0]["inbox"];
  shepherd: Parameters<typeof keepWarm>[0]["shepherd"];
  warned: string[];
}

/** A synthetic status registry: one open, two other live, one closed. */
const STATUSES = [
  { id: "open", closed: false },
  { id: "in-progress", closed: false },
  { id: "blocked", closed: false },
  { id: "done", closed: true },
];

/** Records every upstream read the primer makes; `failing` names reads that reject. */
function recorded(failing: readonly string[] = [], override?: (name: string) => Promise<unknown> | undefined): Recorded {
  const reads: Array<[string, unknown]> = [];
  const answer = (name: string, args?: unknown): Promise<unknown> => {
    reads.push([name, args]);
    if (failing.includes(name)) return Promise.reject(new Error(`${name} down`));
    const overridden = override?.(name);
    if (overridden !== undefined) return overridden;
    if (name === "category.list") return Promise.resolve(STATUSES);
    return Promise.resolve(name === "list" ? { sections: [{ items: [{ slug: "alpha" }, { slug: "beta" }] }] } : {});
  };
  function read<K extends ReadName>(command: K, args?: Record<string, unknown>): Promise<ReadResult<K>>;
  function read(command: ReadName, args?: Record<string, unknown>): Promise<unknown> {
    return answer(command, args);
  }
  const warned: string[] = [];
  const inbox = {
    factory: { list: () => answer("needs.list") },
    finished: { read: () => answer("shepherd.list finished") },
    strips: { warm: (rows: readonly unknown[], limit: number) => answer("strips.warm", { rows, limit }).then(() => undefined) },
    shown: () => answer("inbox.shown"),
  };
  const shepherd = { list: (scope: string) => answer("shepherd.list", scope).then(() => []) };
  return { reads, activeWork: { read }, inbox, shepherd, warned };
}

function primer(sources: Recorded) {
  return keepWarm({ activeWork: sources.activeWork, inbox: sources.inbox, shepherd: sources.shepherd, logger: { warn: (_fields, message) => void sources.warned.push(message) } });
}

const WHOLE_TREE: Array<[string, unknown]> = [
  ["list", {}],
  ["inventory", {}],
  ["task.list", { all_initiatives: true }],
  ["artifact.list", { all_initiatives: true }],
  ["category.list", { axis: "status" }],
  ["task.list", { all_initiatives: true, status: "in-progress" }],
  ["task.list", { all_initiatives: true, status: "blocked" }],
];
const BRIEFS: Array<[string, unknown]> = [
  ["source.read", { slug: "alpha", path: "brief.md" }],
  ["source.read", { slug: "beta", path: "brief.md" }],
];
const INBOX: Array<[string, unknown]> = [
  ["needs.list", undefined],
  ["shepherd.list finished", undefined],
  ["shepherd.list", "active"],
  ["inbox.shown", undefined],
  ["strips.warm", { rows: [], limit: 6 }],
];

/** The primer over the real cache, with every upstream call held until a step answers it; `peak` counts those held. */
function cachedWorld() {
  const held: Array<() => void> = [];
  let peak = 0;
  let down = false;
  const slugs = Array.from({ length: 20 }, (_, index) => ({ slug: `s${index}` }));
  function read<K extends ReadName>(command: K, args?: Record<string, unknown>): Promise<ReadResult<K>>;
  function read(command: ReadName): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const answer = command === "list" ? { sections: [{ items: slugs }] } : command === "category.list" ? STATUSES : { items: [], tasks: [] };
      held.push(() => (down ? reject(new Error("down")) : resolve(answer)));
      peak = Math.max(peak, held.length);
    });
  }
  const invalidation = createInvalidation();
  const cached = cachedActiveWork({ read }, invalidation);
  const { inbox, shepherd } = recorded();
  const warned: string[] = [];
  const cards = async (activeWork: ActiveWork = cached) => void (await activeWork.read("task.list", { all_initiatives: true, id: "EX-1" }));
  const warm = keepWarm({ activeWork: cached, inbox, shepherd, cards, logger: { warn: (_fields, message) => void warned.push(message) } });
  const turn = () => new Promise((resolve) => setImmediate(resolve));
  const step = async (count: number) => {
    for (let done = 0; done < count; done++) {
      held.shift()?.();
      await turn();
    }
  };
  /** Answers held calls until none is left, then waits for `pass`; the step cap ends a pass that keeps reading. */
  const drain = async (pass: Promise<unknown>) => {
    for (let done = 0; done < 200 && held.length > 0; done++) await step(1);
    await pass;
  };
  return { warm, warned, step, drain, peak: () => peak, frame: () => invalidation.emit("active-work"), fail: () => void (down = true) };
}

const sorted = (reads: Array<[string, unknown]>): string[] => reads.map((read) => JSON.stringify(read)).sort();

describe("keepWarm", () => {
  it("serve start reads each whole-tree read once", async () => {
    const sources = recorded();

    await primer(sources).prime();

    expect(sorted(sources.reads)).toEqual(sorted([...WHOLE_TREE, ...INBOX, ...BRIEFS]));
  });

  it("a reconnected factory re-primes needs.list and finished runs", async () => {
    const sources = recorded();
    const warm = primer(sources);

    await warm.reconnected("factory");
    const afterFactory = [...sources.reads];
    await warm.reconnected("agent-chat");

    expect(afterFactory).toEqual(INBOX);
    expect(sources.reads).toEqual(INBOX);
  });

  it("a reconnected active-work re-primes only the whole-tree reads", async () => {
    const sources = recorded();

    await primer(sources).reconnected("active-work");

    expect(sorted(sources.reads)).toEqual(sorted([...WHOLE_TREE, ...BRIEFS]));
  });

  it("the portfolio's brief reads never exceed six in flight", async () => {
    let inFlight = 0;
    let peak = 0;
    const slugs = Array.from({ length: 20 }, (_, index) => ({ slug: `s${index}` }));
    const sources = recorded([], (name) => {
      if (name === "list") return Promise.resolve({ sections: [{ items: slugs }] });
      if (name !== "source.read") return undefined;
      inFlight++;
      peak = Math.max(peak, inFlight);
      return new Promise((resolve) => setTimeout(() => {
        inFlight--;
        resolve({});
      }, 1));
    });

    await primer(sources).reconnected("active-work");

    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(6);
  });

  it("the brief and whole-tree reads share one limit of six in flight", async () => {
    const held: Array<() => void> = [];
    let inFlight = 0;
    let peak = 0;
    const slugs = Array.from({ length: 20 }, (_, index) => ({ slug: `s${index}` }));
    const sources = recorded([], (name) => {
      if (!["list", "inventory", "task.list", "artifact.list", "source.read"].includes(name)) return undefined;
      peak = Math.max(peak, ++inFlight);
      return new Promise((resolve) =>
        held.push(() => {
          inFlight--;
          resolve(name === "list" ? { sections: [{ items: slugs }] } : { items: [] });
        }),
      );
    });
    const warm = keepWarm({ activeWork: sources.activeWork, inbox: sources.inbox, shepherd: sources.shepherd, evidence: async () => [], logger: { warn: () => undefined } });

    const pass = warm.reconnected("active-work");
    for (let step = 0; step < 40 && held.length > 0; step++) {
      held.shift()!();
      await new Promise((resolve) => setImmediate(resolve));
    }

    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(6);
    await pass;
    expect(sources.reads.filter(([name]) => name === "source.read")).toHaveLength(20);
  }, 2000);

  it("a reconnect after an active-work frame holds the cache's refreshes to six in flight", async () => {
    const world = cachedWorld();
    await world.drain(world.warm.prime());
    world.frame();

    await world.drain(world.warm.reconnected("active-work"));

    expect(world.peak()).toBeGreaterThan(1);
    expect(world.peak()).toBeLessThanOrEqual(6);
  }, 2000);

  it("a reconnect that overlaps a prime shares its limit of six with it and the cards", async () => {
    const world = cachedWorld();
    const prime = world.warm.prime();
    await world.step(12);
    world.frame();

    await world.drain(Promise.all([prime, world.warm.reconnected("active-work")]));

    expect(world.peak()).toBeGreaterThan(1);
    expect(world.peak()).toBeLessThanOrEqual(6);
  }, 2000);

  it("a refresh that fails behind a kept answer is logged by the pass that waited for it", async () => {
    const world = cachedWorld();
    await world.drain(world.warm.prime());
    world.frame();
    world.fail();

    await world.drain(world.warm.reconnected("active-work"));

    expect(world.warned).toHaveLength(1);
  }, 2000);

  it("a daemon with no status registry primes without a warning", async () => {
    const usage = Object.assign(new Error("unknown command"), { code: EXIT.USAGE });
    const sources = recorded([], (name) => (name === "category.list" ? Promise.reject(usage) : undefined));

    await primer(sources).reconnected("active-work");

    expect(sources.warned).toEqual([]);
    expect(sources.reads.filter(([name]) => name === "task.list")).toEqual([["task.list", { all_initiatives: true }]]);
  });

  it("a failed brief read is logged and never rejects the pass", async () => {
    const sources = recorded(["source.read"]);

    await expect(primer(sources).reconnected("active-work")).resolves.toBeUndefined();

    expect(sources.warned).toHaveLength(1);
  });

  it("a failed list read skips the brief reads and is logged", async () => {
    const sources = recorded(["list"]);

    await primer(sources).reconnected("active-work");

    expect(sources.reads.filter(([name]) => name === "source.read")).toEqual([]);
    expect(sources.warned).toHaveLength(1);
  });

  it("a failed active-run list skips the strips and is logged", async () => {
    const sources = recorded(["shepherd.list"]);

    await primer(sources).reconnected("factory");

    expect(sources.reads.map(([name]) => name)).not.toContain("strips.warm");
    expect(sources.warned).toHaveLength(1);
  });

  it("a failed read is logged once per pass and never rejects the pass", async () => {
    const sources = recorded(["inventory", "needs.list"]);

    await expect(primer(sources).prime()).resolves.toBeUndefined();

    expect(sources.reads).toHaveLength(14);
    expect(sources.warned).toHaveLength(1);
  });

  it("serve start reads the rows the inbox shows, so its merge rows' lineage is kept before the first page", async () => {
    const sources = recorded();

    await primer(sources).prime();

    expect(sources.reads.map(([name]) => name)).toContain("inbox.shown");
  });

  it("serve start reads the task page's git and GitHub evidence for every repo the artifacts name", async () => {
    const artifacts = { items: [{ artifacts: { branches: [{ repo: "/synthetic/alpha" }], worktrees: [{ repo: "/synthetic/beta" }] } }] };
    const sources = recorded([], (name) => (name === "artifact.list" ? Promise.resolve(artifacts) : undefined));
    const evidence: string[][] = [];

    const reader = async (paths: readonly string[]) => {
      evidence.push([...paths]);
      return [];
    };

    await keepWarm({ activeWork: sources.activeWork, inbox: sources.inbox, shepherd: sources.shepherd, evidence: reader, logger: { warn: () => undefined } }).prime();

    expect(evidence).toEqual([["/synthetic/alpha", "/synthetic/beta"]]);
  });
});
