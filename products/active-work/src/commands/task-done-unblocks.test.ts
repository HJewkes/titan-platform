import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import taskDone from './task-done.js';
import type { CommandContext } from '../registry/index.js';
import { TaskSchema } from '../schemas/task.js';
import { asTask } from '../test-support/as-task.js';
import { withTempActiveRoot, writeAgentVisibleBrief } from '../test-support/test-helpers.js';
import { writeCharter } from '../test-support/visibility.js';

const HIDDEN = 'private-plans';

function ctx(activeRoot: string, extra: Partial<CommandContext> = {}): CommandContext {
  return { activeRoot, warnings: [], format: 'json', caller: 'owner', ...extra };
}

const REGISTRY = `kind: [epic]
status:
  - { id: open, closed: false, dispatchable: true }
  - { id: icebox, closed: false, dispatchable: false }
  - { id: done, closed: true, dispatchable: false }
  - { id: wont-do, closed: true, dispatchable: false }
cos: [standard]
area: []
`;

function writeRegistry(root: string): void {
  mkdirSync(path.join(root, 'titan-platform'), { recursive: true });
  writeFileSync(path.join(root, 'titan-platform', 'categories.yml'), REGISTRY, 'utf8');
}

function writeTask(root: string, slug: string, id: string, extra = '', status = 'open'): void {
  const dir = path.join(root, slug, 'tasks');
  mkdirSync(dir, { recursive: true });
  const body = `id: ${id}\ntitle: Task ${id}\npriority: 5\nstatus: ${status}\ncreated: 2026-05-09\nupdated: 2026-05-09\ndone_at: null\n${extra}`;
  writeFileSync(path.join(dir, `${id}.yml`), body, 'utf8');
}

function dep(...ids: string[]): string {
  return `dep:\n${ids.map((id) => `  - ${id}\n`).join('')}`;
}

