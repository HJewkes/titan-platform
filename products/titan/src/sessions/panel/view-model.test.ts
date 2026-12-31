import { describe, expect, it } from "vitest";
import type { SessionRow } from "../rows.js";
import { panelStateSchema, type PanelClosed, type PanelSession } from "./contract.js";
import { panelSession, panelView, type PanelEntry, type PanelOptions, type PanelView } from "./view-model.js";

const MARKS = { group: null, order: null, starred: false, colour: null, note: "", tags: [] };
const NOTHING_RUNNING = { agents: 0, shells: 0, loops: 0 };
const DEFAULTS: PanelOptions = { groupBy: "project", sort: "manual", filter: "" };

const idOf = (name: string): string => `${name.charCodeAt(0).toString(16).padStart(8, "0")}-0000-4000-8000-000000000001`;

type Fields = Omit<Partial<PanelSession>, "marks"> & { marks?: Partial<PanelSession["marks"]> };

function session(name: string, { marks, ...fields }: Fields = {}): PanelSession {
  return {
    configDir: "/example/account", sessionId: idOf(name), pid: name.charCodeAt(0), name, cwd: "/example/project", repo: "example",
    state: "idle", background: NOTHING_RUNNING, since: 1000, restedAt: null, lookedAt: null, predecessors: [], pane: "open",
    marks: { ...MARKS, ...marks }, ...fields,
  };
}

const viewOf = (sessions: PanelSession[], options: Partial<PanelOptions> = {}): PanelView =>
  panelView({ sessions, closed: [] }, { ...DEFAULTS, ...options });

/** `a(b c)` for forks b and c drawn under a. */
const drawn = (entries: readonly PanelEntry[]): string =>
  entries.map(({ session: { name }, forks }) => `${name}${forks.length > 0 ? `(${drawn(forks)})` : ""}`).join(" ");

const drawnGroups = ({ groups }: PanelView) => groups.map(({ label, entries }) => [label, drawn(entries)]);

const statusOf = (fields: Fields) => viewOf([session("a", fields)]).groups[0]?.entries[0]?.status;

describe("panel status", () => {
  it("a done session looked at after it finished is not unseen", () => {
    expect(statusOf({ state: "done", restedAt: 2000, lookedAt: 3000 })).toBe("done");
  });

  it("a done session looked at only before it finished is unseen", () => {
    expect(statusOf({ state: "done", restedAt: 2000, lookedAt: 1500 })).toBe("unseen-done");
    expect(statusOf({ state: "done", restedAt: 2000, lookedAt: null })).toBe("unseen-done");
  });

  it("a status change after the turn ended does not make a seen session unseen", () => {
    expect(statusOf({ state: "done", restedAt: 2000, lookedAt: 3000, since: 4000 })).toBe("done");
  });

  it("the time of the last status change stands in for an unknown finish", () => {
    expect(statusOf({ state: "done", since: 2000, lookedAt: 1500 })).toBe("unseen-done");
    expect(statusOf({ state: "done", since: 2000, lookedAt: 2500 })).toBe("done");
  });

  it("an unknown state is never shown as idle", () => {
    const sessions = [session("a", { state: "unknown", lookedAt: 9000 }), session("b", { state: "idle" })];

    expect(drawnGroups(viewOf(sessions, { groupBy: "status" }))).toEqual([["unknown", "a"], ["idle", "b"]]);
    expect(statusOf({ state: "unknown", lookedAt: 9000 })).toBe("unknown");
  });

  it("the badge counts what runs in the background", () => {
    const [group] = viewOf([session("a", { background: { agents: 2, shells: 1, loops: 0 } })]).groups;

    expect(group?.entries[0]?.badge).toBe("2 agents, 1 shell");
  });
});

describe("panel groups and order", () => {
  const oneOfEach = [
    session("a", { state: "idle" }),
    session("b", { state: "done", lookedAt: 5000 }),
    session("c", { state: "working" }),
    session("d", { state: "unknown" }),
    session("e", { state: "done" }),
    session("f", { state: "error" }),
    session("g", { state: "needs-you" }),
  ];

  it("groups by status, most urgent first, whichever sort is chosen", () => {
    const expected = [["needs-you", "g"], ["error", "f"], ["unseen-done", "e"], ["unknown", "d"], ["working", "c"], ["done", "b"], ["idle", "a"]];

    expect(drawnGroups(viewOf(oneOfEach, { groupBy: "status", sort: "manual" }))).toEqual(expected);
    expect(drawnGroups(viewOf(oneOfEach, { groupBy: "status", sort: "urgency" }))).toEqual(expected);
  });

  it("sorts a project by urgency", () => {
    expect(drawnGroups(viewOf(oneOfEach, { sort: "urgency" }))).toEqual([["example", "g f e d c b a"]]);
  });

  it("sorts a project by the user's own order, then star, then name", () => {
    const sessions = [session("a", { state: "needs-you" }), session("b", { marks: { starred: true } }), session("c", { marks: { order: 2 } }), session("d", { marks: { order: 1 } })];

    expect(drawnGroups(viewOf(sessions))).toEqual([["example", "d c b a"]]);
  });

  it("names a project by the user's group, else the repo, and puts sessions with neither last", () => {
    const sessions = [session("a", { repo: null }), session("b"), session("c", { marks: { group: "Alpha" } })];

    expect(drawnGroups(viewOf(sessions))).toEqual([["Alpha", "c"], ["example", "b"], [null, "a"]]);
  });

  it("puts the project holding the most urgent session first when sorting by urgency", () => {
    const sessions = [session("a", { repo: "alpha" }), session("b", { repo: "beta", state: "error" })];

    expect(drawnGroups(viewOf(sessions, { sort: "urgency" }))).toEqual([["beta", "b"], ["alpha", "a"]]);
  });
});

