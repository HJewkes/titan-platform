import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { describe, expect, it } from "vitest";
import { realSessionsPorts } from "./ports.js";

describe("listTtys", () => {
  it("gives a running pid and its terminal on one line, and leaves out one that has exited", async () => {
    const exited = spawnSync("true").pid;

    const listing = await realSessionsPorts.listTtys([process.pid, exited]);

    expect(listing.trim().split("\n")).toEqual([expect.stringMatching(new RegExp(`^${process.pid}\\s+\\S+$`))]);
  });

  it("answers with nothing when none of the pids runs", async () => {
    expect((await realSessionsPorts.listTtys([spawnSync("true").pid])).trim()).toBe("");
  });
});

describe("launcher", () => {
  it("names the launch command that agent-surface ships", () => {
    const [node, bin = ""] = realSessionsPorts.launcher();

    expect(node).toBe(process.execPath);
    expect(basename(bin)).toBe("bin.js");
    expect(existsSync(bin)).toBe(true);
  });
});

describe("listProcesses", () => {
  it("gives a running pid with its terminal, state and command", async () => {
    expect(await realSessionsPorts.listProcesses()).toMatch(new RegExp(`^\\s*${process.pid}\\s+\\S+\\s+\\S+\\s+\\S`, "m"));
  });
});
