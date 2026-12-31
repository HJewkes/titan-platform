import { resolve } from "node:path";
import { discoverProfiles } from "@titan-design/anthropic-account/node";
import { sessionPredecessors, type MarksStore } from "@titan-design/session-layout";
import { readLiveClaudeSessions, type LiveClaudeSession } from "@titan-design/session-read/live";
import type { SessionsPorts } from "./ports.js";
import { transcriptLines, type TranscriptOwner } from "./transcripts.js";

export interface SessionsHost {
  env: NodeJS.ProcessEnv;
  home: string;
  platform: NodeJS.Platform;
  ports: SessionsPorts;
}

/** Strict: a session left out for an unreadable pid file would be recorded as closed. */
const readLive = (configDirs: readonly string[], { ports }: SessionsHost): Promise<LiveClaudeSession[]> =>
  readLiveClaudeSessions(configDirs, { onUnreadable: "throw", ...(ports.probes ? { probes: ports.probes } : {}) });

const configDirsOf = ({ env, home }: SessionsHost, extra: readonly string[] = []): string[] => [
  ...new Set([...discoverProfiles({ env, home }).map(({ configDir }) => configDir), ...extra].map((dir) => resolve(dir))),
];

/** `extraConfigDirs` adds accounts that this shell's environment does not list. */
export const liveSessions = (host: SessionsHost, extraConfigDirs: readonly string[] = []): Promise<LiveClaudeSession[]> =>
  readLive(configDirsOf(host, extraConfigDirs), host);

/** Copies marks from the session this one was branched, forked or cleared from, unless it has its own. Reads whole transcripts. */
export function carryMarks(store: MarksStore, session: TranscriptOwner): void {
  const readTranscript = (sessionId: string): string[] | null => transcriptLines({ ...session, sessionId });
  store.carry(session, sessionPredecessors(session.sessionId, readTranscript));
}

interface ObservedSessions {
  live: LiveClaudeSession[];
  /** Those that `carry` has yet to settle. */
  unsettled: LiveClaudeSession[];
  readAt: Date;
}

/** Reads what is running and records it, which also records what has closed. Opens no transcript. */
export async function observeLive(store: MarksStore, host: SessionsHost): Promise<ObservedSessions> {
  const configDirs = configDirsOf(host);
  const readAt = host.ports.now();
  const live = await readLive(configDirs, host);
  return { live, unsettled: store.observe({ configDirs, live, readAt }), readAt };
}

/** Reads what is running and brings the store up to date with it. Every command that uses marks starts here. */
export async function syncStore(store: MarksStore, host: SessionsHost): Promise<LiveClaudeSession[]> {
  const { live, unsettled } = await observeLive(store, host);
  for (const session of unsettled) carryMarks(store, session);
  return live;
}
