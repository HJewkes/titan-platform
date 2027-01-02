import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Task } from '@titan-design/pm';
import { assert, describe, expect, it } from 'vitest';
import { buildEdgeIndex } from '../tasks/edge-index.js';
import { withEmptyActiveRoot } from '../test-support/test-helpers.js';
import { ownerShown } from '../test-support/visibility.js';
import { lintEdges, loadTaskIndex, type TaskIndex } from './edges.js';

interface Spec {
  id: string;
  fields?: string[];
  archived?: boolean;
}

async function writeTask(root: string, slug: string, spec: Spec): Promise<void> {
  const dir = path.join(root, slug, 'tasks', ...(spec.archived ? ['archive'] : []));
  await fs.mkdir(dir, { recursive: true });
  const lines = [
    `id: ${spec.id}`,
    'title: t',
    'priority: 1',
    'status: open',
    'created: 2026-05-09',
    'updated: 2026-05-10',
    'done_at: null',
    ...(spec.fields ?? []),
    '',
  ];
  await fs.writeFile(path.join(dir, `${spec.id}.yml`), lines.join('\n'), 'utf8');
}

async function lintBoth(
  root: string,
  specs: Record<string, Spec[]>,
): Promise<Record<string, string[]>> {
  for (const [slug, list] of Object.entries(specs)) {
    for (const spec of list) await writeTask(root, slug, spec);
  }
  const slugs = Object.keys(specs);
  const index = await loadTaskIndex(root, slugs);
  const shown = await ownerShown(root);
  return Object.fromEntries(slugs.map((s) => [s, lintEdges(s, index, shown).map((f) => f.message)]));
}

function memoryIndex(slugCount: number, perSlug: number): TaskIndex {
  const tasks = Array.from({ length: slugCount * perSlug }, (_, n) => {
    const slug = `s${Math.floor(n / perSlug)}`;
    const task: Task = {
      id: `AA-${n}`,
      title: 't',
      priority: 1,
      status: 'open',
      created: '2026-05-09',
      updated: '2026-05-10',
      done_at: null,
      // Chains of ten, so each task has dep edges to walk.
      dep: n % perSlug === 0 ? [] : [`AA-${n - 1}`],
    };
    return { slug, task };
  });
  const bySlug = new Map<string, Task[]>();
  for (const { slug, task } of tasks) bySlug.set(slug, [...(bySlug.get(slug) ?? []), task]);
  return buildEdgeIndex(bySlug);
}

async function writeUnparseable(root: string, rel: string): Promise<void> {
  const file = path.join(root, rel);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, 'id: [unclosed\n', 'utf8');
}

