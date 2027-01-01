/**
 * `mcp stop` must not call a daemon stopped while it is still serving: removing
 * its pid file then leaves an orphan that status and restart cannot find.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as paths from '../utils/paths.js';
import { readPidFile, writePidFile } from '../server/lifecycle.js';
import mcpStop from './mcp-stop.js';

const DAEMON_PID = 424_242;

let tmp: string;

/** Every signal is intercepted, so no real process is ever touched. */
function stubDaemon(diesOn: NodeJS.Signals | null): NodeJS.Signals[] {
  const sent: NodeJS.Signals[] = [];
  let alive = true;
  vi.spyOn(process, 'kill').mockImplementation((_pid: number, sig?: string | number) => {
    if (sig === 0) {
      if (!alive) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
      return true;
    }
    sent.push(sig as NodeJS.Signals);
    if (sig === diesOn) alive = false;
    return true;
  });
  return sent;
}

/** File reads inside run() are real I/O, so the clock must keep advancing until it settles. */
async function runToEnd(): Promise<unknown> {
  vi.useFakeTimers();
  const state = { settled: false };
  const outcome = mcpStop
    .run({}, { activeRoot: tmp, warnings: [], format: 'json' })
    .catch((err: Error) => err)
    .finally(() => {
      state.settled = true;
    });
  while (!state.settled) await vi.advanceTimersByTimeAsync(1_000);
  return outcome;
}

beforeEach(async () => {
  tmp = mkdtempSync(path.join(tmpdir(), 'aw-mcp-stop-'));
  vi.spyOn(paths, 'getStateRoot').mockReturnValue(tmp);
  await writePidFile(DAEMON_PID, { port: 8123, version: '0.1.0', started: 'x' });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

describe('mcp stop', () => {
  it('sends SIGKILL to a daemon that ignores SIGTERM before reporting it stopped', async () => {
    const sent = stubDaemon('SIGKILL');

    await expect(runToEnd()).resolves.toEqual({ stopped: true, pid: DAEMON_PID });

    expect(sent).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it('fails and keeps the pid file when the daemon survives SIGKILL', async () => {
    stubDaemon(null);

    await expect(runToEnd()).resolves.toMatchObject({
      message: expect.stringMatching(/survived SIGTERM and SIGKILL/),
    });

    expect((await readPidFile())?.pid).toBe(DAEMON_PID);
  });
});
