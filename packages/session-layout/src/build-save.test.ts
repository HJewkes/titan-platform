import { describe, expect, it } from "vitest";
import { buildSave, type PaneOccupant, type SaveInput } from "./build-save.js";
import { DEFAULT_CONFIG_DIR, itermPane, SESSION_A, SESSION_B } from "./fixture.js";

const session = (sessionId: string, configDir = DEFAULT_CONFIG_DIR) => ({ sessionId, configDir, cwd: "/example/project", name: "example session" });

const bounds = { x: 0, y: 0, width: 1200, height: 800 };

const input = (occupants: Record<string, PaneOccupant>, more: Partial<SaveInput> = {}): SaveInput => ({
  name: "example",
  savedAt: new Date("2026-01-01T00:00:00Z"),
  host: "example-mac",
  versions: { claude: "0.0.0", iterm2: "0.0.0" },
  layout: { windows: [{ bounds, tabs: [{ selected: true, sessions: Object.keys(occupants).map((uuid) => itermPane(uuid)) }] }] },
  occupants: new Map(Object.entries(occupants)),
  marks: new Map(),
  defaultConfigDir: DEFAULT_CONFIG_DIR,
  ...more,
});

const shape = { profile: "Default", columns: 60, rows: 40 };

describe("buildSave", () => {
  it("records each kind of pane with what it needs to come back", () => {
    const save = buildSave(
      input({
        AAAA: { kind: "claude", session: session(SESSION_A) },
        BBBB: { kind: "agent-chat", session: session(SESSION_B), agent: "alice" },
        CCCC: { kind: "remote" },
        DDDD: { kind: "shell", cwd: "/example/other" },
      }),
    );

    expect(save.panes).toEqual({
      p1: { kind: "claude", cwd: "/example/project", ...shape, session: { id: SESSION_A, configDir: null, name: "example session" } },
      p2: { kind: "agent-chat", cwd: "/example/project", ...shape, session: { id: SESSION_B, configDir: null, name: "example session" }, agent: "alice" },
      p3: { kind: "remote", cwd: null, ...shape, title: "title of CCCC" },
      p4: { kind: "shell", cwd: "/example/other", ...shape },
    });
  });

  it("keeps an agent whose name holds an underscore", () => {
    const save = buildSave(input({ AAAA: { kind: "agent-chat", session: session(SESSION_A), agent: "my_agent" } }));

    expect(save.panes.p1).toMatchObject({ agent: "my_agent" });
  });

  it("keeps the config dir of a session that is not on the default account", () => {
    const save = buildSave(input({ AAAA: { kind: "claude", session: session(SESSION_A, "/example/claude-work") } }));

    expect(save.panes.p1).toMatchObject({ session: { configDir: "/example/claude-work" } });
  });

  it("saves a pane nobody identified as a shell with an unknown cwd", () => {
    const save = buildSave(input({ AAAA: { kind: "remote" } }, { occupants: new Map() }));

    expect(save.panes.p1).toEqual({ kind: "shell", cwd: null, ...shape });
  });

  it("keeps windows, tabs and the selected tab in order, with splits marked approximate", () => {
    const tabs = [
      { selected: false, sessions: [itermPane("AAAA"), itermPane("BBBB")] },
      { selected: true, sessions: [itermPane("CCCC")] },
    ];
    const save = buildSave(input({}, { layout: { windows: [{ bounds, tabs }, { bounds, tabs: [{ selected: true, sessions: [itermPane("DDDD")] }] }] } }));

    expect(save.windows).toEqual([
      {
        bounds,
        tabs: [
          { selected: false, fidelity: "approximate", root: { split: "vertical", children: [{ pane: "p1" }, { pane: "p2" }] } },
          { selected: true, fidelity: "approximate", root: { pane: "p3" } },
        ],
      },
      { bounds, tabs: [{ selected: true, fidelity: "approximate", root: { pane: "p4" } }] },
    ]);
  });

  it("files a session's marks under the pane that shows it and drops marks of sessions not open", () => {
    const marks = { group: "Example", order: 1, starred: true, colour: "#3d85c6", note: "", tags: ["demo"] };
    const occupants: Record<string, PaneOccupant> = { AAAA: { kind: "shell", cwd: null }, BBBB: { kind: "claude", session: session(SESSION_A) } };
    const save = buildSave(input(occupants, { marks: new Map([[SESSION_A, marks], [SESSION_B, marks]]) }));

    expect(save.marks).toEqual({ p2: marks });
  });

  it("throws rather than return a save its own schema refuses", () => {
    expect(() => buildSave(input({}, { name: "../escape" }))).toThrow(/plain file name/);
  });
});
