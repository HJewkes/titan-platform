import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TaskSchema } from "@titan-design/pm";
import { describe, expect, it } from "vitest";
import { readDepStates } from "./dep-states.js";
import { fakeRpc, shadowHome, task } from "./tick.test-helpers.js";

type Row = Record<string, unknown>;

/** The states of `AL-1`'s deps over the filed rows and one archived `zeta/ZZ-3`. */
async function statesOf(dep: string[], filed: Row[]) {
  const { activeRoot } = shadowHome();
  const archive = join(activeRoot, "zeta", "tasks", "archive");
  mkdirSync(archive, { recursive: true });
  writeFileSync(join(archive, "ZZ-3.yml"), "");
  const { fetch, commands } = fakeRpc({ tasks: filed, bets: [] });
  const states = await readDepStates({ origin: "http://127.0.0.1:1", fetch }, activeRoot, [TaskSchema.parse(task(1, { dep }))]);
  return { states: Object.fromEntries(states), commands };
}

describe("readDepStates", () => {
  it("an archived dep is closed, and an id filed nowhere has no state", async () => {
    expect((await statesOf(["ZZ-3", "AL-90"], [])).states).toEqual({ "ZZ-3": "closed" });
  });

  it("an open dep stays open when an archived file has its id", async () => {
    expect((await statesOf(["ZZ-3"], [task(3, { id: "ZZ-3" })])).states).toEqual({ "ZZ-3": "open" });
  });

  it("an id filed closed in one initiative and open in another is open", async () => {
    const open = task(7, { slug: "zeta" });
    const closed = task(7, { status: "done" });

    expect((await statesOf(["AL-7"], [open, closed])).states).toEqual({ "AL-7": "open" });
    expect((await statesOf(["AL-7"], [closed, open])).states).toEqual({ "AL-7": "open" });
  });

  it("tasks without deps read nothing", async () => {
    expect(await statesOf([], [])).toEqual({ states: {}, commands: [] });
  });
});
