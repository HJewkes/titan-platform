import { promises as fs, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runDoctor } from './doctor/index.js';
import { visibilityFor } from './sessions/visibility.js';
import { writeCharter } from './test-support/visibility.js';

const AGENT_VISIBLE = 'visibility: agent-visible\n';

describe('runDoctor lint check', () => {
  let base: string;
  let activeRoot: string;

  beforeEach(async () => {
    base = mkdtempSync(path.join(tmpdir(), 'aw-doctor-lint-'));
    activeRoot = path.join(base, 'active');
    await fs.mkdir(activeRoot, { recursive: true });
    await fs.writeFile(path.join(activeRoot, '.schema-version'), '1\n', 'utf8');
    writeCharter(activeRoot);
  });

  afterEach(() => rmSync(base, { recursive: true, force: true }));

  async function write(relative: string, lines: string[]): Promise<void> {
    const file = path.join(activeRoot, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, [...lines, ''].join('\n'), 'utf8');
  }

  async function initiative(slug: string, visibility = AGENT_VISIBLE): Promise<void> {
    await write(`${slug}/brief.md`, [
      `---\nschema_version: 5\ntitle: ${slug}\nupdated: 2026-09-01`,
      `state: backburner\ntask_prefix: XX\n${visibility}---\n\nBody.`,
    ]);
  }

  async function task(slug: string, id: string, fields: string[] = []): Promise<void> {
    await write(`${slug}/tasks/${id}.yml`, [
      `id: ${id}\ntitle: t\npriority: 1\nstatus: open`,
      'created: 2026-05-09\nupdated: 2026-05-10\ndone_at: null',
      ...fields,
    ]);
  }

  async function lintCheck(caller: 'owner' | 'agent') {
    const report = await runDoctor({
      activeRoot,
      homeDir: path.join(base, 'home'),
      nodeVersion: 'v24.4.0',
      probeDaemon: async () => ({ running: false, healthy: false }),
      supervisorActive: async () => null,
      shown: await visibilityFor({ activeRoot, caller, warnings: [] }),
    });
    return report.checks.find((c) => c.name === 'lint');
  }

  /** XX-1 is filed twice: once where agents may look and once where they may not. */
  async function seedDuplicate(): Promise<void> {
    await initiative('orchard-notes');
    await initiative('pottery-club');
    await initiative('lantern-works', '');
    await task('orchard-notes', 'OR-1', ['dep: [XX-1]']);
    await task('pottery-club', 'XX-1');
    await task('lantern-works', 'XX-1', ['dep: [ZZ-9]']);
  }

  it('warns with a lint finding', async () => {
    await initiative('orchard-notes');
    await task('orchard-notes', 'OR-1', ['dep: [ZZ-9]']);

    const check = await lintCheck('owner');

    expect(check?.status).toBe('warn');
    expect(check?.detail).toContain(
      'orchard-notes/tasks/OR-1.yml task OR-1 dep ZZ-9 is not a known task id',
    );
  });

  it('reports ok when no lint finds anything', async () => {
    await initiative('orchard-notes');

    const check = await lintCheck('owner');

    expect(check?.status).toBe('ok');
  });

  it('counts a withheld home of a duplicate id for an agent, without naming it', async () => {
    await seedDuplicate();

    const check = await lintCheck('agent');

    expect(check?.status).toBe('warn');
    expect(check?.detail).toContain(
      'filed in more than one initiative: pottery-club and 1 hidden initiative',
    );
    expect(check?.detail).not.toContain('lantern-works');
  });

  it('counts every home for an agent when all of them are withheld', async () => {
    await initiative('orchard-notes');
    await initiative('lantern-works', '');
    await initiative('cellar-ledger', '');
    await task('orchard-notes', 'OR-1', ['dep: [XX-1]']);
    await task('lantern-works', 'XX-1');
    await task('cellar-ledger', 'XX-1');

    const check = await lintCheck('agent');

    expect(check?.status).toBe('warn');
    expect(check?.detail).toMatch(/filed in more than one initiative: 2 hidden initiatives$/);
  });

  it('names every home of a duplicate id for the owner', async () => {
    await seedDuplicate();

    const check = await lintCheck('owner');

    expect(check?.status).toBe('warn');
    expect(check?.detail).toContain(
      'filed in more than one initiative: lantern-works, pottery-club',
    );
    expect(check?.detail).toContain('lantern-works/tasks/XX-1.yml');
  });

  /** A dep cycle that leaves the visible initiative and returns through a withheld one. */
  async function seedCycle(): Promise<void> {
    await initiative('orchard-notes');
    await initiative('lantern-works', '');
    await task('orchard-notes', 'OR-1', ['dep: [XX-1]']);
    await task('lantern-works', 'XX-1', ['dep: [XX-7]']);
    await task('lantern-works', 'XX-7', ['dep: [OR-1]']);
  }

  it('counts the withheld ids of a cycle for an agent, without naming them', async () => {
    await seedCycle();

    const check = await lintCheck('agent');

    expect(check?.detail).toMatch(/is in a dep cycle: OR-1 -> XX-1 -> 1 hidden task -> OR-1$/);
    expect(check?.detail).not.toContain('XX-7');
  });

  it('names every id of a cycle for the owner', async () => {
    await seedCycle();

    const check = await lintCheck('owner');

    expect(check?.detail).toContain('is in a dep cycle: OR-1 -> XX-1 -> XX-7 -> OR-1');
  });

  it('counts an id whose edges may come from a withheld copy', async () => {
    await initiative('orchard-notes');
    await initiative('tin-workshop', '');
    await task('orchard-notes', 'OR-1', ['dep: [XX-1]']);
    await task('orchard-notes', 'XX-1', ['dep: [XX-2]']);
    await task('orchard-notes', 'XX-2');
    await task('tin-workshop', 'XX-2', ['dep: [XX-7]']);
    await task('tin-workshop', 'XX-7', ['dep: [OR-1]']);

    const check = await lintCheck('agent');

    expect(check?.detail).toContain('is in a dep cycle: OR-1 -> XX-1 -> 2 hidden tasks -> OR-1');
    expect(check?.detail).not.toContain('XX-7');
  });

  it('keeps the other findings when one initiative cannot be linted', async () => {
    await initiative('orchard-notes');
    await task('orchard-notes', 'OR-1', ['dep: [ZZ-9]']);
    await write('pottery-club/brief.md', ['---\ntitle: [unclosed\n---\n\nBody.']);

    const check = await lintCheck('owner');

    expect(check?.status).toBe('warn');
    expect(check?.detail).toContain('task OR-1 dep ZZ-9');
    expect(check?.detail).toContain('pottery-club could not be linted');
  });

  it('names no path when a withheld initiative stops the lint', async () => {
    await initiative('lantern-works', '');
    // A file where the archive directory belongs makes the index read fail with the path in it.
    await write('lantern-works/tasks/archive', ['not a directory']);

    const check = await lintCheck('agent');

    expect(check?.status).toBe('warn');
    expect(check?.detail).toBe('the lint could not run (ENOTDIR)');
  });
});
