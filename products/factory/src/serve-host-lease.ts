/**
 * The factory host lease: `$AGENT_CHAT_HOME/factory-host`, else `~/.agent-chat/factory-host`,
 * holds one hostname. Serve refuses to start on any other host; no file means no lease.
 * An empty or unreadable file refuses too, since it cannot show the lease is this host's.
 */
import { readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";

/** Surrounding whitespace and case are ignored, as hostnames are case-insensitive; domain suffixes are not. */
export function assertHostLease(host: string = hostname()): void {
  const file = join(process.env.AGENT_CHAT_HOME || join(homedir(), ".agent-chat"), "factory-host");
  const leased = readLease(file);
  if (leased === undefined) return;
  if (leased === "") throw new Error(`factory host lease ${file} is empty; refusing to start`);
  if (leased.toLowerCase() === host.toLowerCase()) return;
  throw new Error(`factory host lease ${file} names host "${leased}", but this host is "${host}"; refusing to start`);
}

function readLease(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8").trim();
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") return undefined;
    throw new Error(`factory host lease ${file} is unreadable (${String(err)}); refusing to start`, { cause: err });
  }
}
