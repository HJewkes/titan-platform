import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../cli.js";
import type { CliDeps } from "../cli-types.js";
import { parseConfig } from "../config.js";
import { admitLane, DEFAULT_LIMITS, type LaneSignals } from "./back-pressure.js";
import { laneComponents } from "./lane-components.js";
import { enabledRules, fakeRpc, readRows, selectedBet, shadowHome, shadowTickCli, task } from "./shadow/tick.test-helpers.js";

const calm: LaneSignals = { openPrs: 0, mergedNotDeployed: 0, ownerQueue: 0, reviewers: { accounts: 2, exhausted: 0 }, deployStall: [], redMain: [], unread: {} };

const repos = { "Octo/Garden": { initiative: "garden" }, "octo/extra": { initiative: "titan-design" }, "octo/untagged": {} };

const redIn = (repo: string, initiative: string) => admitLane({ ...calm, redMain: [repo] }, DEFAULT_LIMITS, laneComponents({ initiative }, undefined, repos)).decision;

describe("lane components from shepherd.repos", () => {
  it("resolves a lane with no code entry from the repos tagged with its initiative", () => {
    expect(redIn("octo/garden", "garden")).toBe("hold");
    expect(redIn("octo/untagged", "garden")).toBe("admit");
  });

  it("adds a tagged repo to the code list without replacing it", () => {
    expect(redIn("octo/extra", "titan-design")).toBe("hold");
    expect(redIn("HJewkes/titan-design", "titan-design")).toBe("hold");
    expect(redIn("octo/garden", "titan-design")).toBe("admit");
  });

  it("holds on any red main when no repo is tagged with the lane's initiative", () => {
    expect(redIn("octo/untagged", "orchard")).toBe("hold");
  });

  it("holds voltras-workspace on any red main until both of its unnamed repos are tagged", () => {
    const one = { "octo/first": { initiative: "voltras-workspace" }, "HJewkes/voltras-mcp": { initiative: "voltras-workspace" } };

    expect(laneComponents({ initiative: "voltras-workspace" }, undefined, one)).toBeUndefined();
  });

  it("holds voltras-workspace on any red main when one repo is tagged in two casings", () => {
    const twice = { "octo/first": { initiative: "voltras-workspace" }, "Octo/First": { initiative: "voltras-workspace" } };

    const components = laneComponents({ initiative: "voltras-workspace" }, undefined, twice);

    expect(components).toBeUndefined();
    expect(admitLane({ ...calm, redMain: ["octo/second"] }, DEFAULT_LIMITS, components).decision).toBe("hold");
  });

  it("resolves voltras-workspace from its named list and both tagged repos", () => {
    const both = { "octo/first": { initiative: "voltras-workspace" }, "octo/second": { initiative: "voltras-workspace" } };

    expect(laneComponents({ initiative: "voltras-workspace" }, undefined, both)).toEqual(expect.arrayContaining(["main:hjewkes/voltras-mcp", "main:octo/first", "main:octo/second"]));
  });

  it("leaves a lane with its own code entry on that entry", () => {
    const table = [{ initiative: "garden", tag: null, components: ["main:octo/demo"] as const, why: "synthetic" }];

    expect(laneComponents({ initiative: "garden" }, table, repos)).toEqual(["main:octo/demo"]);
  });

  it("names a repo once when config repeats one the code list has", () => {
    const components = laneComponents({ initiative: "titan-design" }, undefined, { "HJewkes/Titan-Design": { initiative: "titan-design" } });

    expect(components).toEqual(["main:hjewkes/titan-design"]);
  });

  it("loads initiative on a shepherd.repos entry", () => {
    const config = parseConfig("config.json", JSON.stringify({ shepherd: { repos: { "octo/garden": { initiative: "garden" } } } }));

    expect(config.shepherd?.repos?.["octo/garden"]?.initiative).toBe("garden");
  });
});

describe("dispatch verbs with a tagged repo in the factory config", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-11-18T12:00:00Z") }));
  afterEach(() => void vi.useRealTimers());

  const rpc = () => fakeRpc({ tasks: [task(1)], bets: [selectedBet(1, 1, ["alpha/AL-1"])] });
  const taggedHome = () => {
    const home = shadowHome();
    writeFileSync(join(home.dir, "config.json"), JSON.stringify({ shepherd: { repos: { "octo/app": { initiative: "alpha" } } } }));
    writeFileSync(join(home.dir, "dispatcher.json"), JSON.stringify(enabledRules(home)));
    return home;
  };

  it("dispatch eligible admits a lane through a red main outside its tagged repos", async () => {
    let stdout = "";
    const io = { stdout: (t: string) => void (stdout += t), stderr: () => {}, env: taggedHome().env };
    const deps: CliDeps = { workflows: [], routes: [], fetch: rpc().fetch, laneSignals: async () => ({ ...calm, redMain: ["octo/other"] }) };

    await runCli(["dispatch", "eligible", "--initiative", "alpha", "--week", "2026-W47", "--json"], io, deps);

    expect(JSON.parse(stdout).admission).toMatchObject({ decision: "admit", dependsOn: ["main:octo/app"] });
  });

  it("the shadow tick does not stall a lane on a red main outside its tagged repos", async () => {
    const home = taggedHome();

    await shadowTickCli(home, rpc().fetch, { redMain: ["octo/other"] });

    const rows = readRows(home.shadowDir).flatMap((file) => file.rows);
    expect(rows).toContainEqual(expect.objectContaining({ kind: "would-dispatch" }));
    expect(JSON.stringify(rows)).not.toContain("dependency-stalled");
  });
});
