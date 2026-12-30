import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { realSessionsPorts } from "./ports.js";

describe("listTtys", () => {
  it("gives a running pid and its terminal on one line, and leaves out one that has exited", async () => {
    const exited = spawnSync("true").pid;

    const listing = await realSessionsPorts.listTtys([process.pid, exited]);

    expect(listing.trim().split("\n")).toEqual([expect.stringMatching(new RegExp(`^${process.pid}\\s+\\S+$`))]);
  });

  it("answers with nothing when none of the pids runs", async () => {
    expect((await realSessionsPorts.listTtys([spawnSync("true").pid])).trim()).toBe("");
  });
});
