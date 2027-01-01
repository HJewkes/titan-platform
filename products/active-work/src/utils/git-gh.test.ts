import type * as childProcess from 'node:child_process';
import { spawn } from 'node:child_process';
import { getEventListeners } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGitRunner, resetRunners } from './git-gh.js';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof childProcess>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

const CASE_TIMEOUT_MS = 20_000;
// Bounds the child when the signal is ignored, so that shows up as a wrong error.
const RUNNER_TIMEOUT_MS = 5_000;
const SLEEPER =
  "require('node:fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 30000);";

let dir: string;
let pidFile: string;

beforeEach(() => {
  resetRunners();
  vi.mocked(spawn).mockClear();
  dir = mkdtempSync(path.join(tmpdir(), 'aw-git-gh-'));
  pidFile = path.join(dir, 'pid');
});

afterEach(() => {
  const pid = readPid();
  if (pid !== null && isAlive(pid)) process.kill(pid, 'SIGKILL');
  rmSync(dir, { recursive: true, force: true });
});

function readPid(): number | null {
  if (!existsSync(pidFile)) return null;
  const pid = Number(readFileSync(pidFile, 'utf8'));
  return pid > 0 ? pid : null;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function runNode(script: string, signal: AbortSignal) {
  return getGitRunner()(process.execPath, ['-e', script, pidFile], {
    signal,
    timeoutMs: RUNNER_TIMEOUT_MS,
  });
}

describe('default runner abort signal', () => {
  it(
    'kills the running child and rejects when the signal aborts',
    async () => {
      const controller = new AbortController();
      const outcome = runNode(SLEEPER, controller.signal).catch((err: unknown) => err);
      const pid = await vi.waitFor(
        () => {
          const found = readPid();
          if (found === null) throw new Error('the child has not written its pid');
          return found;
        },
        { timeout: RUNNER_TIMEOUT_MS },
      );

      controller.abort();

      expect(await outcome).toEqual(new Error(`${process.execPath} aborted`));
      await vi.waitFor(() => expect(isAlive(pid)).toBe(false));
    },
    CASE_TIMEOUT_MS,
  );

  it(
    'starts no child when the signal is already aborted',
    async () => {
      const outcome = await runNode(SLEEPER, AbortSignal.abort()).catch((err: unknown) => err);

      expect(outcome).toEqual(new Error(`${process.execPath} aborted`));
      expect(spawn).not.toHaveBeenCalled();
    },
    CASE_TIMEOUT_MS,
  );

  it(
    'leaves no listener on the signal once the child closes',
    async () => {
      const controller = new AbortController();

      const result = await runNode('', controller.signal);

      expect(result.code).toBe(0);
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    },
    CASE_TIMEOUT_MS,
  );
});
