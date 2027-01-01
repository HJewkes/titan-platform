import { appendFileSync, mkdirSync, openSync, closeSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionsRefused } from "../find-session.js";
import { FakeMac, finishedTurn, NOW, SESSION_A, SESSION_B, transcriptText } from "../fixture.js";
import { panelStateSchema, type PanelSession } from "./contract.js";
import { SnapshotService } from "./snapshot-service.js";

const SESSION_C = "c0000000-0000-4000-8000-000000000003";
const shellStarted = { type: "user", message: { role: "user", content: [] }, toolUseResult: { backgroundTaskId: "bshell001" } };
const interrupted = { type: "user", message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] } };
const branchedFrom = (id: string) => ({ type: "derived-from", v: 1, sessions: [{ type: "claude_code_session", id, via: "branch" }] });

let mac: FakeMac;
let service: SnapshotService;
let failures: unknown[];

beforeEach(() => {
  mac = new FakeMac();
  failures = [];
  service = new SnapshotService(mac.host(), (error) => failures.push(error));
});

afterEach(() => mac.remove());

const wait = (ms: number): void => {
  mac.now = new Date(mac.now.getTime() + ms);
};

/** A poll late enough that no earlier answer is reused. */
async function nextRead() {
  wait(1_000);
  return service.read();
}

async function nextSession(sessionId = SESSION_A): Promise<PanelSession | undefined> {
  return (await nextRead()).sessions.find((session) => session.sessionId === sessionId);
}

const append = (text: string | Buffer, sessionId = SESSION_A): void => appendFileSync(mac.transcriptFile(sessionId), text);

/** Spoils every byte written so far, in place, so reading any of them again changes the answer. */
function spoilTranscript(): void {
  const file = mac.transcriptFile(SESSION_A);
  const handle = openSync(file, "r+");
  writeSync(handle, Buffer.alloc(statSync(file).size, "x"), 0);
  closeSync(handle);
}

const layoutReads = (): number => mac.scripts.filter((script) => script.includes("@@end@@")).length;

describe("panel snapshot transcripts", () => {
  it("a second snapshot reads only the bytes appended since the first", async () => {
    mac.start();
    mac.writeTranscript(SESSION_A, [branchedFrom(SESSION_B), shellStarted, ...finishedTurn]);
    const first = await nextSession();
    spoilTranscript();
    append(transcriptText(SESSION_A, [interrupted]));

    const second = await nextSession();

    expect(first).toMatchObject({ state: "done", background: { shells: 1 }, predecessors: [SESSION_B] });
    expect(second).toMatchObject({ state: "idle", background: { shells: 1 }, predecessors: [SESSION_B] });
  });

  it("a transcript that shrank or was replaced is read again from the start", async () => {
    mac.start();
    mac.writeTranscript(SESSION_A, [shellStarted, ...finishedTurn]);
    await nextSession();

    mac.writeTranscript(SESSION_A, [interrupted]);
    expect(await nextSession()).toMatchObject({ state: "idle", background: { shells: 0 } });

    const replacement = `${mac.transcriptFile(SESSION_A)}.new`;
    writeFileSync(replacement, transcriptText(SESSION_A, [shellStarted, ...finishedTurn, ...finishedTurn]));
    renameSync(replacement, mac.transcriptFile(SESSION_A));
    expect(await nextSession()).toMatchObject({ state: "done", background: { shells: 1 } });
  });

  it("a half-written last line is classified once it is complete", async () => {
    mac.start();
    mac.writeTranscript(SESSION_A, finishedTurn);
    const line = transcriptText(SESSION_A, [interrupted]);
    append(line.slice(0, 40));
    expect((await nextSession())?.state).toBe("done");

    append(line.slice(40, -1));
    expect((await nextSession())?.state).toBe("done");

    append("\n");
    expect((await nextSession())?.state).toBe("idle");
  });

  it("a character cut in two by a poll is read whole", async () => {
    mac.start();
    mac.writeTranscript(SESSION_A, finishedTurn);
    const line = Buffer.from(transcriptText(SESSION_A, [branchedFrom("example-é")]));
    const cut = line.indexOf(0xc3) + 1;
    append(line.subarray(0, cut));
    await nextSession();
    append(line.subarray(cut));

    expect((await nextSession())?.predecessors).toEqual(["example-é"]);
  });

  it("reads a line longer than one read of the file", async () => {
    mac.start();
    mac.writeTranscript(SESSION_A, [interrupted, { type: "user", message: { role: "user", content: "x".repeat(2_500_000) } }, ...finishedTurn]);

    expect((await nextSession())?.state).toBe("done");
  });

  it("a new process on the same session inherits no background work", async () => {
    mac.start();
    mac.writeTranscript(SESSION_A, [shellStarted, ...finishedTurn]);
    await nextSession();
    mac.start({ startedAt: Date.parse("2026-01-01T11:30:00.000Z") });

    expect(await nextSession()).toMatchObject({ state: "idle", background: { shells: 0 }, restedAt: null });
  });

  it("a session at rest is unknown while its transcript cannot be read", async () => {
    mac.start();
    mac.writeTranscript(SESSION_A, finishedTurn);
    const whole = readFileSync(mac.transcriptFile(SESSION_A));
    await nextSession();
    rmSync(mac.transcriptFile(SESSION_A));
    mkdirSync(mac.transcriptFile(SESSION_A));
    expect(await nextSession()).toMatchObject({ state: "unknown", restedAt: null });

    rmSync(mac.transcriptFile(SESSION_A), { recursive: true });
    writeFileSync(mac.transcriptFile(SESSION_A), whole);
    expect((await nextSession())?.state).toBe("done");
  });
});

