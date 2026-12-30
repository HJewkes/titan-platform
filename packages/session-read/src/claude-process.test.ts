import { describe, expect, it } from "vitest";
import { procCommand, SYSTEM_PROBES } from "./claude-process.js";

describe("procCommand", () => {
  it("names the executable from argv[0] of /proc/<pid>/cmdline, not the thread name", () => {
    const read = (file: string) => {
      expect(file).toBe("/proc/321/cmdline");
      return "/usr/bin/node\0/opt/claude/cli.js\0--resume\0";
    };

    expect(procCommand(321, read)).toBe("/usr/bin/node");
  });

  it("reports null when the cmdline is unreadable", () => {
    const unreadable = () => {
      throw new Error("ENOENT");
    };

    expect(procCommand(1, unreadable)).toBeNull();
  });

  it("reports null when the cmdline is empty", () => {
    expect(procCommand(1, () => "")).toBeNull();
  });
});

describe("SYSTEM_PROBES", () => {
  it("sees this test's own process as alive and running node", () => {
    expect(SYSTEM_PROBES.isAlive(process.pid)).toBe(true);
    expect(SYSTEM_PROBES.getCommand(process.pid)).toContain("node");
  });

  it("does not report a pid that names a process group as alive", () => {
    expect(SYSTEM_PROBES.isAlive(0)).toBe(false);
    expect(SYSTEM_PROBES.isAlive(-1)).toBe(false);
  });
});
