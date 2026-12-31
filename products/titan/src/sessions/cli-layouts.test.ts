import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeMac, finishedTurn, NOW, SESSION_A, SESSION_B } from "./fixture.js";

const CONTROL = /[^\P{Cc}\n]|\u202e/u;

let mac: FakeMac;
let project: string;
let work: string;

beforeEach(() => {
  mac = new FakeMac();
  project = join(mac.home, "it's a \"project\" $(dir)");
  work = join(mac.home, ".claude-profiles", "work");
  mkdirSync(project);
  mkdirSync(work, { recursive: true });
});

afterEach(() => mac.remove());

const later = (ms: number): void => {
  mac.now = new Date(mac.now.getTime() + ms);
};

/** Two sessions under two accounts and one plain shell, each in a pane of one tab. */
function openThreePanes(): void {
  mac.start({ name: "first", cwd: project });
  mac.start({ name: "second", cwd: mac.home, sessionId: SESSION_B, pid: 102, configDir: work });
  mac.writeTranscript(SESSION_A, finishedTurn);
  mac.writeTranscript(SESSION_B, finishedTurn, work);
  mac.panes.set("PANE-A", "ttys101").set("PANE-B", "ttys102").set("PANE-C", "ttys103");
}

/** As after a reboot: everything has gone but the files. */
function reboot(): void {
  mac.exit(101);
  mac.ttys.delete(102);
  mac.panes.clear();
  mac.programs.clear();
  later(120_000);
}

describe("titan sessions save", () => {
  it("writes each pane with its session, account, directory and marks", async () => {
    openThreePanes();
    await mac.run("mark", SESSION_A, "--group", "Example");

    const { code, out, err } = await mac.run("save", "example");

    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(out).toBe('Saved "example": 3 panes, 2 of them Claude sessions.\n');
    expect(mac.readSave("example")).toMatchObject({
      schema: "titan-session-layout/v1",
      host: "example-mac",
      savedAt: NOW.toISOString(),
      panes: {
        p1: { kind: "claude", cwd: project, session: { id: SESSION_A, configDir: null, name: "first" } },
        p2: { kind: "claude", cwd: mac.home, session: { id: SESSION_B, configDir: work, name: "second" } },
        p3: { kind: "shell", cwd: mac.home },
      },
      marks: { p1: { group: "Example" } },
    });
  });

  it("is readable by its owner only, and leaves no other file behind", async () => {
    openThreePanes();

    await mac.run("save", "example");

    expect(statSync(mac.saveFile("example")).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(mac.dataDir, "saves"))).toEqual(["example.json"]);
  });

  it("refuses to replace a save unless forced", async () => {
    openThreePanes();
    await mac.run("save", "example");
    mac.panes.delete("PANE-C");

    const refused = await mac.run("save", "example");

    expect(refused).toMatchObject({ code: 1, out: "" });
    expect(refused.err).toContain("--force");
    expect(mac.readSave("example")).toHaveProperty("panes.p3");
    expect((await mac.run("save", "example", "--force")).code).toBe(0);
    expect(mac.readSave("example")).not.toHaveProperty("panes.p3");
    expect(readdirSync(join(mac.dataDir, "saves"))).toEqual(["example.json"]);
  });

  it.each(["../escape", ".hidden", "a/b", ""])("refuses the name %j and writes nothing", async (name) => {
    openThreePanes();

    expect((await mac.run("save", name)).code).toBe(1);
    expect(existsSync(mac.dataDir)).toBe(false);
  });

  it.each([
    ["iTerm2 cannot be asked", () => (mac.itermAnswers = false)],
    ["the processes cannot be listed", () => (mac.psAnswers = false)],
    ["no pane is open", () => mac.panes.clear()],
  ])("saves nothing when %s", async (_case, arrange) => {
    openThreePanes();
    arrange();

    expect((await mac.run("save", "example")).code).toBe(1);
    expect(existsSync(mac.saveFile("example"))).toBe(false);
  });

  it("names a running session that no pane shows", async () => {
    openThreePanes();
    mac.panes.delete("PANE-B");

    const { code, err } = await mac.run("save", "example");

    expect(code).toBe(0);
    expect(err).toContain(`not saved, because no iTerm2 pane shows it: second (${SESSION_B})`);
  });
});

