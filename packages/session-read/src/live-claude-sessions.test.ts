import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProcessProbes } from "./claude-process.js";
import { readLiveClaudeSessions, UnreadablePidFileError } from "./live-claude-sessions.js";

let configDir: string;

beforeEach(() => {
  configDir = mkdtempSync(path.join(os.tmpdir(), "live-claude-sessions-"));
  mkdirSync(path.join(configDir, "sessions"));
});

afterEach(() => {
  rmSync(configDir, { recursive: true, force: true });
});

function writePidFile(name: string, contents: unknown): void {
  const text = typeof contents === "string" ? contents : JSON.stringify(contents);
  writeFileSync(path.join(configDir, "sessions", `${name}.json`), text);
}

const running = (commands: Record<number, string | null>): ProcessProbes => ({
  isAlive: (pid) => pid in commands,
  getCommand: (pid) => commands[pid] ?? null,
});

const idsOf = async (probes: ProcessProbes) => (await readLiveClaudeSessions([configDir], { probes })).map((s) => s.sessionId);

describe("readLiveClaudeSessions", () => {
  it("returns what the pid file of a live claude process says", async () => {
    writePidFile("101", {
      pid: 101,
      sessionId: "live-session",
      cwd: "/example/project",
      name: "example session",
      nameSource: "user",
      status: "waiting",
      statusUpdatedAt: 1_700_000_000_000,
      waitingFor: "permission prompt",
      startedAt: 1_600_000_000_000,
      version: "0.0.0",
    });

    const sessions = await readLiveClaudeSessions([configDir], { probes: running({ 101: "/opt/bin/claude" }) });

    expect(sessions).toEqual([
      {
        sessionId: "live-session",
        pid: 101,
        cwd: "/example/project",
        configDir,
        name: "example session",
        nameSource: "user",
        status: "waiting",
        statusUpdatedAt: 1_700_000_000_000,
        waitingFor: "permission prompt",
        startedAt: 1_600_000_000_000,
      },
    ]);
  });

  it("reports descriptive fields the pid file lacks as null", async () => {
    writePidFile("101", { pid: 101, sessionId: "bare" });

    const [session] = await readLiveClaudeSessions([configDir], { probes: running({ 101: "claude" }) });

    expect(session).toMatchObject({ cwd: null, name: null, nameSource: null, status: null, statusUpdatedAt: null, waitingFor: null, startedAt: null });
  });

  it("a recycled pid held by another program is not a live session", async () => {
    writePidFile("103", { pid: 103, sessionId: "rebooted-session" });

    expect(await idsOf(running({ 103: "/sbin/launchd" }))).toEqual([]);
  });

  it("ignores a pid file left behind by a dead process", async () => {
    writePidFile("102", { pid: 102, sessionId: "crashed-session" });

    expect(await idsOf(running({}))).toEqual([]);
  });

  it("treats an unreadable command on a live pid as claude", async () => {
    writePidFile("104", { pid: 104, sessionId: "unknown-command" });

    expect(await idsOf(running({ 104: null }))).toEqual(["unknown-command"]);
  });

  it("treats a config dir with no sessions directory as having no live sessions", async () => {
    expect(await readLiveClaudeSessions([path.join(configDir, "missing")], { probes: running({}) })).toEqual([]);
  });
});

describe("readLiveClaudeSessions on an unreadable pid file", () => {
  it.each([
    ["is not valid JSON", "{not json"],
    ["has no numeric pid", { pid: "x" }],
  ])("rejects by default when a file %s", async (reason, contents) => {
    writePidFile("bad", contents);

    const read = readLiveClaudeSessions([configDir], { probes: running({}) });

    await expect(read).rejects.toThrow(UnreadablePidFileError);
    await expect(read).rejects.toThrow(`bad.json ${reason}`);
  });

  it("refuses an empty sessionId: rejects by default, leaves the file out when asked to", async () => {
    writePidFile("100", { pid: 100, sessionId: "" });
    writePidFile("101", { pid: 101, sessionId: "live-session" });
    const probes = running({ 100: "claude", 101: "claude" });

    const refusal: unknown = await readLiveClaudeSessions([configDir], { probes }).catch((error: unknown) => error);
    const listed = await readLiveClaudeSessions([configDir], { onUnreadable: "skip", probes });

    expect(refusal).toBeInstanceOf(UnreadablePidFileError);
    expect(listed.map((s) => s.sessionId)).toEqual(["live-session"]);
  });

  it("rejects by default when a pid file exists but cannot be read", async () => {
    mkdirSync(path.join(configDir, "sessions", "105.json"));

    await expect(readLiveClaudeSessions([configDir], { probes: running({}) })).rejects.toThrow(/105\.json could not be read/);
  });

  it("rejects by default when the sessions directory cannot be listed", async () => {
    const other = path.join(configDir, "file-config");
    mkdirSync(other);
    writeFileSync(path.join(other, "sessions"), "not a directory");

    await expect(readLiveClaudeSessions([other], { probes: running({}) })).rejects.toThrow(/could not be listed/);
  });

  it("skips only the bad file when asked to", async () => {
    writePidFile("100", "{not json");
    writePidFile("101", { pid: 101, sessionId: "live-session" });

    const sessions = await readLiveClaudeSessions([configDir], { onUnreadable: "skip", probes: running({ 101: "claude" }) });

    expect(sessions.map((s) => s.sessionId)).toEqual(["live-session"]);
  });

  it("skips a config dir whose sessions cannot be listed when asked to", async () => {
    const other = path.join(configDir, "file-config");
    mkdirSync(other);
    writeFileSync(path.join(other, "sessions"), "not a directory");
    writePidFile("101", { pid: 101, sessionId: "live-session" });

    const sessions = await readLiveClaudeSessions([other, configDir], { onUnreadable: "skip", probes: running({ 101: "claude" }) });

    expect(sessions.map((s) => s.sessionId)).toEqual(["live-session"]);
  });
});
