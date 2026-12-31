import { silentLogger } from "@titan-design/daemon";
import type { Command } from "commander";
import type { Verbs } from "./cli-types.js";
import { activeWorkOrigin } from "./shepherd/active-work-origin.js";
import { activeWorkExpiryTasks } from "./shepherd/cleanup-ports.js";
import { expireFollowUps } from "./shepherd/follow-up-expiry.js";

/** `titan-factory follow-up-expiry --dry-run`: what serve's daily sweep would close. Only serve closes, so the flag is required. */
export function registerFollowUpExpiry(program: Command, { io, deps }: Verbs): void {
  program
    .command("follow-up-expiry")
    .description("list the low follow-up tasks serve's daily expiry sweep would close, writing nothing")
    .requiredOption("--dry-run", "print the ids and count; the only mode")
    .action(async () => {
      const ports = activeWorkExpiryTasks({ origin: activeWorkOrigin(io.env), ...(deps.fetch && { fetch: deps.fetch }) });
      const ids = await expireFollowUps(ports, silentLogger, { dryRun: true });
      io.stdout(`${[...ids, `${ids.length} follow-up task(s) would be closed`].join("\n")}\n`);
    });
}
