import type * as ChildProcessModule from "node:child_process";
import { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import { Command } from "commander";
import { expect, it, vi } from "vitest";
import { addRigCommands } from "./cli.js";

const spawned = vi.hoisted((): { next: unknown } => ({ next: undefined }));
vi.mock("node:child_process", async (original) => ({ ...(await original<typeof ChildProcessModule>()), spawn: () => spawned.next }));

it("quotes stderr that is read only after the capture child's exit event", async () => {
  const stderr = new PassThrough();
  const child = Object.assign(new ChildProcess(), { stdout: new PassThrough(), stderr });
  spawned.next = child;
  const program = new Command("t").exitOverride();
  addRigCommands(program, {
    write: () => undefined,
    thermal: () => Promise.resolve(""),
    probe: () => ({ now: () => 0n, cpuUsage: () => ({ user: 0, system: 0 }), rssBytes: () => 0, children: () => Promise.resolve({ cpu: 0, rssBytes: 0 }) }),
    sleep: () => new Promise(() => undefined),
  });

  const running = expect(program.parseAsync(["rig", "capture-cost", "--route", "sox-mic", "--device", "Test Mic"], { from: "user" })).rejects.toThrow(/exited with code 2 .*no such device/);
  await vi.waitFor(() => expect(child.listenerCount("error")).toBe(1));
  child.emit("exit", 2, null);
  await new Promise((resolve) => setImmediate(resolve));
  stderr.write("sox FAIL: no such device\n");
  await new Promise((resolve) => setImmediate(resolve));
  child.emit("close", 2, null);

  await running;
});