describe('task.done reports what it unblocks', () => {
  it('names a dependent whose only open dep was the completed task', async () => {
    await withTempActiveRoot(async (root) => {
      writeTask(root, 'sample-initiative', 'SI-3', dep('SI-1'));
      const c = ctx(root);

      await taskDone.run({ slug: 'sample-initiative', id: 'SI-1' }, c);

      expect(c.warnings).toEqual(['completing SI-1 unblocks SI-3']);
    });
  });

  it('leaves out a dependent that still has another open dep', async () => {
    await withTempActiveRoot(async (root) => {
      writeTask(root, 'sample-initiative', 'SI-4');
      writeTask(root, 'sample-initiative', 'SI-3', dep('SI-1', 'SI-4'));
      const c = ctx(root);

      await taskDone.run({ slug: 'sample-initiative', id: 'SI-1' }, c);

      expect(c.warnings).toEqual([]);
    });
  });

  it('names a dependent in a non-closed registry status and leaves out a closed one', async () => {
    await withTempActiveRoot(async (root) => {
      writeRegistry(root);
      writeTask(root, 'sample-initiative', 'SI-3', dep('SI-1'), 'icebox');
      writeTask(root, 'sample-initiative', 'SI-4', dep('SI-1'), 'wont-do');
      const c = ctx(root);

      await taskDone.run({ slug: 'sample-initiative', id: 'SI-1' }, c);

      expect(c.warnings).toEqual(['completing SI-1 unblocks SI-3']);
    });
  });

  it('names a dependent that lives in another initiative', async () => {
    await withTempActiveRoot(async (root) => {
      writeTask(root, 'other-initiative', 'OT-1', dep('SI-1'));
      const c = ctx(root);

      await taskDone.run({ slug: 'sample-initiative', id: 'SI-1' }, c);

      expect(c.warnings).toEqual(['completing SI-1 unblocks OT-1']);
    });
  });

  it('counts a dependent in an owner-only initiative for an agent caller', async () => {
    await withTempActiveRoot(async (root) => {
      writeCharter(root, [HIDDEN]);
      writeAgentVisibleBrief(root, 'sample-initiative');
      writeTask(root, 'sample-initiative', 'SI-3', dep('SI-1'));
      writeTask(root, HIDDEN, 'PV-1', dep('SI-1'));
      const c = ctx(root, { caller: 'agent' });

      await taskDone.run({ slug: 'sample-initiative', id: 'SI-1' }, c);

      const line = c.warnings.find((w) => w.startsWith('completing'));
      expect(line).toContain('SI-3');
      expect(line).not.toContain('PV-1');
      expect(line).toContain('1 hidden');
    });
  });

  it('adds no warning when nothing depends on the task', async () => {
    await withTempActiveRoot(async (root) => {
      const c = ctx(root);

      await taskDone.run({ slug: 'sample-initiative', id: 'SI-1' }, c);

      expect(c.warnings).toEqual([]);
    });
  });

  it('parses no task file that does not name the completed task', async () => {
    await withTempActiveRoot(async (root) => {
      writeTask(root, 'sample-initiative', 'SI-1');
      writeTask(root, 'sample-initiative', 'SI-3', dep('SI-1'));
      for (let n = 1; n <= 20; n += 1) writeTask(root, 'other-initiative', `OT-${n}`);
      const parse = vi.spyOn(TaskSchema, 'safeParse');
      const c = ctx(root);

      await taskDone.run({ slug: 'sample-initiative', id: 'SI-1' }, c);
      const parsed = parse.mock.calls.map(([value]) => (value as { id: string }).id);
      parse.mockRestore();

      expect(c.warnings).toEqual(['completing SI-1 unblocks SI-3']);
      expect(parsed.filter((id) => id.startsWith('OT-'))).toEqual([]);
    });
  });

  it('leaves out a dependent of a longer id that contains the completed one', async () => {
    await withTempActiveRoot(async (root) => {
      writeTask(root, 'sample-initiative', 'SI-12', '', 'done');
      writeTask(root, 'sample-initiative', 'SI-3', dep('SI-12'));
      const c = ctx(root);

      await taskDone.run({ slug: 'sample-initiative', id: 'SI-1' }, c);

      expect(c.warnings).toEqual([]);
    });
  });

  it('names a dependent whose edge is only a dep: tag', async () => {
    await withTempActiveRoot(async (root) => {
      writeTask(root, 'sample-initiative', 'SI-3', 'tags:\n  - dep:SI-1\n');
      const c = ctx(root);

      await taskDone.run({ slug: 'sample-initiative', id: 'SI-1' }, c);

      expect(c.warnings).toEqual(['completing SI-1 unblocks SI-3']);
    });
  });

  it('still returns the closed task, with a warning, when a malformed task file names it', async () => {
    await withTempActiveRoot(async (root) => {
      mkdirSync(path.join(root, 'other-initiative', 'tasks'), { recursive: true });
      writeFileSync(path.join(root, 'other-initiative', 'tasks', 'BAD-1.yml'), 'dep: [SI-1\n', 'utf8');
      const c = ctx(root);

      const result = await taskDone
        .run({ slug: 'sample-initiative', id: 'SI-1' }, c)
        .catch((error: unknown) => error);

      expect(result).not.toBeInstanceOf(Error);
      expect(asTask(result)).toMatchObject({ id: 'SI-1', status: 'done' });
      expect(c.warnings).toEqual([expect.stringContaining('could not list what SI-1 unblocks')]);
    });
  });

  it('appends the dependents to the quiet human line and keeps the task result shape', async () => {
    await withTempActiveRoot(async (root) => {
      writeTask(root, 'sample-initiative', 'SI-3', dep('SI-1'));

      const line = await taskDone.run(
        { slug: 'sample-initiative', id: 'SI-1', quiet: true },
        ctx(root, { format: 'human' }),
      );
      const json = await taskDone.run({ slug: 'sample-initiative', id: 'SI-3' }, ctx(root));

      expect(line).toMatch(/^SI-1 done \d{4}-\d{2}-\d{2} \(unblocks SI-3\)\n$/);
      expect(asTask(json).id).toBe('SI-3');
    });
  });
});
