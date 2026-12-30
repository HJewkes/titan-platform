import type { ClosedSession } from "@titan-design/session-layout";
import { clean } from "./text.js";

type Named = Pick<ClosedSession, "configDir" | "sessionId" | "name">;

/** A request the command understood but cannot carry out; its message is for the user. */
export class SessionsRefused extends Error {}

const keyOf = ({ configDir, sessionId }: Named): string => JSON.stringify([configDir, sessionId]);

/** Every entry for the one session `wanted` names: by whole id, else by name, else by the start of its id. */
export function findSession<T extends Named>(wanted: string, sessions: readonly T[]): [T, ...T[]] | null {
  const rules: ((session: T) => boolean)[] = [
    ({ sessionId }) => sessionId === wanted,
    ({ name }) => name !== null && (name === wanted || clean(name) === wanted),
    ({ sessionId }) => wanted !== "" && sessionId.startsWith(wanted),
  ];
  const matches = rules.map((rule) => sessions.filter(rule)).find((found) => found.length > 0) ?? [];
  const [first, ...rest] = matches;
  if (first === undefined) return null;
  const ids = new Map(matches.map((match) => [keyOf(match), `${match.sessionId} (${match.configDir})`]));
  if (ids.size > 1) throw new SessionsRefused(`"${wanted}" matches several sessions: ${[...ids.values()].join(", ")}`);
  return [first, ...rest];
}
