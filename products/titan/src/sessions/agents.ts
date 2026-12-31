import { warn, type SessionsIo } from "./on-mac.js";

/** Agent names by lower-case session id. When agent-chat cannot be asked it warns and knows none. */
export async function agentsBySession(io: SessionsIo): Promise<ReadonlyMap<string, string>> {
  try {
    const agents = await io.ports.listAgents();
    return new Map(agents.filter(({ sessionId }) => sessionId !== "").map(({ sessionId, name }) => [sessionId.toLowerCase(), name]));
  } catch {
    warn(io, "agent-chat could not be asked which sessions are its agents, so an agent may be treated as a plain session");
    return new Map();
  }
}