describe("panel fork tree", () => {
  it("draws a fork under its nearest predecessor that is running", () => {
    const sessions = [session("a"), session("b", { predecessors: [idOf("a")] }), session("d", { predecessors: [idOf("c"), idOf("b"), idOf("a")] })];

    expect(drawnGroups(viewOf(sessions))).toEqual([["example", "a(b(d))"]]);
  });

  it("a fork whose parent is not running is drawn at the top level", () => {
    expect(drawnGroups(viewOf([session("b", { predecessors: [idOf("a")] }), session("c")]))).toEqual([["example", "b c"]]);
  });

  it("a cycle in derived-from still lists every session once", () => {
    const sessions = [
      session("a", { predecessors: [idOf("a"), idOf("c"), idOf("b")] }),
      session("b", { predecessors: [idOf("a"), idOf("c")] }),
      session("c", { predecessors: [idOf("b"), idOf("a")] }),
    ];

    const [group] = viewOf(sessions).groups;

    expect(drawn(group?.entries ?? []).match(/[abc]/g)?.sort()).toEqual(["a", "b", "c"]);
  });

  it("a child that matches the filter is kept when its parent does not", () => {
    const sessions = [session("a"), session("b", { predecessors: [idOf("a")], marks: { tags: ["demo"] } })];

    expect(drawnGroups(viewOf(sessions, { filter: "#demo" }))).toEqual([["example", "b"]]);
  });

  it("a fork in another group than its parent is drawn in its own group", () => {
    const sessions = [session("a", { state: "idle" }), session("b", { state: "needs-you", predecessors: [idOf("a")] })];

    expect(drawnGroups(viewOf(sessions, { groupBy: "status" }))).toEqual([["needs-you", "b"], ["idle", "a"]]);
  });

  it("an urgent fork lifts its parent when sorting by urgency", () => {
    const sessions = [session("a", { state: "working" }), session("b"), session("c", { state: "needs-you", predecessors: [idOf("b")] })];

    expect(drawnGroups(viewOf(sessions, { sort: "urgency" }))).toEqual([["example", "b(c) a"]]);
  });

  it("does not take the same session id under another account for the parent", () => {
    const sessions = [session("a", { configDir: "/example/other" }), session("b", { predecessors: [idOf("a")] })];

    expect(drawnGroups(viewOf(sessions))).toEqual([["example", "a b"]]);
  });

  it("lists one session once per account and process, each with its own key", () => {
    const sessions = [session("a", { pid: 1 }), session("a", { pid: 2 }), session("a", { pid: 1, configDir: "/example/other" })];

    const keys = viewOf(sessions).groups.flatMap(({ entries }) => entries.map(({ key }) => key));

    expect(new Set(keys).size).toBe(3);
  });
});

describe("recently closed", () => {
  const closed = (name: string, sessionId = idOf(name)): PanelClosed => {
    const { configDir, cwd, repo, marks } = session(name);
    return { configDir, sessionId, name, cwd, repo, marks, closedAt: 5000 };
  };

  it("offers a resume command for each closed session that matches the filter", () => {
    const view = panelView({ sessions: [], closed: [closed("x"), closed("y")] }, { ...DEFAULTS, filter: "y" });

    expect(view.closed).toEqual([{ session: closed("y"), group: "example", resumeCommand: `titan sessions resume ${idOf("y")}` }]);
  });

  it("offers no command for an id that a shell could interpret", () => {
    expect(panelView({ sessions: [], closed: [closed("x", "x; echo hi")] }, DEFAULTS).closed[0]?.resumeCommand).toBeNull();
  });
});

it("a row goes on the wire without its pane's id", () => {
  const { restedAt, lookedAt, predecessors, ...facts } = session("a");
  const row: SessionRow = { ...facts, pane: { state: "open", uuid: "PANE-A" } };

  const sent = panelSession(row, { restedAt, lookedAt, predecessors });

  expect(panelStateSchema.parse({ sessions: [sent], closed: [], readAt: 1 }).sessions).toEqual([session("a")]);
  expect(JSON.stringify(sent)).not.toContain("PANE-A");
});
