import { sessionMarksSchema } from "@titan-design/session-layout";
import { describe, expect, it } from "vitest";
import { forkRequestSchema, jumpRequestSchema, panelStateSchema } from "./contract.js";

const target = { configDir: "/example/account", sessionId: "a0000000-0000-4000-8000-000000000001" };
const marks = { group: "Example", order: 1, starred: true, colour: "#aabbcc", note: "a note", tags: ["demo"] };
const described = { ...target, name: "example", cwd: "/example/project", repo: null, marks };
const running = {
  ...described, pid: 1, state: "done", background: { agents: 0, shells: 0, loops: 0 },
  since: 1, restedAt: 1, lookedAt: null, predecessors: [], pane: "open",
};
const state = { sessions: [running], closed: [{ ...described, closedAt: 2 }], readAt: 3 };

describe.each([["jump", jumpRequestSchema], ["fork", forkRequestSchema]])("%s request", (_name, schema) => {
  it("takes a config dir and a session id", () => {
    expect(schema.parse(target)).toEqual(target);
  });

  it.each([
    ["an extra field", { ...target, command: "echo hi" }],
    ["no config dir", { sessionId: target.sessionId }],
    ["an empty config dir", { ...target, configDir: "" }],
    ["an id that reads as a flag", { ...target, sessionId: "--help" }],
  ])("refuses %s", (_case, body) => {
    expect(schema.safeParse(body).success).toBe(false);
  });
});

describe("state response", () => {
  it("carries sessions, closed sessions, the read time and an optional problem", () => {
    expect(panelStateSchema.parse(state)).toEqual(state);
    expect(panelStateSchema.parse({ ...state, problem: "could not read" }).problem).toBe("could not read");
  });

  it.each([
    ["at the top", { ...state, token: "example" }],
    ["in a session", { ...state, sessions: [{ ...running, transcript: "text" }] }],
    ["in a closed session", { ...state, closed: [{ ...state.closed[0], transcript: "text" }] }],
  ])("refuses a field it does not name %s", (_where, body) => {
    expect(panelStateSchema.safeParse(body).success).toBe(false);
  });

  it("carries every mark the store keeps", () => {
    expect(Object.keys(sessionMarksSchema.shape).sort()).toEqual(Object.keys(marks).sort());
  });
});
