import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ValidationError } from '../errors.js';
import { liveSessionIdsFrom } from './live-claude-sessions.js';

let configDir: string;

beforeEach(() => {
  configDir = mkdtempSync(path.join(os.tmpdir(), 'aw-live-sessions-'));
  mkdirSync(path.join(configDir, 'sessions'));
});

afterEach(() => {
  rmSync(configDir, { recursive: true, force: true });
});

function writePidFile(pid: number, sessionId: string): void {
  const file = path.join(configDir, 'sessions', `${pid}.json`);
  writeFileSync(file, JSON.stringify({ pid, sessionId, cwd: '/tmp' }));
}

const claudeAt = (pids: number[]) => ({
  isAlive: (pid: number) => pids.includes(pid),
  getCommand: () => '/opt/bin/claude',
});

describe('liveSessionIdsFrom', () => {
  it('returns the ids of live sessions only', async () => {
    writePidFile(101, 'live-session');
    writePidFile(102, 'crashed-session');

    expect(await liveSessionIdsFrom([configDir], claudeAt([101]))()).toEqual(
      new Set(['live-session']),
    );
  });

  it('refuses with a validation error when a pid file is unreadable, even beside a live one', async () => {
    writePidFile(101, 'live-session');
    writeFileSync(path.join(configDir, 'sessions', 'bad.json'), '{not json');
    const probe = liveSessionIdsFrom([configDir], claudeAt([101]));

    await expect(probe()).rejects.toThrow(ValidationError);
    await expect(probe()).rejects.toThrow(/bad\.json is not valid JSON\. Nothing was recovered/);
  });

  it('refuses when the sessions directory cannot be listed', async () => {
    const notADir = path.join(configDir, 'file-config');
    mkdirSync(notADir);
    writeFileSync(path.join(notADir, 'sessions'), 'not a directory');

    await expect(liveSessionIdsFrom([notADir], claudeAt([]))()).rejects.toThrow(
      /could not be listed/,
    );
  });
});
