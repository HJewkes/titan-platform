import { promises as fs, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runDoctor } from './doctor/index.js';
import { charterPath, loadHumanOnlyInitiatives } from './sessions/charter.js';
import { ownerShown, writeCharter } from './test-support/visibility.js';

vi.mock('./sessions/charter.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sessions/charter.js')>();
  return { ...actual, loadHumanOnlyInitiatives: vi.fn(actual.loadHumanOnlyInitiatives) };
});

describe('runDoctor charter check', () => {
  let base: string;
  let activeRoot: string;

  beforeEach(async () => {
    base = mkdtempSync(path.join(tmpdir(), 'aw-doctor-charter-'));
    activeRoot = path.join(base, 'active');
    await fs.mkdir(path.join(activeRoot, 'garden-plan'), { recursive: true });
    await fs.writeFile(path.join(activeRoot, '.schema-version'), '1\n', 'utf8');
  });

  afterEach(() => rmSync(base, { recursive: true, force: true }));

  async function doctor() {
    return runDoctor({
      activeRoot,
      homeDir: path.join(base, 'home'),
      nodeVersion: 'v24.4.0',
      probeDaemon: async () => ({ running: false, healthy: false }),
      supervisorActive: async () => null,
      shown: await ownerShown(activeRoot),
    });
  }

  async function charterCheck() {
    return (await doctor()).checks.find((c) => c.name === 'charter');
  }

  async function writeCharterText(text: string): Promise<void> {
    await fs.mkdir(path.dirname(charterPath(activeRoot)), { recursive: true });
    await fs.writeFile(charterPath(activeRoot), text, 'utf8');
  }

  it('warns that every initiative is withheld when the charter is missing', async () => {
    const report = await doctor();

    const check = report.checks.find((c) => c.name === 'charter');
    expect(check?.status).toBe('warn');
    expect(check?.detail).toContain('missing file');
    expect(check?.detail).toContain('every initiative is withheld from agents');
    expect(report.ok).toBe(true);
  });

  it('warns when the charter lacks the human-only list', async () => {
    await writeCharterText('---\ntitle: charter\n---\nbody\n');

    const check = await charterCheck();

    expect(check?.status).toBe('warn');
    expect(check?.detail).toContain('missing key human_only_initiatives');
  });

  it('names no initiative in the warning', async () => {
    const check = await charterCheck();

    expect(check?.status).toBe('warn');
    expect(check?.detail).not.toContain('garden-plan');
    expect(check?.detail).not.toContain('claude-channels');
  });

  it('reports ok when the charter is readable', async () => {
    writeCharter(activeRoot, ['garden-plan']);

    const check = await charterCheck();

    expect(check?.status).toBe('ok');
    expect(check?.detail).not.toContain('garden-plan');
  });

  it('rethrows an error that is not an unreadable charter', async () => {
    const fault = new Error('unexpected fault');
    vi.mocked(loadHumanOnlyInitiatives).mockRejectedValueOnce(fault);

    const outcome = await doctor().catch((err: unknown) => err);

    expect(outcome).toBe(fault);
  });
});
