import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexExecCapabilities, type CodexRunRequest, type HarnessAdapter, type HarnessRunResult } from "@titan-design/agent";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { codexUnavailable, createJudgeHarness, JudgeConfigSchema } from "./eval-harness.js";

describe("createJudgeHarness", () => {
  it("keeps a codex judge's conversations under the explainer-eval namespace", async () => {
    const targets: CodexRunRequest["target"][] = [];
    const adapter: HarnessAdapter<"codex"> = {
      descriptor: codexExecCapabilities(),
      run: async <T>(request: CodexRunRequest<T>): Promise<HarnessRunResult<T, "codex">> => {
        targets.push(request.target);
        return { ok: false, harness: "codex", failure: { kind: "runtime_error", reason: "fake" }, usage: [] };
      },
    };
    const config = JudgeConfigSchema.parse({ provider: "codex", model: "gpt-x" });

    await createJudgeHarness(config, { codexAdapter: () => adapter, cwd: "/work" })({ prompt: "p", schema: z.strictObject({ ok: z.boolean() }) });

    expect(targets).toEqual([{ kind: "fresh", namespace: "explainer-eval" }]);
  });
});

describe("codexUnavailable", () => {
  it("admits a default executable on PATH and refuses an absent PATH executable", async () => {
    const home = mkdtempSync(join(tmpdir(), "codex-home-"));
    const binary = join(home, "codex");
    const help = readFileSync(new URL("../../../packages/agent/src/fixtures/codex-0.162.1/exec-help.txt", import.meta.url), "utf8");
    try {
      writeFileSync(binary, `#!${process.execPath}\nconsole.log(process.argv.includes('--version') ? 'codex-cli 0.162.1' : ${JSON.stringify(help)});\n`, { mode: 0o700 });
      writeFileSync(join(home, "auth.json"), "{}");
      expect(await codexUnavailable({}, { PATH: home, CODEX_HOME: home })).toBeNull();
      rmSync(binary);
      expect(await codexUnavailable({}, { PATH: home, CODEX_HOME: home })).toContain("could not verify Codex CLI version");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it("treats an empty CODEX_HOME as unset and finds the login under the home directory", async () => {
    const home = mkdtempSync(join(tmpdir(), "codex-home-"));
    const help = readFileSync(new URL("../../../packages/agent/src/fixtures/codex-0.162.1/exec-help.txt", import.meta.url), "utf8");
    try {
      writeFileSync(join(home, "codex"), `#!${process.execPath}\nconsole.log(process.argv.includes('--version') ? 'codex-cli 0.162.1' : ${JSON.stringify(help)});\n`, { mode: 0o700 });
      mkdirSync(join(home, ".codex"));
      writeFileSync(join(home, ".codex", "auth.json"), "{}");
      vi.stubEnv("HOME", home);
      expect(await codexUnavailable({}, { PATH: home, CODEX_HOME: "" })).toBeNull();
    } finally {
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