describe("titan sessions saves", () => {
  it("lists saves newest first, and an unusable file last", async () => {
    openThreePanes();
    await mac.run("save", "older");
    later(60_000);
    await mac.run("save", "newer");
    writeFileSync(mac.saveFile("broken"), "{");

    const { code, out } = await mac.run("saves");

    expect(code).toBe(0);
    expect(out.trimEnd().split("\n").map((line) => line.split(/ {2,}/))).toEqual([
      ["AGE", "PANES", "SESSIONS", "NAME"],
      ["0s", "3", "2", "newer"],
      ["1m", "3", "2", "older"],
      ["-", "-", "-", "broken (cannot be read)"],
    ]);
  });

  it("says so when there are none", async () => {
    expect(await mac.run("saves")).toEqual({ code: 0, out: "No saves.\n", err: "" });
  });
});

describe("titan sessions restore", () => {
  it("resumes each session in a new window under its own directory and account", async () => {
    openThreePanes();
    await mac.run("save", "example");
    reboot();

    const { code, out } = await mac.run("restore", "example");

    expect(code).toBe(0);
    expect(mac.opened.map(({ plan }) => plan)).toMatchObject([
      { bin: "claude", args: ["--resume", SESSION_A], cwd: project, env: {}, unsetEnv: ["CLAUDE_CONFIG_DIR"] },
      { bin: "claude", args: ["--resume", SESSION_B], cwd: mac.home, env: { CLAUDE_CONFIG_DIR: work } },
    ]);
    expect(mac.opened[0]?.script).toContain("create window");
    expect(out).toContain("Opened 2, skipped 1, failed 0, unknown 0.\n");
  });

  it("never puts a saved directory or account in the command or the AppleScript", async () => {
    openThreePanes();
    await mac.run("save", "example");
    reboot();

    await mac.run("restore", "example");

    expect(mac.opened).toHaveLength(2);
    for (const { command, script } of mac.opened) {
      expect(command + script).not.toContain(project);
      expect(command + script).not.toContain(work);
    }
  });

  it("restoring twice opens nothing the second time", async () => {
    openThreePanes();
    await mac.run("save", "example");
    reboot();
    await mac.run("restore", "example");
    later(3_600_000);

    const { code, out } = await mac.run("restore", "example");

    expect(code).toBe(0);
    expect(mac.opened).toHaveLength(2);
    expect(out).toContain(`session ${SESSION_A} is already running`);
    expect(out).toContain("Nothing to open.\n");
  });

  it("opens nothing the second time while the first is still starting", async () => {
    openThreePanes();
    await mac.run("save", "example");
    reboot();
    mac.opensAtOnce = false;
    await mac.run("restore", "example");
    later(5_000);

    const { out } = await mac.run("restore", "example");

    expect(mac.opened).toHaveLength(2);
    expect(out).toContain("was opened less than a minute ago");
  });

  it("prints the plan and opens nothing with --dry-run", async () => {
    openThreePanes();
    await mac.run("save", "example");
    reboot();
    rmSync(project, { recursive: true });
    const files = () => readdirSync(mac.dataDir, { recursive: true }).sort();
    const before = files();

    const { code, out } = await mac.run("restore", "example", "--dry-run");

    expect(code).toBe(0);
    expect(out.split("\n")[0]).toBe('Plan for "example": open 1, skip 2');
    expect(out).toMatch(/^skip +p1 +first +working directory .* is gone$/m);
    expect(out).toMatch(/^open +p2 +second /m);
    expect(out).toMatch(/^skip +p3 +shell +plain shells were not asked for$/m);
    expect(mac.opened).toEqual([]);
    expect(files()).toEqual(before);
  });

  it("opens plain shells and remote panes only with --shells", async () => {
    mac.panes.set("PANE-A", "ttys101").set("PANE-B", "ttys102");
    mac.programs.set("ttys102", "/usr/bin/ssh");
    await mac.run("save", "example");
    reboot();

    expect((await mac.run("restore", "example")).out).toContain("Nothing to open.\n");
    expect(mac.opened).toEqual([]);
    expect((await mac.run("restore", "example", "--shells")).code).toBe(0);
    expect(mac.opened.map(({ plan }) => plan)).toMatchObject([
      { bin: "/bin/zsh", args: ["-l"], cwd: mac.home },
      { bin: "/bin/sh", args: ["-c", expect.any(String), "sh", "This pane was connected elsewhere: zsh", "/bin/zsh"], cwd: mac.home },
    ]);
  });

  it("skips an agent-chat agent and prints the command that resumes it", async () => {
    openThreePanes();
    mac.agents.push({ name: "alice", sessionId: SESSION_A });
    await mac.run("save", "example");
    reboot();

    const { out } = await mac.run("restore", "example");

    expect(out).toContain("use: agent-chat agent resume alice");
    expect(mac.opened.map(({ plan }) => plan.args[1])).toEqual([SESSION_B]);
  });

  it("still skips an agent that was saved with --skip-agent-check", async () => {
    openThreePanes();
    mac.agents.push({ name: "alice", sessionId: SESSION_A });
    mac.agentChatAnswers = false;
    expect((await mac.run("save", "example", "--skip-agent-check")).code).toBe(0);
    mac.agentChatAnswers = true;
    reboot();

    await mac.run("restore", "example");

    expect(mac.opened.map(({ plan }) => plan.args[1])).toEqual([SESSION_B]);
  });

  it("reports an unknown pane, never retries it, and holds it back from an immediate second restore", async () => {
    openThreePanes();
    await mac.run("save", "example");
    reboot();
    mac.openAnswer = "@@maybe-opened@@|timed out";

    const { code, out } = await mac.run("restore", "example");

    expect(code).toBe(1);
    expect(mac.opened.map(({ plan }) => plan.args[1])).toEqual([SESSION_A, SESSION_B]);
    expect(out).toContain("p1 may or may not have opened");
    expect(out).toContain("Opened 0, skipped 1, failed 0, unknown 2.\n");
    await mac.run("restore", "example");
    expect(mac.opened).toHaveLength(2);
  });

  it("reports a pane iTerm2 refused, and can open it straight after", async () => {
    openThreePanes();
    await mac.run("save", "example");
    reboot();
    mac.openAnswer = "@@failed@@|no such profile";

    const { code, out } = await mac.run("restore", "example");

    expect(code).toBe(1);
    expect(out).toContain("p1 did not open: no such profile\n");
    mac.openAnswer = undefined;
    expect((await mac.run("restore", "example")).out).toContain("Opened 2, ");
  });

  it("leaves nothing claimed when iTerm2 is not running", async () => {
    openThreePanes();
    await mac.run("save", "example");
    reboot();
    mac.itermAnswers = false;

    expect(await mac.run("restore", "example")).toMatchObject({ code: 1, err: expect.stringContaining("nothing was opened") });
    mac.itermAnswers = true;
    expect((await mac.run("restore", "example")).out).toContain("Opened 2, ");
  });

  it("puts saved marks on a session that has none, and keeps newer ones", async () => {
    openThreePanes();
    await mac.run("mark", SESSION_A, "--group", "Saved");
    await mac.run("mark", SESSION_B, "--group", "Saved");
    await mac.run("save", "example");
    rmSync(join(mac.dataDir, "marks.sqlite3"));
    await mac.run("mark", SESSION_B, "--group", "Newer");
    reboot();

    await mac.run("restore", "example");

    const { sessions } = JSON.parse((await mac.run("ls", "--json")).out);
    const groups = sessions.map((row: { sessionId: string; marks: { group: string } }) => [row.sessionId, row.marks.group]);
    expect(Object.fromEntries(groups)).toEqual({ [SESSION_A]: "Saved", [SESSION_B]: "Newer" });
  });

  it.each([
    ["does not exist", undefined, 'no save is named "example"'],
    ["is not JSON", "{", "not valid JSON"],
    ["has another schema", '{"schema":"titan-session-layout/v9"}', "cannot be used: schema"],
  ])("refuses a save that %s", async (_case, text, message) => {
    mkdirSync(join(mac.dataDir, "saves"), { recursive: true });
    if (text !== undefined) writeFileSync(mac.saveFile("example"), text);

    const { code, err } = await mac.run("restore", "example");

    expect(code).toBe(1);
    expect(err).toContain(message);
  });

  it("prints no control character from a save or from iTerm2", async () => {
    const cwd = join(mac.home, "gone\u001b]0;x\u0007");
    mac.start({ name: "evil\u001b[2J\u202e", cwd });
    mac.start({ name: "b\u009b", cwd: project, sessionId: SESSION_B, pid: 102 });
    mac.writeTranscript(SESSION_A, finishedTurn);
    mac.writeTranscript(SESSION_B, finishedTurn);
    mac.panes.set("PANE-A", "ttys101").set("PANE-B", "ttys102");
    await mac.run("save", "example");
    reboot();
    mac.openAnswer = "@@failed@@|bad\u001b[31m";

    const { out, err } = await mac.run("restore", "example");

    expect(out).toMatch(/working directory .*gone\]0;x is gone/);
    expect(out + err).not.toMatch(CONTROL);
  });
});

