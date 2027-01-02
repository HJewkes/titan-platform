import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeMac, finishedTurn, NOW, SESSION_A, SESSION_B } from "./fixture.js";
import { SnapshotService } from "./panel/snapshot-service.js";

let mac: FakeMac;

beforeEach(() => {
  mac = new FakeMac();
});

afterEach(() => mac.remove());

const cellsOf = (out: string, row = 1): string[] => (out.split("\n")[row] ?? "").split(/ {2,}/);

const listed = async (...args: string[]) => JSON.parse((await mac.run("ls", "--json", ...args)).out).sessions;

const branchedFrom = (id: string) => ({ type: "derived-from", v: 1, sessions: [{ type: "claude_code_session", id, via: "branch" }] });

describe("titan sessions ls", () => {
  it("prints status, background badge, name, group, tags and age for each session", async () => {
    mac.start({ name: "example session" });
    mac.panes.set("PANE-A", "ttys101");
    mac.writeTranscript(SESSION_A, [
      { type: "user", message: { role: "user", content: [] }, toolUseResult: { backgroundTaskId: "bshell001" } },
      ...finishedTurn,
    ]);
    await mac.run("mark", SESSION_A, "--group", "Example", "--star", "--tag", "demo", "--tag", "two");

    const { code, out } = await mac.run("ls");

    expect(code).toBe(0);
    expect(cellsOf(out, 0)).toEqual(["STATUS", "BACKGROUND", "NAME", "GROUP", "TAGS", "AGE", "PANE", "SESSION"]);
    expect(cellsOf(out)).toEqual(["done", "1 shell", "★ example session", "Example", "#demo #two", "5m", "open", SESSION_A]);
  });

  it("ls shows unknown when iTerm2 cannot be asked", async () => {
    mac.start({ name: "example session" });
    mac.panes.set("PANE-A", "ttys101");
    mac.itermAnswers = false;

    const { code, out } = await mac.run("ls");

    expect(code).toBe(0);
    expect(cellsOf(out)).toContain("unknown");
    expect((await listed())[0].pane).toEqual({ state: "unknown" });
  });

  it("shows unknown, not none, when ps cannot say which terminal a session is on", async () => {
    mac.start();
    mac.psAnswers = false;

    expect((await listed())[0].pane).toEqual({ state: "unknown" });
  });

  it("shows no pane for a session on a terminal iTerm2 does not list", async () => {
    mac.start();
    mac.panes.set("PANE-B", "ttys999");

    expect((await listed())[0].pane).toEqual({ state: "none" });
  });

  it("does not claim a session is idle when its transcript cannot be read", async () => {
    mac.start();
    mkdirSync(join(mac.configDir, "projects", "-example-project", `${SESSION_A}.jsonl`), { recursive: true });

    expect((await listed())[0].state).toBe("unknown");
  });

  it("filters on every word given and matches #tag as a whole tag", async () => {
    mac.start({ name: "Alpha build" });
    mac.start({ name: "beta build", sessionId: SESSION_B, pid: 102 });
    await mac.run("mark", SESSION_A, "--tag", "demo");
    const names = async (filter: string) => (await listed("--filter", filter)).map((row: { name: string }) => row.name);

    expect(await names("build")).toEqual(["Alpha build", "beta build"]);
    expect(await names("BUILD alpha")).toEqual(["Alpha build"]);
    expect(await names("#demo")).toEqual(["Alpha build"]);
    expect(await names("#dem")).toEqual([]);
  });

  it("orders a group by position, then star, then name", async () => {
    const third = "c0000000-0000-4000-8000-000000000003";
    mac.start({ name: "a plain" });
    mac.start({ name: "b starred", sessionId: SESSION_B, pid: 102 });
    mac.start({ name: "c first", sessionId: third, pid: 103 });
    await mac.run("mark", SESSION_B, "--star");
    await mac.run("mark", third, "--order", "1");

    expect((await listed()).map((row: { name: string }) => row.name)).toEqual(["c first", "b starred", "a plain"]);
  });

  it("names the main repo as the group of an unmarked session in a worktree", async () => {
    const worktree = join(mac.home, "trees", "wt");
    mkdirSync(worktree, { recursive: true });
    const gitDir = join(mac.home, "example-repo", ".git", "worktrees", "wt");
    mkdirSync(gitDir, { recursive: true });
    writeFileSync(join(gitDir, "commondir"), "../..\n");
    writeFileSync(join(worktree, ".git"), `gitdir: ${gitDir}\n`);
    mac.start({ name: "example", cwd: worktree });

    expect(cellsOf((await mac.run("ls")).out)).toContain("example-repo");
  });

  it("prints no control character that a session name or note carries", async () => {
    mac.start({ name: "evil\u001b]0;title\u0007\u009b31m\u202ename\nsecond" });
    await mac.run("mark", SESSION_A, "--note", "note\u001b[2J\u009b");

    const outputs = [await mac.run("ls"), await mac.run("ls", "--json"), await mac.run("mark", SESSION_A, "--star"), await mac.run("jump", SESSION_A)];

    for (const { out, err } of outputs) expect(out + err).not.toMatch(/[^\P{Cc}\n]|\u202e/u);
    expect(JSON.parse(outputs[1]?.out ?? "").sessions[0].marks.note).toBe("note\u001b[2J\u009b");
  });

  it("fails rather than recording a session as closed when a pid file is unreadable", async () => {
    mac.start();
    await mac.run("ls");
    writeFileSync(mac.pidFile(101), "{");

    const { code, err } = await mac.run("ls");

    expect(code).toBe(70);
    expect(err).toContain("is not valid JSON");
    mac.start();
    expect((await mac.run("closed")).out).toBe("No recently closed sessions.\n");
  });
});

