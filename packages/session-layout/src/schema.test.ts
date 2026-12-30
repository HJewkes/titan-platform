import { describe, expect, it } from "vitest";
import { claudePane, saveOf, shellPane } from "./fixture.js";
import { sessionLayoutSchema } from "./schema.js";

const accepts = (save: unknown): boolean => sessionLayoutSchema.safeParse(save).success;

describe("sessionLayoutSchema", () => {
  it("reads back a save written as JSON", () => {
    const save = saveOf({ p1: claudePane(), p2: shellPane() });

    expect(sessionLayoutSchema.parse(JSON.parse(JSON.stringify(save)))).toEqual(save);
  });

  it("refuses an unknown schema value", () => {
    expect(accepts({ ...saveOf({ p1: shellPane() }), schema: "titan-session-layout/v2" })).toBe(false);
  });

  it.each(["../escape", "a/b", ".hidden", ""])("refuses the save name %j, which is not a plain file name", (name) => {
    expect(accepts({ ...saveOf({ p1: shellPane() }), name })).toBe(false);
  });

  it("refuses a session id that claude could read as a flag", () => {
    expect(accepts(saveOf({ p1: claudePane("--dangerously-skip-permissions") }))).toBe(false);
  });

  it("refuses an agent name that carries shell syntax", () => {
    expect(accepts(saveOf({ p1: { ...claudePane(), kind: "agent-chat", agent: "alice; true" } }))).toBe(false);
  });

  it("refuses a layout naming a pane that is not described", () => {
    expect(accepts({ ...saveOf({ p1: shellPane() }), panes: {} })).toBe(false);
  });

  it("refuses a pane placed in two tabs", () => {
    expect(accepts(saveOf({ p1: shellPane() }, { p1: shellPane() }))).toBe(false);
  });

  it("refuses a pane that no tab holds", () => {
    const save = saveOf({ p1: shellPane() });

    expect(accepts({ ...save, panes: { ...save.panes, p2: shellPane() } })).toBe(false);
  });
});