describe("titan sessions resume", () => {
  async function closeFirst(): Promise<void> {
    openThreePanes();
    await mac.run("ls");
    mac.exit(101);
    later(120_000);
  }

  it("reopens a recently closed session in a new window", async () => {
    await closeFirst();

    expect(await mac.run("resume", "first")).toEqual({ code: 0, out: "Resumed first in a new window\n", err: "" });
    expect(mac.opened).toMatchObject([{ plan: { bin: "claude", args: ["--resume", SESSION_A], cwd: project } }]);
    expect(mac.opened[0]?.script).toContain("create window");
  });

  it("refuses a session that is already running", async () => {
    openThreePanes();

    const { code, err } = await mac.run("resume", "first");

    expect(code).toBe(1);
    expect(err).toContain(`titan sessions jump ${SESSION_A}`);
    expect(mac.opened).toEqual([]);
  });

  it("points at agent-chat for one of its agents", async () => {
    await closeFirst();
    mac.agents.push({ name: "alice", sessionId: SESSION_A });

    const { code, err } = await mac.run("resume", "first");

    expect(code).toBe(1);
    expect(err).toContain("agent-chat agent resume alice");
    expect(mac.opened).toEqual([]);
  });

  it("exits 1 when it is not clear that the window opened", async () => {
    await closeFirst();
    mac.openAnswer = new Error("killed");

    const { code, err } = await mac.run("resume", "first");

    expect(code).toBe(1);
    expect(err).toContain("may or may not have opened");
    expect(mac.opened).toHaveLength(1);
  });

  it("exits 1 for a session it does not know", async () => {
    expect(await mac.run("resume", "nobody")).toMatchObject({ code: 1, err: expect.stringContaining('matches "nobody"') });
  });
});

