import { existsSync } from "node:fs";
import { join } from "node:path";
import { checkCodexAvailable, createJudgeHarness as createAgentJudgeHarness, type JudgeConfig, type JudgeHarness, type JudgeHarnessDeps } from "@titan-design/agent";
import { codexHome } from "@titan-design/session-read";

export {
  JUDGE_PROVIDERS,
  JudgeConfigSchema,
  judgeIdentity,
  judgeLabel,
  type JudgeCall,
  type JudgeConfig,
  type JudgeHarness,
  type JudgeHarnessDeps,
  type JudgeReply,
} from "@titan-design/agent";

/** The shared judge harness, with codex conversations kept under the explainer's own namespace. */
export const createJudgeHarness = (config: JudgeConfig, deps: JudgeHarnessDeps = {}): JudgeHarness =>
  createAgentJudgeHarness(config, { namespace: "explainer-eval", ...deps });

/**
 * Why a codex judge cannot run on this host, or null. Codex keeps its ChatGPT login in
 * `$CODEX_HOME/auth.json`; the existing login-file presence hint remains separate
 * from the shared version/capability probe. This is async and starts no model.
 */
export async function codexUnavailable(config: Pick<JudgeConfig, "executable_path">, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const available = await checkCodexAvailable({ executablePath: config.executable_path, env, requiredCapabilities: ["output_schema"] });
  if (!available.ok) return available.failure.reason;
  const auth = join(codexHome(env), "auth.json");
  return existsSync(auth) ? null : `codex is not logged in on this host (no ${auth}); run \`codex login\` with the judge's account, then rerun`;
}
