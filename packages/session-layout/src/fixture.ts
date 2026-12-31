import type { ItermSessionLayout } from "@titan-design/agent-surface";
import type { SavedPane, SessionLayout } from "./schema.js";

export const SESSION_A = "00000000-0000-4000-8000-00000000000a";
export const SESSION_B = "00000000-0000-4000-8000-00000000000b";
export const SESSION_C = "00000000-0000-4000-8000-00000000000c";
export const DEFAULT_CONFIG_DIR = "/example/claude-default";

export const itermPane = (uuid: string, columns = 60, rows = 40): ItermSessionLayout => ({
  uuid,
  tty: "/dev/ttys001",
  columns,
  rows,
  profileName: "Default",
  name: `title of ${uuid}`,
});

const shape = { cwd: "/example/project", profile: "Default", columns: 60, rows: 40 };

export const claudePane = (id = SESSION_A, configDir: string | null = null): Extract<SavedPane, { kind: "claude" }> => ({
  kind: "claude",
  ...shape,
  session: { id, configDir, name: "example session" },
});

export const shellPane = (cwd: string | null = "/example/project"): Extract<SavedPane, { kind: "shell" }> => ({ kind: "shell", ...shape, cwd });

/** One window holding one tab per list, each tab's panes side by side. */
export function saveOf(...tabs: Record<string, SavedPane>[]): SessionLayout {
  return {
    schema: "titan-session-layout/v1",
    name: "example",
    savedAt: "2026-01-01T00:00:00.000Z",
    host: "example-mac",
    versions: { claude: "0.0.0", iterm2: null },
    windows: [
      {
        bounds: { x: 0, y: 0, width: 1200, height: 800 },
        tabs: tabs.map((panes, at) => {
          const leaves = Object.keys(panes).map((pane) => ({ pane }));
          const [only] = leaves;
          const root = leaves.length === 1 && only ? only : { split: "vertical" as const, children: leaves };
          return { selected: at === 0, fidelity: "approximate" as const, root };
        }),
      },
    ],
    panes: Object.fromEntries(tabs.flatMap((panes) => Object.entries(panes))),
    marks: {},
  };
}

/** The record Claude Code 2.1.358 writes near the top of a transcript, in the shape a real /branch, /clear and fork gave it. */
export const derivedFrom = (sessionId: string, ...sessions: [id: string, via: string][]): string =>
  JSON.stringify({ type: "derived-from", v: 1, sessionId, sessions: sessions.map(([id, via]) => ({ type: "claude_code_session", id, via })) });