describe("titan sessions when agent-chat is installed but cannot be asked", () => {
  async function savedThenRebooted(): Promise<void> {
    openThreePanes();
    await mac.run("save", "example");
    reboot();
    mac.agentChatAnswers = false;
  }

  it("save writes nothing, and leaves an earlier save alone", async () => {
    openThreePanes();
    await mac.run("save", "example");
    const before = mac.readSave("example");
    mac.agentChatAnswers = false;
    later(60_000);

    const { code, out, err } = await mac.run("save", "example", "--force");

    expect({ code, out }).toEqual({ code: 1, out: "" });
    expect(err).toContain("agent roster unavailable");
    expect(err).toContain("--skip-agent-check");
    expect(mac.readSave("example")).toEqual(before);
  });

  it("save goes ahead when no pane holds a session", async () => {
    mac.panes.set("PANE-A", "ttys101");
    mac.agentChatAnswers = false;

    expect(await mac.run("save", "example")).toMatchObject({ code: 0, err: "" });
  });

  it("save warns and goes on with --skip-agent-check", async () => {
    openThreePanes();
    mac.agentChatAnswers = false;

    const { code, err } = await mac.run("save", "example", "--skip-agent-check");

    expect(code).toBe(0);
    expect(err).toContain("agent roster unavailable");
    expect(mac.readSave("example")).toHaveProperty("panes.p1.kind", "claude");
  });

  it("restore skips each session and opens none", async () => {
    await savedThenRebooted();

    const { out } = await mac.run("restore", "example");

    expect(out).toMatch(/^skip +p1 +first +agent roster unavailable$/m);
    expect(out).toMatch(/^skip +p2 +second +agent roster unavailable$/m);
    expect(out).toContain("--skip-agent-check");
    expect(out).toContain("Nothing to open.\n");
    expect(mac.opened).toEqual([]);
  });

  it("restore warns and resumes with --skip-agent-check", async () => {
    await savedThenRebooted();

    const { code, err } = await mac.run("restore", "example", "--skip-agent-check");

    expect(code).toBe(0);
    expect(err).toContain("agent roster unavailable");
    expect(mac.opened.map(({ plan }) => plan.args[1])).toEqual([SESSION_A, SESSION_B]);
  });

  it("resume opens nothing, and with --skip-agent-check warns and resumes", async () => {
    openThreePanes();
    await mac.run("ls");
    reboot();
    mac.agentChatAnswers = false;

    const refused = await mac.run("resume", SESSION_A);

    expect(refused).toMatchObject({ code: 1, out: "", err: expect.stringContaining("agent roster unavailable") });
    expect(mac.opened).toEqual([]);
    const { code, err } = await mac.run("resume", SESSION_A, "--skip-agent-check");
    expect(code).toBe(0);
    expect(err).toContain("agent roster unavailable");
    expect(mac.opened.map(({ plan }) => plan.args)).toEqual([["--resume", SESSION_A]]);
  });
});

