import { dataFence } from "@titan-design/agent-dispatch";
import { z } from "zod";
import { NO_RUN_CHECK } from "./ci-norun.js";

const RedPayload = z.looseObject({ failing: z.array(z.looseObject({ name: z.string() })) });

/** The ci-red wake for a head no CI ran on asks for a fresh commit; absent for any other red. */
export function noRunWake(headSha: string, payload: unknown): { reason: string; payload: string } | undefined {
  const red = RedPayload.safeParse(payload);
  const check = red.success ? red.data.failing.find((entry) => entry.name.startsWith(NO_RUN_CHECK)) : undefined;
  if (check === undefined) return undefined;
  const reason = `GitHub started no CI run at head ${headSha}, because its commit message carries a skip token, so its required checks will never report. Push a fresh commit whose message carries no skip token; an empty commit is enough.`;
  return { reason, payload: dataFence("skip token", check.name.slice(NO_RUN_CHECK.length)) };
}
