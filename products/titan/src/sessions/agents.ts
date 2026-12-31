import { warn, type SessionsIo } from "./on-mac.js";

/** Printed wherever an unavailable roster stops something. */
export const SKIP_AGENT_CHECK_HINT = "start agent-chat, or pass --skip-agent-check to treat every session as a plain one";

/** Agent names by lower-case session id, or null when agent-chat is installed and cannot say. `skipCheck` turns that null into a warning. */
export async function agentsBySession(io: SessionsIo, skipCheck: boolean): Promise<ReadonlyMap<string, string> | null> {
  try {
    const agents = await io.ports.listAgents();
    return new Map(agents.filter(({ sessionId }) => sessionId !== "").map(({ sessionId, name }) => [sessionId.toLowerCase(), name]));
  } catch {
    if (!skipCheck) return null;
    warn(io, "agent roster unavailable, so an agent may be treated as a plain session");
    return new Map();
  }
}
