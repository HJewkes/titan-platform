import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { partialFake } from "@titan-design/test-kit";
import { factoryBuildPorts } from "./production.js";

const PRINT_ENV = [process.execPath, "-e", "process.stdout.write(JSON.stringify(process.env))"];

async function childEnv(env: Record<string, string>, passEnv?: string[]): Promise<Record<string, string>> {
  const ports = factoryBuildPorts({ port: partialFake(), agentChatBin: "agent-chat" });
  const done = await ports.run(PRINT_ENV, { cwd: tmpdir(), env, ...(passEnv && { passEnv }), signal: new AbortController().signal });
  return z.record(z.string(), z.string()).parse(JSON.parse(done.stdout));
}

describe("the env of a repo command", () => {
  afterEach(() => void vi.unstubAllEnvs());

  it("carries only PATH, HOME, USER and the build's own names when the spec names nothing", async () => {
    vi.stubEnv("DEMO_SCRATCH", "/scratch/demo");

    const env = await childEnv({ BS_SLICE: "shell" });

    expect(env.BS_SLICE).toBe("shell");
    expect(env.PATH).toBe(process.env.PATH);
    expect(env).not.toHaveProperty("DEMO_SCRATCH");
    expect(env).not.toHaveProperty("TMPDIR");
  });

  it("adds each named variable serve has, and skips one it lacks", async () => {
    vi.stubEnv("DEMO_SCRATCH", "/scratch/demo");
    vi.stubEnv("DEMO_UNSET", undefined);

    const env = await childEnv({ BS_SLICE: "shell" }, ["DEMO_SCRATCH", "DEMO_UNSET"]);

    expect(env.DEMO_SCRATCH).toBe("/scratch/demo");
    expect(env).not.toHaveProperty("DEMO_UNSET");
    expect(env.BS_SLICE).toBe("shell");
  });

  it("keeps the build's value when a named variable is one it sets itself", async () => {
    vi.stubEnv("BS_SLICE", "from-serve");

    const env = await childEnv({ BS_SLICE: "shell" }, ["BS_SLICE"]);

    expect(env.BS_SLICE).toBe("shell");
  });
});