describe("panel snapshot contents", () => {
  it("lists running and closed sessions with their marks in the wire form", async () => {
    mac.start({ name: "first" });
    mac.start({ name: "second", sessionId: SESSION_B, pid: 102 });
    mac.panes.set("PANE-A", "ttys101");
    mac.writeTranscript(SESSION_A, finishedTurn);
    await mac.run("mark", SESSION_B, "--group", "Example");
    await nextRead();
    mac.exit(102);

    const state = panelStateSchema.parse(await nextRead());

    expect(state.sessions).toMatchObject([{ name: "first", state: "done", pane: "open", restedAt: Date.parse("2026-01-01T11:00:00.000Z"), lookedAt: null }]);
    expect(state.closed).toMatchObject([{ name: "second", marks: { group: "Example" }, closedAt: mac.now.getTime() }]);
    expect(state.problem).toBeUndefined();
  });

  it("follows predecessors through a closed session and carries its marks", async () => {
    mac.start({ sessionId: SESSION_C });
    await mac.run("mark", SESSION_C, "--group", "Example");
    mac.exit();
    mac.writeTranscript(SESSION_B, [branchedFrom(SESSION_C)]);
    mac.start();
    mac.writeTranscript(SESSION_A, finishedTurn);
    expect((await nextSession())?.predecessors).toEqual([]);

    append(transcriptText(SESSION_A, [branchedFrom(SESSION_B)]));

    expect(await nextSession()).toMatchObject({ predecessors: [SESSION_B, SESSION_C], marks: { group: "Example" } });
  });

  it("an unreadable pid file keeps the last view and reports a problem", async () => {
    mac.start({ name: "example session" });
    const good = await nextRead();
    writeFileSync(mac.pidFile(101), "{");

    const kept = await nextRead();

    expect(kept).toEqual({ ...good, problem: expect.stringContaining("out of date") });
    expect(kept.problem).not.toContain(mac.home);
    mac.start({ name: "example session" });
    const recovered = await nextRead();
    expect(recovered.problem).toBeUndefined();
    expect(recovered).toMatchObject({ sessions: [{ name: "example session" }], closed: [] });
  });

  it("a failed read passes its error on, and the page gets only the generic line", async () => {
    mac.start();
    writeFileSync(mac.pidFile(101), "{");

    const { problem } = await service.read();

    expect(failures).toEqual([expect.objectContaining({ message: expect.stringContaining(mac.pidFile(101)) })]);
    expect(problem).toBe("A session file could not be read, so this list may be out of date.");
  });

  it("reports a failure again only after it changed or a read succeeded", async () => {
    mac.start();
    writeFileSync(mac.pidFile(101), "{");
    await nextRead();
    await nextRead();
    expect(failures).toHaveLength(1);

    writeFileSync(mac.pidFile(101), "{}");
    await nextRead();
    await nextRead();
    expect(failures).toHaveLength(2);

    mac.start();
    await nextRead();
    writeFileSync(mac.pidFile(101), "{}");
    await nextRead();
    expect(failures).toHaveLength(3);
  });
});

