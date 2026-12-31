import { describe, expect, it } from "vitest";
import { claudePane, SESSION_A, SESSION_B, SESSION_C, saveOf, shellPane } from "./fixture.js";
import { type PaneFacts, planRestore, type RestoreFacts } from "./plan-restore.js";
import type { SavedPane, SessionLayout } from "./schema.js";

const PRESENT: PaneFacts = { cwdExists: true, transcriptExists: true, configDirExists: true };

const factsFor = (save: SessionLayout, changed: Record<string, PaneFacts> = {}, live: string[] = []): RestoreFacts => ({
  live: live.map((sessionId) => ({ sessionId })),
  panes: new Map(Object.keys(save.panes).map((id) => [id, { ...PRESENT, ...changed[id] }])),
});

const agentPane: SavedPane = { ...claudePane(), kind: "agent-chat", agent: "alice" };

describe("planRestore", () => {
  it("resumes a session in its cwd and account, and reopens a shell", () => {
    const save = saveOf({ p1: claudePane(SESSION_A, "/example/claude-work"), p2: shellPane() });
    const plan = planRestore(save, factsFor(save));

    const shape = { profile: "Default", columns: 60, rows: 40, cwd: "/example/project" };
    expect([...plan.launches]).toEqual([
      ["p1", { kind: "resume", ...shape, session: { id: SESSION_A, configDir: "/example/claude-work", name: "example session" } }],
      ["p2", { kind: "shell", ...shape }],
    ]);
    expect(plan.skipped).toEqual([]);
  });

  it("a session that is already live is never planned for resume", () => {
    const save = saveOf({ p1: claudePane(SESSION_A), p2: claudePane(SESSION_B) });
    const plan = planRestore(save, factsFor(save, {}, [SESSION_A.toUpperCase()]));

    expect([...plan.launches.keys()]).toEqual(["p2"]);
    expect(plan.skipped).toEqual([{ pane: "p1", reason: "live", detail: expect.stringContaining(SESSION_A) }]);
  });

  it("offers no resume command for an agent-chat agent that is already live", () => {
    const save = saveOf({ p1: agentPane });

    expect(planRestore(save, factsFor(save, {}, [SESSION_A])).skipped).toEqual([{ pane: "p1", reason: "live", detail: expect.any(String) }]);
  });

  it("skips an agent-chat agent and gives the command that resumes it", () => {
    const save = saveOf({ p1: agentPane });
    const plan = planRestore(save, factsFor(save));

    expect(plan.launches.size).toBe(0);
    expect(plan.skipped).toMatchObject([{ pane: "p1", reason: "agent-chat", command: "agent-chat agent resume alice" }]);
  });

  it.each<[string, Record<string, SavedPane>]>([
    ["after", { p1: agentPane, p2: claudePane(SESSION_A.toUpperCase()) }],
    ["before", { p1: claudePane(SESSION_A.toUpperCase()), p2: agentPane }],
  ])("never resumes an agent's session from a claude pane listed %s the agent's", (_order, panes) => {
    const save = saveOf(panes);
    const plan = planRestore(save, factsFor(save));

    expect(plan.launches.size).toBe(0);
    const skipped = { reason: "agent-chat", command: "agent-chat agent resume alice" };
    expect(plan.skipped).toMatchObject([{ pane: "p1", ...skipped }, { pane: "p2", ...skipped }]);
  });

  it.each<[string, Record<string, SavedPane>]>([
    ["after", { p1: agentPane, p2: claudePane() }],
    ["before", { p1: claudePane(), p2: agentPane }],
  ])("resumes no pane of a live session when a claude pane is listed %s the agent's", (_order, panes) => {
    const save = saveOf(panes);
    const plan = planRestore(save, factsFor(save, {}, [SESSION_A]));

    expect(plan.launches.size).toBe(0);
    expect(plan.skipped.map(({ reason }) => reason)).toEqual(["live", "live"]);
  });

  it.each<[string, SavedPane, PaneFacts]>([
    ["missing-transcript", claudePane(), { transcriptExists: false }],
    ["missing-cwd", claudePane(), { cwdExists: false }],
    ["missing-cwd", { ...claudePane(), cwd: null }, {}],
    ["missing-cwd", shellPane(), { cwdExists: false }],
    ["missing-account", claudePane(SESSION_A, "/example/claude-work"), { configDirExists: false }],
  ])("skips with reason %s", (reason, pane, changed) => {
    const save = saveOf({ p1: pane });
    const plan = planRestore(save, factsFor(save, { p1: changed }));

    expect(plan.launches.size).toBe(0);
    expect(plan.windows).toEqual([]);
    expect(plan.skipped).toEqual([{ pane: "p1", reason, detail: expect.any(String) }]);
  });

  it("skips a session nothing was checked for", () => {
    const save = saveOf({ p1: claudePane() });

    expect(planRestore(save, { live: [], panes: new Map() }).skipped).toMatchObject([{ reason: "missing-transcript" }]);
  });

  it("resumes a session once when two panes were showing it", () => {
    const save = saveOf({ p1: claudePane(), p2: claudePane() });
    const plan = planRestore(save, factsFor(save));

    expect([...plan.launches.keys()]).toEqual(["p1"]);
    expect(plan.skipped).toMatchObject([{ pane: "p2", reason: "repeated-session" }]);
  });

  it("reopens a remote pane as a shell that says what was there", () => {
    const save = saveOf({ p1: { ...shellPane(null), kind: "remote", title: "example-host" } });

    expect(planRestore(save, { live: [], panes: new Map() }).launches.get("p1")).toMatchObject({ kind: "shell", cwd: null, was: "example-host" });
  });

  it("skips plain shells and remote panes when shells are not wanted", () => {
    const save = saveOf({ p1: claudePane(), p2: shellPane(), p3: { ...shellPane(null), kind: "remote", title: "example-host" } });
    const plan = planRestore(save, factsFor(save), { shells: false });

    expect(plan.windows.map(({ tabs }) => tabs)).toEqual([[{ selected: true, root: { pane: "p1" } }]]);
    expect(plan.skipped).toEqual([
      { pane: "p2", reason: "shell", detail: expect.any(String) },
      { pane: "p3", reason: "shell", detail: expect.stringContaining("example-host") },
    ]);
  });

  it("resumes no session when nobody could say which are agents, and still names the known ones", () => {
    const save = saveOf({ p1: claudePane(SESSION_A), p2: claudePane(SESSION_B), p3: { ...agentPane, session: { ...claudePane().session, id: SESSION_C } }, p4: shellPane() });
    const plan = planRestore(save, factsFor(save, {}, [SESSION_B]), { agentsUnknown: true });

    expect([...plan.launches.keys()]).toEqual(["p4"]);
    expect(plan.skipped.map(({ pane, reason }) => [pane, reason])).toEqual([["p1", "agents-unknown"], ["p2", "live"], ["p3", "agent-chat"]]);
    expect(plan.skipped[0]?.detail).toBe("agent roster unavailable");
  });

  it("closes the gap a skipped pane leaves and drops a tab left empty", () => {
    const save = saveOf({ p1: claudePane(SESSION_A), p2: shellPane() }, { p3: claudePane(SESSION_B) });
    const plan = planRestore(save, factsFor(save, {}, [SESSION_A, SESSION_B]));

    expect(plan.windows.map(({ tabs }) => tabs)).toEqual([[{ selected: true, root: { pane: "p2" } }]]);
  });
});
