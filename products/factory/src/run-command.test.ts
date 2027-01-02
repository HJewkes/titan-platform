import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { relativeImports } from "./test-support/relative-imports.js";
import { runCommand } from "./run-command.js";

describe("run-command leaf", () => {
  it("imports no relative module, so no service or deploy file can close a cycle through it", () => {
    expect(relativeImports("run-command.ts")).toEqual([]);
  });
});

describe("runCommand", () => {
  it("resolves with the output of a command that exits 0", async () => {
    expect(await runCommand(process.execPath, ["-e", "process.stdout.write('loaded')"])).toEqual({ code: 0, stdout: "loaded", stderr: "" });
  });

  it("resolves with the exit code and stderr of a command that fails, instead of rejecting", async () => {
    const result = await runCommand(process.execPath, ["-e", "process.stderr.write('Bootstrap failed'); process.exit(5)"]);

    expect(result).toEqual({ code: 5, stdout: "", stderr: "Bootstrap failed" });
  });

  it("resolves undefined when the binary is not on PATH", async () => {
    expect(await runCommand("tp-574-no-such-binary", ["mcp", "add"])).toBeUndefined();
  });

  it("writes a gh-calls line for a gh read, as the deploy pacer makes", async () => {
    const state = mkdtempSync(join(tmpdir(), "run-command-gh-"));
    writeFileSync(join(state, "gh"), "#!/bin/sh\necho 'gh: Forbidden (HTTP 403)' >&2\nexit 1\n");
    chmodSync(join(state, "gh"), 0o755);
    vi.useFakeTimers({ now: Date.parse("2027-01-02T08:00:00Z"), toFake: ["Date"] });
    vi.stubEnv("XDG_STATE_HOME", state);
    vi.stubEnv("PATH", `${state}:${process.env.PATH}`);

    await runCommand("gh", ["api", "repos/octo/demo/commits/main/pulls"]);

    vi.useRealTimers();
    vi.unstubAllEnvs();
    const logged: unknown = JSON.parse(readFileSync(join(state, "gh-calls", "2027-01-02.jsonl"), "utf8"));
    rmSync(state, { recursive: true });
    expect(logged).toMatchObject({ route: "repos/{o}/{r}/commits/main/pulls", status: 403 });
  });
});
