import {
  readLiveClaudeSessions,
  UnreadablePidFileError,
  type ProcessProbes,
} from '@titan-design/session-read/live';
import { ValidationError } from '../errors.js';

/** Which Claude session ids a running `claude` process holds right now. */
export type LiveSessionIds = () => Promise<Set<string>>;

/**
 * Fails closed: a pid file or directory that cannot be read aborts the run,
 * since treating it as dead could recover a session that is still running.
 */
export function liveSessionIdsFrom(configDirs: string[], probes?: ProcessProbes): LiveSessionIds {
  return async () => {
    try {
      const sessions = await readLiveClaudeSessions(configDirs, { onUnreadable: 'throw', probes });
      return new Set(sessions.map((session) => session.sessionId));
    } catch (err) {
      if (!(err instanceof UnreadablePidFileError)) throw err;
      throw new ValidationError(
        `Cannot tell whether a claude process holds a session: ${err.message}. ` +
          'Nothing was recovered; fix or remove the file and run again.',
      );
    }
  };
}