describe("titan sessions fork", () => {
  it("copies a running session with --fork-session, as often as asked", async () => {
    openThreePanes();

    expect(await mac.run("fork", "second")).toEqual({ code: 0, out: "Forked second into a new window\n", err: "" });
    await mac.run("fork", "second");

    expect(mac.opened).toHaveLength(2);
    for (const { plan } of mac.opened) {
      expect(plan).toMatchObject({ args: ["--resume", SESSION_B, "--fork-session"], cwd: mac.home, env: { CLAUDE_CONFIG_DIR: work } });
    }
  });

  it("refuses a session with nothing to copy yet", async () => {
    mac.start({ name: "new", cwd: project });

    expect(await mac.run("fork", "new")).toMatchObject({ code: 1, err: expect.stringContaining("no transcript") });
  });
});

describe("titan sessions layouts off macOS", () => {
  it.each([["save", "example"], ["autosave"], ["saves"], ["restore", "example"], ["resume", SESSION_A], ["fork", SESSION_A]])("%s exits 2 and writes nothing", async (...args) => {
    mac.start();
    mac.platform = "linux";
    const before = readdirSync(mac.home).sort();

    const { code, out, err } = await mac.run(...args);

    expect({ code, out }).toEqual({ code: 2, out: "" });
    expect(err).toContain("needs iTerm2 on macOS");
    expect(readdirSync(mac.home).sort()).toEqual(before);
    expect(mac.scripts).toEqual([]);
  });
});
