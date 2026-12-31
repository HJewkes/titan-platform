import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

describe("listStartTimes", () => {
  it("gives each start in English and UTC, whatever this shell uses", async () => {
    vi.stubEnv("TZ", "Asia/Tokyo");
    const child = spawn("sleep", ["30"]);
    try {
      const starts = [...(await realSessionsPorts.listStartTimes()).matchAll(/^\s*(\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4}) +(?:.*\/)?sleep$/gm)];

      const newest = Math.max(...starts.map(([, start]) => Date.parse(`${start} UTC`)));
      expect(Math.abs(Date.now() - newest)).toBeLessThan(60_000);
    } finally {
      child.kill();
      vi.unstubAllEnvs();
    }
  });
});

describe("listAgents", () => {
  let bin: string;

  beforeEach(() => {
    bin = mkdtempSync(join(tmpdir(), "titan-agents-"));
    vi.stubEnv("PATH", bin);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(bin, { recursive: true, force: true });
  });

  it("knows no agents, without an error, when agent-chat is not installed", async () => {
    expect(await realSessionsPorts.listAgents()).toEqual([]);
  });

  it("rejects when agent-chat is installed and fails", async () => {
    writeFileSync(join(bin, "agent-chat"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });

    await expect(realSessionsPorts.listAgents()).rejects.toThrow();
  });
});