describe('lintEdges', () => {
  it('reports a two-initiative dep cycle once, naming its ids in order', async () => {
    await withEmptyActiveRoot(async (root) => {
      const out = await lintBoth(root, {
        alpha: [{ id: 'AA-1', fields: ['dep: [BB-1]'] }],
        beta: [{ id: 'BB-1', fields: ['dep: [AA-1]'] }],
      });
      const all = Object.values(out).flat();
      expect(all).toHaveLength(1);
      expect(all[0]).toContain('AA-1 -> BB-1 -> AA-1');
    });
  });

  it('reports an unknown dep id', async () => {
    await withEmptyActiveRoot(async (root) => {
      const out = await lintBoth(root, { alpha: [{ id: 'AA-1', fields: ['dep: [ZZ-9]'] }] });
      expect(out.alpha).toHaveLength(1);
      expect(out.alpha?.[0]).toContain('ZZ-9');
    });
  });

  it('reports an unknown dep that is only a tag', async () => {
    await withEmptyActiveRoot(async (root) => {
      const out = await lintBoth(root, {
        alpha: [{ id: 'AA-1', fields: ['tags: ["dep:ZZ-9"]'] }],
      });
      expect(out.alpha).toHaveLength(1);
      expect(out.alpha?.[0]).toContain('ZZ-9');
    });
  });

  it('reports an unknown parent id', async () => {
    await withEmptyActiveRoot(async (root) => {
      const out = await lintBoth(root, { alpha: [{ id: 'AA-1', fields: ['parent: ZZ-9'] }] });
      expect(out.alpha?.[0]).toContain('parent ZZ-9');
    });
  });

  it('does not report a dep on an archived task in another initiative', async () => {
    await withEmptyActiveRoot(async (root) => {
      const out = await lintBoth(root, {
        alpha: [{ id: 'AA-1', fields: ['dep: [BB-1]'] }],
        beta: [{ id: 'BB-1', archived: true }],
      });
      expect(out.alpha).toEqual([]);
    });
  });

  it('reports a ref to an id filed in two initiatives, naming both', async () => {
    await withEmptyActiveRoot(async (root) => {
      const out = await lintBoth(root, {
        alpha: [{ id: 'AA-1', fields: ['dep: [XX-1]'] }],
        beta: [{ id: 'XX-1' }],
        gamma: [{ id: 'XX-1' }],
      });
      expect(out.alpha).toEqual([
        'task AA-1 dep XX-1 is filed in more than one initiative: beta, gamma',
      ]);
    });
  });

  it('checks each copy of a duplicate id against its own edges', async () => {
    await withEmptyActiveRoot(async (root) => {
      const out = await lintBoth(root, {
        alpha: [{ id: 'AA-5', fields: ['dep: [ZZ-9]'] }],
        beta: [{ id: 'AA-5' }],
      });
      expect(out).toEqual({ alpha: ['task AA-5 dep ZZ-9 is not a known task id'], beta: [] });
    });
  });

  it('resolves a dep on a malformed archived file by its file name', async () => {
    await withEmptyActiveRoot(async (root) => {
      await writeUnparseable(root, 'beta/tasks/archive/BB-1.yml');
      const out = await lintBoth(root, {
        alpha: [{ id: 'AA-1', fields: ['dep: [BB-1]'] }],
        beta: [],
      });
      expect(out.alpha).toEqual([]);
    });
  });

  it('skips a malformed live file and still lints the rest', async () => {
    await withEmptyActiveRoot(async (root) => {
      await writeUnparseable(root, 'alpha/tasks/AA-2.yml');
      const out = await lintBoth(root, { alpha: [{ id: 'AA-1', fields: ['dep: [ZZ-9]'] }] });
      expect(out.alpha).toEqual(['task AA-1 dep ZZ-9 is not a known task id']);
    });
  });

  it('reads tasks and archived names under the root it is given', async () => {
    await withEmptyActiveRoot(async (root) => {
      const given = path.join(root, '.given');
      await writeTask(given, 'alpha', { id: 'AA-1', fields: ['dep: [BB-1, ZZ-9]'] });
      await writeTask(given, 'beta', { id: 'BB-1', archived: true });

      const index = await loadTaskIndex(given, ['alpha', 'beta']);

      const shown = await ownerShown(given);

      expect(lintEdges('alpha', index, shown).map((f) => f.message)).toEqual([
        'task AA-1 dep ZZ-9 is not a known task id',
      ]);
    });
  });

  it('returns nothing for a clean graph', async () => {
    await withEmptyActiveRoot(async (root) => {
      const out = await lintBoth(root, {
        alpha: [{ id: 'AA-1' }, { id: 'AA-2', fields: ['parent: AA-1', 'dep: [BB-1]'] }],
        beta: [{ id: 'BB-1' }],
      });
      expect(Object.values(out).flat()).toEqual([]);
    });
  });

  it('reports overlapping dep cycles once, through their smallest id', async () => {
    await withEmptyActiveRoot(async (root) => {
      const out = await lintBoth(root, {
        alpha: [
          { id: 'AA-1', fields: ['dep: [AA-2]'] },
          { id: 'AA-2', fields: ['dep: [AA-3, AA-1]'] },
          { id: 'AA-3', fields: ['dep: [AA-2]'] },
        ],
      });
      expect(out.alpha).toEqual(['task AA-1 is in a dep cycle: AA-1 -> AA-2 -> AA-1']);
    });
  });

  it('reports a task that depends on itself', async () => {
    await withEmptyActiveRoot(async (root) => {
      const out = await lintBoth(root, { alpha: [{ id: 'AA-1', fields: ['dep: [AA-1]'] }] });
      expect(out.alpha).toEqual(['task AA-1 is in a dep cycle: AA-1 -> AA-1']);
    });
  });

  it('reports a parent cycle before a dep cycle on the same task', async () => {
    await withEmptyActiveRoot(async (root) => {
      const out = await lintBoth(root, {
        alpha: [
          { id: 'AA-1', fields: ['parent: AA-2', 'dep: [AA-2]'] },
          { id: 'AA-2', fields: ['parent: AA-1', 'dep: [AA-1]'] },
        ],
      });
      expect(out.alpha).toEqual([
        'task AA-1 is in a parent cycle: AA-1 -> AA-2 -> AA-1',
        'task AA-1 is in a dep cycle: AA-1 -> AA-2 -> AA-1',
      ]);
    });
  });

  it('reports one cycle for a 5000-task dep ring', async () => {
    const index = memoryIndex(1, 5000);
    const [first] = index.entries;
    assert.isDefined(first);
    first.task.dep = ['AA-4999'];

    const findings = lintEdges('s0', index, await ownerShown(''));

    expect(findings).toHaveLength(1);
    expect(findings[0]?.message).toContain('AA-0 -> AA-4999 -> AA-4998');
  });

  // Counted reads, not a clock: one graph build per index reads each task's `dep` field once.
  it('reads the edges of 5000 tasks once across 500 initiatives', { timeout: 120_000 }, async () => {
    const index = memoryIndex(500, 10);
    const slugs = [...new Set(index.entries.map((entry) => entry.slug))];
    let reads = 0;
    for (const { task } of index.entries) {
      const dep = task.dep;
      Object.defineProperty(task, 'dep', { get: () => (reads++, dep) });
    }

    const shown = await ownerShown('');

    const findings = slugs.flatMap((slug) => lintEdges(slug, index, shown));

    expect(reads).toBe(5000);
    expect(findings).toEqual([]);
  });
});
