import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeMac, SESSION_A, SESSION_B } from "./fixture.js";

const FIRST = "autosave-20260101T120000000Z";

let mac: FakeMac;

beforeEach(() => {
  mac = new FakeMac();
  mac.start({ name: "first" });
  mac.panes.set("PANE-A", "ttys101");
});

afterEach(() => mac.remove());

const saves = (): string[] => readdirSync(join(mac.dataDir, "saves")).map((file) => file.replace(".json", "")).sort();

/** Each round is a minute later and shows one more shell pane, so each layout differs from the last. */
async function autosaveChanged(times: number): Promise<void> {
  for (let round = 0; round < times; round++) {
    mac.now = new Date(mac.now.getTime() + 60_000);
    mac.panes.set(`SHELL-${mac.panes.size}`, `ttys${200 + mac.panes.size}`);
    expect(await mac.run("autosave")).toMatchObject({ code: 0, err: "" });
  }
}

/** iTerm2 comes back at 13:00 with the session in its only pane. */
function restartIterm(): void {
  mac.itermStart = "Thu Jan  1 13:00:00 2026";
  mac.now = new Date("2026-01-01T13:00:30.000Z");
  mac.panes.clear();
  mac.panes.set("PANE-A", "ttys101");
}

/** Edits what iTerm2 answers here, not in fixture.ts, which the fix proof does not copy to the merge base. */
function changeItermAnswer(change: (answer: string) => string): void {
  const host = mac.host.bind(mac);
  vi.spyOn(mac, "host").mockImplementation(() => {
    const { ports, ...rest } = host();
    return { ...rest, ports: { ...ports, runAppleScript: async (script, args) => change((await ports.runAppleScript?.(script, args)) ?? "") } };
  });
}

describe("titan sessions autosave", () => {
  it("saves the layout under a name that restore accepts", async () => {
    expect(await mac.run("autosave")).toEqual({ code: 0, out: `Saved "${FIRST}": 1 panes, 1 of them Claude sessions.\n`, err: "" });
    expect(mac.readSave(FIRST)).toMatchObject({ name: FIRST, panes: { p1: { session: { id: SESSION_A } } } });
    expect((await mac.run("restore", FIRST, "--dry-run")).code).toBe(0);
  });

  it.each([
    ["no pane is open", () => mac.panes.clear()],
    ["no pane holds a session", () => mac.exit()],
  ])("an empty layout never replaces the last good autosave (%s)", async (_case, arrange) => {
    await mac.run("autosave");
    const good = readFileSync(mac.saveFile(FIRST), "utf8");
    arrange();

    for (let round = 0; round < 11; round++) {
      mac.now = new Date(mac.now.getTime() + 60_000);
      mac.panes.delete(`SHELL-${round - 1}`);
      if (mac.panes.size > 0) mac.panes.set(`SHELL-${round}`, `ttys${300 + round}`);
      expect(await mac.run("autosave")).toMatchObject({ code: 1, out: "", err: expect.stringContaining("nothing was saved") });
    }

    expect(saves()).toEqual([FIRST]);
    expect(readFileSync(mac.saveFile(FIRST), "utf8")).toBe(good);
  });

  it.each([
    ["the agent roster is unavailable", () => (mac.agentChatAnswers = false)],
    ["iTerm2 cannot be asked", () => (mac.itermAnswers = false)],
    ["the processes cannot be listed", () => (mac.psAnswers = false)],
  ])("writes nothing when %s", async (_case, arrange) => {
    await mac.run("autosave");
    mac.now = new Date(mac.now.getTime() + 60_000);
    mac.panes.set("SHELL", "ttys200");
    arrange();

    const { code, err } = await mac.run("autosave");

    expect(code).toBe(1);
    expect(err).not.toContain("--skip-agent-check");
    expect(saves()).toEqual([FIRST]);
  });

  it("writes nothing when nothing changed, and saves again when a mark does", async () => {
    await mac.run("autosave");
    mac.now = new Date(mac.now.getTime() + 60_000);

    expect(await mac.run("autosave")).toEqual({ code: 0, out: `Nothing changed since "${FIRST}".\n`, err: "" });
    expect(saves()).toEqual([FIRST]);
    await mac.run("mark", SESSION_A, "--star");
    await mac.run("autosave");
    expect(saves()).toHaveLength(2);
  });

  it.each([
    ["the selected tab", (answer: string) => answer.replace("\nt|1\n", "\nt|0\n")],
    ["a remote pane's title", (answer: string) => answer.replaceAll("|Default|zsh", "|Default|user@example-host: ~")],
  ])("writes nothing when only %s changed", async (_case, change) => {
    mac.panes.set("REMOTE", "ttys200");
    mac.programs.set("ttys200", "ssh");
    await mac.run("autosave");
    mac.now = new Date(mac.now.getTime() + 60_000);
    changeItermAnswer(change);

    expect(await mac.run("autosave")).toEqual({ code: 0, out: `Nothing changed since "${FIRST}".\n`, err: "" });
    expect(saves()).toEqual([FIRST]);
    expect(mac.readSave(FIRST)).toMatchObject({ windows: [{ tabs: [{ selected: true }] }], panes: { p2: { kind: "remote", title: "zsh" } } });
  });

  it.each([
    ["a pane opens", () => mac.panes.set("SHELL", "ttys201")],
    ["a pane closes", () => mac.panes.delete("REMOTE")],
    ["a pane changes kind", () => mac.programs.delete("ttys200")],
    ["a pane runs another session", () => mac.start({ sessionId: SESSION_B })],
  ])("saves again when %s", async (_case, arrange) => {
    mac.panes.set("REMOTE", "ttys200");
    mac.programs.set("ttys200", "ssh");
    await mac.run("autosave");
    mac.now = new Date(mac.now.getTime() + 60_000);
    arrange();

    expect(await mac.run("autosave")).toMatchObject({ code: 0, err: "" });
    expect(saves()).toHaveLength(2);
  });

  it("keeps the last 10, every named save and any file it cannot read", async () => {
    await mac.run("save", "example");
    await mac.run("autosave");
    writeFileSync(mac.saveFile("autosave-20250101T000000000Z"), "{");

    await autosaveChanged(11);

    const minutes = Array.from({ length: 10 }, (_, at) => `autosave-20260101T12${String(at + 2).padStart(2, "0")}00000Z`);
    expect(saves()).toEqual(["autosave-20250101T000000000Z", ...minutes, "example"]);
  });

  it("keeps the last autosave from before iTerm2 restarted, beyond the last 10", async () => {
    await autosaveChanged(3);
    restartIterm();

    await autosaveChanged(12);

    expect(saves()).toHaveLength(11);
    expect(saves()[0]).toBe("autosave-20260101T120300000Z");
  });

  it("removes nothing, with a warning, when it cannot tell when iTerm2 started", async () => {
    await autosaveChanged(10);
    mac.itermStart = undefined;
    mac.now = new Date(mac.now.getTime() + 60_000);
    mac.panes.set("EXTRA", "ttys400");

    const { code, err } = await mac.run("autosave");

    expect(code).toBe(0);
    expect(err).toContain("no old autosave was removed");
    expect(saves()).toHaveLength(11);
  });

  it.each(["autosave-mine", "Autosave-mine"])("save refuses the name %s", async (name) => {
    expect(await mac.run("save", name, "--force")).toMatchObject({ code: 1, err: expect.stringContaining("kept for") });
  });
});
