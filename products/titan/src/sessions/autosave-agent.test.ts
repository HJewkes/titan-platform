import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeMac } from "./fixture.js";

const LABEL = "dev.hjewkes.titan-sessions-autosave";

let mac: FakeMac;
let bin: string;

beforeEach(() => {
  mac = new FakeMac();
  bin = join(mac.home, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "agent-chat"), "");
  mac.env = { PATH: `${bin}:/usr/bin` };
});

afterEach(() => mac.remove());

const agentsDir = (): string => join(mac.home, "Library", "LaunchAgents");
const plist = (): string => readFileSync(join(agentsDir(), `${LABEL}.plist`), "utf8");
const interval = (): string | undefined => /<key>StartInterval<\/key>\s*<integer>(\d+)/.exec(plist())?.[1];

/** Runs what the plist tells launchd to run. */
function runJob(): Promise<number> {
  const array = /<array>([^]*?)<\/array>/.exec(plist())?.[1] ?? "";
  const argv = [...array.matchAll(/<string>(.*)<\/string>/g)].map(([, arg = ""]) => arg.replaceAll("&gt;", ">").replaceAll("&amp;", "&"));
  const [command = "", ...args] = argv;
  return new Promise((resolve) => execFile(command, args, (error) => resolve(error === null ? 0 : Number(error.code))));
}

describe("titan sessions autosave --install", () => {
  it("installing twice leaves one agent", async () => {
    const first = await mac.run("autosave", "--install");
    const second = await mac.run("autosave", "--install");

    expect(first).toMatchObject({ code: 0, err: "", out: expect.stringContaining("every 5 minutes") });
    expect(second).toEqual({ code: 0, err: "", out: "Already installed: autosave runs every 5 minutes.\n" });
    expect(readdirSync(agentsDir())).toEqual([`${LABEL}.plist`]);
    expect([...mac.jobs]).toEqual([[LABEL, plist()]]);
    expect(mac.launchctlCalls.filter((verb) => verb === "bootstrap")).toHaveLength(1);
  });

  it("replaces the agent when the interval changes, once launchd has let the old one go", async () => {
    mac.unloadLag = 3;
    await mac.run("autosave", "--install");

    expect(await mac.run("autosave", "--install", "--every", "15")).toMatchObject({ code: 0, err: "" });

    expect(interval()).toBe("900");
    expect([...mac.jobs]).toEqual([[LABEL, plist()]]);
  });

  it("loads an agent whose file is there but which launchd does not hold", async () => {
    await mac.run("autosave", "--install");
    mac.jobs.clear();

    expect((await mac.run("autosave", "--install")).code).toBe(0);
    expect(mac.jobs.size).toBe(1);
  });

  it("leaves the next run to the interval after exit 1, and keeps only the last run's output", async () => {
    await mac.run("autosave", "--install");
    writeFileSync(mac.titanBin, 'console.error("nothing was saved:", ...process.argv.slice(2)); process.exitCode = 1;');

    expect([await runJob(), await runJob()]).toEqual([1, 1]);

    expect(plist()).toMatch(/<key>KeepAlive<\/key>\s*<false\/>/);
    expect(plist()).toMatch(/<key>StandardErrorPath<\/key>\s*<string>\/dev\/null</);
    expect(readFileSync(join(mac.dataDir, "autosave.log"), "utf8")).toBe("nothing was saved: sessions autosave\n");
  });

  it("gives the job agent-chat's directory and the account folders of this shell", async () => {
    mac.env.CLAUDE_CONFIG_DIRS = "/example/one:/example/two";

    await mac.run("autosave", "--install");

    expect(plist()).toContain(`<string>${bin}:`);
    expect(plist()).toMatch(/<key>CLAUDE_CONFIG_DIRS<\/key>\s*<string>\/example\/one:\/example\/two</);
  });

  it("warns when agent-chat is not on PATH", async () => {
    mac.env = {};
    expect(await mac.run("autosave", "--install")).toMatchObject({ code: 0, err: expect.stringContaining("agent-chat is not on PATH") });
  });

  it("reports what launchctl said when the agent does not load", async () => {
    mac.bootstrapError = "example refusal";
    expect(await mac.run("autosave", "--install")).toMatchObject({ code: 1, out: "", err: expect.stringContaining("example refusal") });
  });

  it("changes nothing when launchd does not let the old agent go", async () => {
    await mac.run("autosave", "--install");
    const before = plist();
    mac.unloadLag = 1000;

    expect(await mac.run("autosave", "--install", "--every", "15")).toMatchObject({ code: 1, err: expect.stringContaining("still holds") });
    expect(plist()).toBe(before);
  });

  it.each([
    ["--install", "--every", "0"],
    ["--install", "--every", "1.5"],
    ["--install", "--every", "1441"],
    ["--every", "5"],
    ["--install", "--uninstall"],
  ])("refuses %s %s %s", async (...flags) => {
    expect((await mac.run("autosave", ...flags.filter(Boolean))).code).toBe(64);
    expect(mac.launchctlCalls).toEqual([]);
  });

  it.each(["--install", "--uninstall"])("%s asks launchd nothing off macOS", async (flag) => {
    mac.platform = "linux";
    expect((await mac.run("autosave", flag)).code).toBe(2);
    expect(mac.launchctlCalls).toEqual([]);
  });
});

describe("titan sessions autosave --uninstall", () => {
  it("removes the agent and its file, and says so when there is none", async () => {
    await mac.run("autosave", "--install");

    expect(await mac.run("autosave", "--uninstall")).toMatchObject({ code: 0, out: expect.stringContaining("Uninstalled") });
    expect(mac.jobs.size).toBe(0);
    expect(existsSync(join(agentsDir(), `${LABEL}.plist`))).toBe(false);
    expect(await mac.run("autosave", "--uninstall")).toEqual({ code: 0, err: "", out: "Autosave was not installed.\n" });
  });

  it("removes an agent launchd holds after its file was deleted", async () => {
    mac.jobs.set(LABEL, "");
    expect((await mac.run("autosave", "--uninstall")).code).toBe(0);
    expect(mac.jobs.size).toBe(0);
  });
});