describe("titan sessions jump", () => {
  it("focuses the pane whose terminal the session runs on", async () => {
    mac.start({ name: "example session" });
    mac.panes.set("PANE-OTHER", "ttys900").set("PANE-A", "ttys101");

    const result = await mac.run("jump", "example session");

    expect(result).toEqual({ code: 0, out: "Jumped to example session\n", err: "" });
    expect(mac.scripts.at(-1)).toContain('"PANE-A"');
  });

  it.each([
    ["iTerm2 cannot be asked", () => (mac.itermAnswers = false), "could not ask iTerm2"],
    ["no pane shows the session", () => mac.panes.clear(), "no iTerm2 pane"],
    ["the pane closes first", () => (mac.focusAnswer = "@@gone@@"), "just closed"],
    ["iTerm2 gives no clear answer", () => (mac.focusAnswer = ""), "did not confirm"],
  ])("exits 1 when %s", async (_case, arrange, message) => {
    mac.start();
    mac.panes.set("PANE-A", "ttys101");
    arrange();

    const { code, out, err } = await mac.run("jump", SESSION_A);

    expect({ code, out }).toEqual({ code: 1, out: "" });
    expect(err).toContain(message);
  });

  it("records the look, so the panel no longer shows the session as unseen", async () => {
    mac.start();
    mac.panes.set("PANE-A", "ttys101");

    await mac.run("jump", SESSION_A);

    const { sessions } = await new SnapshotService(mac.host(), () => undefined).read();
    expect(sessions[0]?.lookedAt).toBe(NOW.getTime());
  });

  it("refuses a name that two sessions share, and lists both ids", async () => {
    mac.start({ name: "same" });
    mac.start({ name: "same", sessionId: SESSION_B, pid: 102 });

    const { code, err } = await mac.run("jump", "same");

    expect(code).toBe(1);
    expect(err).toContain(SESSION_A);
    expect(err).toContain(SESSION_B);
  });
});

