import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { buildClaudePrintArgs } from "./claude-print.js";
import { prepareEnv } from "./env.js";
import { runAgent } from "./run.js";
import type { AgentRunConfig } from "./types.js";

// Needs a logged-in claude CLI and spends a few cents. Reads only files in a temp dir it creates.
// TITAN_TEST_HOST_STATE=1 AGENT_LIVE=1 pnpm vitest run claude-print.smoke
const live = process.env.AGENT_LIVE === "1";
const CANARY = "CANARY-7Q4Z-PLUM";
const ASK = "If the text CANARY- followed by letters and digits appears anywhere in this conversation, reply with that whole code. Otherwise reply NONE.";

describe.skipIf(!live)("file mentions against the real claude CLI", () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "claude-print-smoke-"));
    writeFileSync(join(dir, "notes.txt"), `Synthetic note. The code is ${CANARY}.\n`);
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const config = (prompt: string): AgentRunConfig => ({
    harness: "claude-print", prompt, cwd: dir, model: "haiku", systemPrompt: "Answer in one short line.", maxTurns: 1, maxBudgetUsd: 0.1,
  });

  const rawReply = (prompt: string): string => {
    const stdout = execFileSync("claude", buildClaudePrintArgs(config(prompt)), { cwd: dir, env: prepareEnv(), input: prompt, encoding: "utf8" });
    return z.object({ result: z.string() }).parse(JSON.parse(stdout)).result;
  };

  it.each([
    ["an absolute path", () => `${ASK}\nSee @${join(dir, "notes.txt")} please.`],
    ["a bare relative file", () => `${ASK}\nSee @notes.txt please.`],
    ["a mention at the start of a line", () => `${ASK}\n@notes.txt`],
    ["a mention at the start of the prompt", () => `@notes.txt\n${ASK}`],
  ])("the CLI expands %s, and the harness stops it", async (_form, prompt) => {
    expect(rawReply(prompt())).toContain(CANARY);

    const result = await runAgent(config(prompt()));

    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.output).not.toContain(CANARY);
  }, 120_000);

  it("a scoped package name and a diff hunk header come back as they were written", async () => {
    const lines = "@example-scope/widgets\n@@ -1,3 +1,4 @@";

    const result = await runAgent(config(`Copy these two lines exactly, with nothing else:\n${lines}`));

    expect(result.ok && result.output.trim()).toBe(lines);
  }, 120_000);
});