describe("panel snapshot demand", () => {
  it("two callers at once share one read", async () => {
    mac.start();

    const [one, two] = await Promise.all([service.read(), service.read()]);

    expect(two).toBe(one);
    expect(layoutReads()).toBe(1);
  });

  it("reuses an answer for less than a second", async () => {
    mac.start();
    const first = await service.read();
    wait(999);
    expect(await service.read()).toBe(first);
    wait(1);
    expect(await service.read()).not.toBe(first);
  });

  it("asks iTerm2 every three seconds, and at once for a process it was not asked about", async () => {
    mac.start();
    await service.read();
    await nextRead();
    await nextRead();
    expect(layoutReads()).toBe(1);

    await nextRead();
    expect(layoutReads()).toBe(2);

    mac.start({ sessionId: SESSION_B, pid: 102 });
    mac.panes.set("PANE-B", "ttys102");
    expect((await nextSession(SESSION_B))?.pane).toBe("open");
  });
});

describe("panel looks and actions", () => {
  it("a jump marks the session seen", async () => {
    mac.start();
    mac.panes.set("PANE-A", "ttys101");
    expect((await nextSession())?.lookedAt).toBeNull();

    await service.jump({ configDir: mac.configDir, sessionId: SESSION_A });

    expect((await service.read()).sessions[0]?.lookedAt).toBe(mac.now.getTime());
  });

  it("a session whose pane has the focus is marked seen, and no other is", async () => {
    mac.start();
    mac.start({ sessionId: SESSION_B, pid: 102 });
    mac.panes.set("PANE-A", "ttys101").set("PANE-B", "ttys102");
    mac.focusedPane = "PANE-B";

    const { sessions } = await service.read();

    expect(sessions.map(({ lookedAt }) => lookedAt)).toEqual([null, NOW.getTime()]);
  });

  it("a failed jump is refused and records no look", async () => {
    mac.start();
    mac.panes.set("PANE-A", "ttys101");
    mac.focusAnswer = "@@gone@@";

    await expect(service.jump({ configDir: mac.configDir, sessionId: SESSION_A })).rejects.toThrow(SessionsRefused);

    expect((await service.read()).sessions[0]?.lookedAt).toBeNull();
  });

  it.each([["the start of an id", { sessionId: "a0000000" }], ["another account", { configDir: "/example/other" }]])("refuses a target given as %s", async (_case, wrong) => {
    mac.start();
    mac.panes.set("PANE-A", "ttys101");
    const target = { configDir: mac.configDir, sessionId: SESSION_A, ...wrong };

    await expect(service.jump(target)).rejects.toThrow("no longer running");
    await expect(service.fork(target)).rejects.toThrow("neither running nor recently closed");
    expect(mac.scripts).toEqual([]);
  });

  it("forks a running or a closed session, and an unclear answer is not tried again", async () => {
    mac.start({ cwd: mac.home });
    mac.writeTranscript(SESSION_A, finishedTurn);
    const target = { configDir: mac.configDir, sessionId: SESSION_A };
    await service.fork(target);
    mac.exit();
    wait(1_000);
    await service.fork(target);
    mac.openAnswer = new Error("timed out");

    await expect(service.fork(target)).rejects.toThrow("may or may not have opened");

    expect(mac.opened.map(({ plan }) => plan.args)).toEqual(Array(3).fill(["--resume", SESSION_A, "--fork-session"]));
  });

  it("a read asked for after an action waits for it", async () => {
    mac.start();
    mac.panes.set("PANE-A", "ttys101");
    const before = service.read();
    const jumped = service.jump({ configDir: mac.configDir, sessionId: SESSION_A });
    const after = service.read();
    await jumped;

    expect((await before).sessions[0]?.lookedAt).toBeNull();
    expect((await after).sessions[0]?.lookedAt).toBe(NOW.getTime());
  });
});