describe("titan sessions mark", () => {
  it("edits every mark, then clears them", async () => {
    mac.start();
    const marks = async () => (await listed())[0].marks;

    await mac.run("mark", "a0000000", "--group", "Example", "--order", "2", "--star", "--colour", "#3d85c6", "--note", "a note", "--tag", "#one", "--tag", "two");
    expect(await marks()).toEqual({ group: "Example", order: 2, starred: true, colour: "#3d85c6", note: "a note", tags: ["one", "two"] });

    await mac.run("mark", "a0000000", "--untag", "one");
    expect(await marks()).toMatchObject({ group: "Example", tags: ["two"] });

    await mac.run("mark", "a0000000", "--no-group", "--no-order", "--no-star", "--no-colour", "--no-note", "--untag", "two");
    expect(await marks()).toEqual({ group: null, order: null, starred: false, colour: null, note: "", tags: [] });
  });

  it("keeps the marks of the session it was branched from when it is marked before any ls", async () => {
    mac.start();
    await mac.run("mark", SESSION_A, "--group", "Example");
    mac.start({ sessionId: SESSION_B });
    mac.writeTranscript(SESSION_B, [branchedFrom(SESSION_A)]);

    const { out } = await mac.run("mark", SESSION_B, "--star");

    expect(out).toContain("group: Example\n");
    expect(out).toContain("star: yes\n");
  });

  it.each([
    ["unreadable", () => mkdirSync(mac.transcriptFile(SESSION_A), { recursive: true })],
    ["not written yet", () => undefined],
  ])("marks a session whose transcript is %s, and warns once that nothing will be inherited later", async (why, arrange) => {
    mac.start({ name: "example session" });
    arrange();

    const { code, out, err } = await mac.run("mark", SESSION_A, "--star");

    expect({ code, starred: out.includes("star: yes\n") }).toEqual({ code: 0, starred: true });
    expect(err).toBe(
      `titan sessions: cannot tell what example session was branched from (its transcript is ${why}); marks from an earlier session will not be inherited later\n`,
    );
    expect((await mac.run("mark", SESSION_A, "--tag", "again")).err).toBe("");
  });

  it("prints no warning for a session whose transcript can be read and names no earlier session", async () => {
    mac.start();
    mac.writeTranscript(SESSION_A, finishedTurn);

    const { code, err } = await mac.run("mark", SESSION_A, "--star");

    expect({ code, err }).toEqual({ code: 0, err: "" });
  });

  it("marks a session that has closed", async () => {
    mac.start({ name: "example session" });
    await mac.run("ls");
    mac.exit();
    mac.now = new Date(NOW.getTime() + 60_000);

    const { code, err } = await mac.run("mark", "example session", "--star");

    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect((await mac.run("closed")).out).toContain("★ example session");
  });

  it.each([[[]], [["--colour", "red"]], [["--order", "first"]], [["--tag", "two words"]], [["--group", " "]]])("exits 64 and changes nothing for edits %j", async (edits) => {
    mac.start();

    expect((await mac.run("mark", SESSION_A, ...edits)).code).toBe(64);
    expect(existsSync(mac.dataDir)).toBe(false);
  });

  it("exits 1 for a session it does not know", async () => {
    const { code, err } = await mac.run("mark", "nobody", "--star");

    expect(code).toBe(1);
    expect(err).toContain('no running or recently closed session matches "nobody"');
  });

  it("keeps the marks file readable by its owner only", async () => {
    mac.start();
    await mac.run("mark", SESSION_A, "--note", "private");

    expect(statSync(join(mac.dataDir, "marks.sqlite3")).mode & 0o777).toBe(0o600);
  });
});

describe("titan sessions closed", () => {
  it("lists sessions that ended since the last look, newest first", async () => {
    mac.start({ name: "first" });
    mac.start({ name: "second", sessionId: SESSION_B, pid: 102 });
    await mac.run("ls");
    mac.exit(101);
    mac.now = new Date(NOW.getTime() + 60_000);
    await mac.run("ls");
    mac.exit(102);
    mac.now = new Date(NOW.getTime() + 180_000);

    const { code, out } = await mac.run("closed");

    expect(code).toBe(0);
    expect([cellsOf(out, 1), cellsOf(out, 2)]).toEqual([
      ["0s", "second", "-", "-", SESSION_B],
      ["2m", "first", "-", "-", SESSION_A],
    ]);
  });
});

describe("titan sessions off macOS", () => {
  it.each([["ls"], ["jump", SESSION_A], ["mark", SESSION_A, "--star"], ["closed"]])("%s exits 2 and writes nothing", async (...args) => {
    mac.start();
    mac.platform = "linux";

    const { code, out, err } = await mac.run(...args);

    expect({ code, out }).toEqual({ code: 2, out: "" });
    expect(err).toContain("needs iTerm2 on macOS");
    expect(readdirSync(mac.home)).toEqual([".claude"]);
    expect(mac.scripts).toEqual([]);
  });
});
