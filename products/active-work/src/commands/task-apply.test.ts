import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { invokeCommand } from '@titan-design/registry';
import { createTaskApply } from './task-apply.js';
import './index.js';
import { withTempActiveRoot } from '../test-support/test-helpers.js';
import { today } from '../utils/today.js';
import type { CommandContext } from '../registry/index.js';
import { TaskSchema, type Task } from '../schemas/task.js';
import { withFileLock } from '../utils/fs-atomic.js';
import { writeYaml } from '../utils/yaml-io.js';
import type { TaskApplyIo } from './_task-apply-run.js';

const lockTargets: string[] = [];
const writtenFiles: string[] = [];

const spyIo: TaskApplyIo = {
  withFileLock: (target, fn) => {
    lockTargets.push(target);
    return withFileLock(target, fn);
  },
  writeYaml: (...args) => {
    writtenFiles.push(args[0]);
    return writeYaml(...args);
  },
};
const spiedTaskApply = createTaskApply(spyIo);

const SLUG = 'sample-initiative';
const OTHER = 'other-initiative';

const ResultSchema = z.object({
  slug: z.string(),
  id: z.string(),
  result: z.string(),
  changes: z.array(z.string()),
  error: z.string().optional(),
});
const SummarySchema = z.object({
  counts: z.record(z.enum(['applied', 'unchanged', 'missing', 'failed']), z.number()),
  results: z.array(ResultSchema),
});
type Summary = z.infer<typeof SummarySchema>;

function ctx(activeRoot: string): CommandContext {
  return { activeRoot, warnings: [], format: 'json', cwd: activeRoot };
}

function taskFile(root: string, id: string, slug = SLUG): string {
  return path.join(root, slug, 'tasks', `${id}.yml`);
}

async function seedTask(
  root: string,
  id: string,
  slug = SLUG,
  extra: Partial<Task> = {},
): Promise<string> {
  const task = {
    id,
    title: 'Synthetic task',
    priority: 3,
    status: 'open',
    tags: ['alpha'],
    notes: 'First line\n',
    created: '2026-01-02',
    updated: '2026-01-03',
    done_at: null,
    ...extra,
  };
  await fs.mkdir(path.dirname(taskFile(root, id, slug)), { recursive: true });
  await fs.writeFile(taskFile(root, id, slug), YAML.stringify(task));
  return fs.readFile(taskFile(root, id, slug), 'utf8');
}

async function readTask(root: string, id: string, slug = SLUG): Promise<Task> {
  return TaskSchema.parse(YAML.parse(await fs.readFile(taskFile(root, id, slug), 'utf8')));
}

async function writePlan(root: string, lines: unknown[]): Promise<string> {
  const file = path.join(root, 'plan.jsonl');
  await fs.writeFile(file, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
  return file;
}

async function apply(root: string, plan: string, flags: Record<string, unknown> = {}) {
  return invokeCommand(spiedTaskApply, { plan, ...flags }, ctx(root));
}

function summaryOf(envelope: { ok: boolean }): Summary {
  return SummarySchema.parse(z.object({ ok: z.literal(true), data: z.unknown() }).parse(envelope).data);
}

const FULL_LINE = {
  slug: SLUG,
  id: 'SI-1',
  note: 'extra keys are ignored',
  ops: [{ add_tag: 'spine:M1' }, { append: 'Sweep line' }, { done: true }],
};

describe('task.apply', () => {
  it('applies add_tag, append and done to one task in a single write', async () => {
    await withTempActiveRoot(async (root) => {
      await seedTask(root, 'SI-1');
      const plan = await writePlan(root, [FULL_LINE]);
      writtenFiles.length = 0;

      const out = await apply(root, plan);

      expect(writtenFiles).toEqual([taskFile(root, 'SI-1')]);
      const task = await readTask(root, 'SI-1');
      expect(task.tags).toEqual(['alpha', 'spine:M1']);
      expect(task.notes).toBe('First line\nSweep line\n');
      expect(task).toMatchObject({ status: 'done', updated: today() });
      expect(task.done_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(summaryOf(out.envelope).counts).toEqual({
        applied: 1,
        unchanged: 0,
        missing: 0,
        failed: 0,
      });
    });
  });

  it('leaves the file byte-identical on a second run and reports it unchanged', async () => {
    await withTempActiveRoot(async (root) => {
      await seedTask(root, 'SI-1');
      const plan = await writePlan(root, [FULL_LINE]);
      await apply(root, plan);
      const afterFirst = await fs.readFile(taskFile(root, 'SI-1'), 'utf8');
      writtenFiles.length = 0;

      const out = await apply(root, plan);

      expect(writtenFiles).toEqual([]);
      expect(await fs.readFile(taskFile(root, 'SI-1'), 'utf8')).toBe(afterFirst);
      expect(summaryOf(out.envelope).results).toEqual([
        { slug: SLUG, id: 'SI-1', result: 'unchanged', changes: [] },
      ]);
    });
  });

  it('reports a missing task and still applies the rest of the plan', async () => {
    await withTempActiveRoot(async (root) => {
      await seedTask(root, 'SI-1');
      const plan = await writePlan(root, [
        { slug: SLUG, id: 'SI-404', ops: [{ done: true }] },
        { slug: SLUG, id: 'SI-1', ops: [{ add_tag: 'beta' }] },
      ]);

      const out = await apply(root, plan);

      expect(out.exitCode).toBe(0);
      expect(summaryOf(out.envelope).results.map((r) => r.result)).toEqual(['missing', 'applied']);
      expect((await readTask(root, 'SI-1')).tags).toEqual(['alpha', 'beta']);
    });
  });

  it('fails a line with an unknown op, exits non-zero and applies the other lines', async () => {
    await withTempActiveRoot(async (root) => {
      await seedTask(root, 'SI-1');
      await seedTask(root, 'SI-2');
      const plan = await writePlan(root, [
        { slug: SLUG, id: 'SI-1', ops: [{ frobnicate: 'x' }] },
        { slug: SLUG, id: 'SI-2', ops: [{ append: 'Kept line' }] },
      ]);
      const report = path.join(root, 'report.jsonl');

      const out = await apply(root, plan, { report });

      expect(out.exitCode).not.toBe(0);
      const lines = (await fs.readFile(report, 'utf8'))
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      expect(lines[0]).toMatchObject({
        id: 'SI-1',
        result: 'failed',
        error: expect.stringMatching(/^Unknown op: frobnicate \(valid: add_tag, .*set_due\)$/),
      });
      expect(lines[1]).toMatchObject({ id: 'SI-2', result: 'applied' });
      expect((await readTask(root, 'SI-2')).notes).toBe('First line\nKept line\n');
    });
  });

  it('writes no task file on --dry-run but still reports what would change', async () => {
    await withTempActiveRoot(async (root) => {
      const before = await seedTask(root, 'SI-1');
      const plan = await writePlan(root, [FULL_LINE]);

      const out = await apply(root, plan, { dry_run: true });

      expect(await fs.readFile(taskFile(root, 'SI-1'), 'utf8')).toBe(before);
      expect(summaryOf(out.envelope).counts.applied).toBe(1);
    });
  });

  it('takes one lock per slug and applies both initiatives in one plan', async () => {
    await withTempActiveRoot(async (root) => {
      await seedTask(root, 'SI-1');
      await seedTask(root, 'OI-1', OTHER);
      const plan = await writePlan(root, [
        { slug: SLUG, id: 'SI-1', ops: [{ add_tag: 'beta' }] },
        { slug: OTHER, id: 'OI-1', ops: [{ add_tag: 'beta' }] },
      ]);
      lockTargets.length = 0;

      await apply(root, plan);

      expect(lockTargets).toEqual([
        path.join(root, SLUG, '.lock'),
        path.join(root, OTHER, '.lock'),
      ]);
      expect((await readTask(root, 'SI-1')).tags).toEqual(['alpha', 'beta']);
      expect((await readTask(root, 'OI-1', OTHER)).tags).toEqual(['alpha', 'beta']);
    });
  });

  describe('edge ops', () => {
    const edgeLine = (id: string, op: 'set_parent' | 'add_dep', ref: string, slug = SLUG) => ({
      slug,
      id,
      ops: [{ [op]: ref }],
    });

    async function applyReported(root: string, plan: string, flags: Record<string, unknown> = {}) {
      const report = path.join(root, 'report.jsonl');
      const out = await apply(root, plan, { report, ...flags });
      const text = await fs.readFile(report, 'utf8');
      const results = text
        .trim()
        .split('\n')
        .map((l) => ResultSchema.parse(JSON.parse(l)));
      return { exitCode: out.exitCode, results };
    }

    it('writes set_parent and add_dep as fields and is unchanged on a re-run', async () => {
      await withTempActiveRoot(async (root) => {
        for (const id of ['SI-1', 'SI-2', 'SI-3']) await seedTask(root, id);
        const plan = await writePlan(root, [
          edgeLine('SI-2', 'set_parent', 'SI-1'),
          edgeLine('SI-2', 'add_dep', 'SI-3'),
        ]);

        const first = await apply(root, plan);
        const second = await apply(root, plan);

        expect(await readTask(root, 'SI-2')).toMatchObject({ parent: 'SI-1', dep: ['SI-3'] });
        expect(summaryOf(first.envelope).results.map((r) => r.changes)).toEqual([
          ['set_parent: SI-1'],
          ['add_dep: SI-3'],
        ]);
        expect(summaryOf(second.envelope).counts.unchanged).toBe(2);
      });
    });

    it('writes the dep field for a dep a tag already names, carrying the other tag deps', async () => {
      await withTempActiveRoot(async (root) => {
        for (const id of ['SI-1', 'SI-2']) await seedTask(root, id);
        await seedTask(root, 'SI-3', SLUG, { tags: ['dep:SI-1', 'dep:SI-2'] });
        const plan = await writePlan(root, [edgeLine('SI-3', 'add_dep', 'SI-1')]);

        await apply(root, plan);

        const task = await readTask(root, 'SI-3');
        expect(task.dep).toEqual(['SI-1', 'SI-2']);
        expect(task.tags).toEqual(['dep:SI-1', 'dep:SI-2']);
      });
    });

    it('carries over only tag deps that resolve: known, filed once, not the task itself', async () => {
      await withTempActiveRoot(async (root) => {
        await seedTask(root, 'SI-1');
        await seedTask(root, 'DU-1');
        await seedTask(root, 'DU-1', OTHER);
        await seedTask(root, 'SI-3', SLUG, {
          tags: ['dep:SI-1', 'dep:SI-404', 'dep:DU-1', 'dep:SI-3'],
        });
        const plan = await writePlan(root, [edgeLine('SI-3', 'add_dep', 'SI-1')]);

        await apply(root, plan);

        expect((await readTask(root, 'SI-3')).dep).toEqual(['SI-1']);
      });
    });

    it('fails only the lines the edge check refuses and applies the rest', async () => {
      await withTempActiveRoot(async (root) => {
        for (const id of ['SI-1', 'SI-2', 'SI-3']) await seedTask(root, id);
        await seedTask(root, 'OI-1', OTHER);
        const plan = await writePlan(root, [
          edgeLine('SI-1', 'add_dep', 'SI-2'),
          edgeLine('SI-2', 'add_dep', 'SI-1'),
          edgeLine('SI-3', 'add_dep', 'SI-404'),
          edgeLine('SI-3', 'set_parent', 'OI-1'),
          edgeLine('SI-3', 'set_parent', 'SI-1'),
        ]);

        const { exitCode, results } = await applyReported(root, plan);

        expect(exitCode).not.toBe(0);
        expect(results.map((r) => r.result)).toEqual([
          'applied',
          'failed',
          'failed',
          'failed',
          'applied',
        ]);
        expect(results.at(1)?.error).toContain('dep cycle');
        expect(results.at(2)?.error).toContain('SI-404 is not a known task id');
        expect(results.at(3)?.error).toContain(`parent OI-1 is in ${OTHER}`);
        expect((await readTask(root, 'SI-2')).dep).toBeUndefined();
        expect(await readTask(root, 'SI-3')).toMatchObject({ parent: 'SI-1' });
        expect((await readTask(root, 'SI-3')).dep).toBeUndefined();
      });
    });

    it('sees an earlier line on --dry-run, so a cycle across two lines still fails', async () => {
      await withTempActiveRoot(async (root) => {
        const before = await seedTask(root, 'SI-1');
        await seedTask(root, 'SI-2');
        const plan = await writePlan(root, [
          edgeLine('SI-1', 'set_parent', 'SI-2'),
          edgeLine('SI-2', 'set_parent', 'SI-1'),
        ]);

        const { results } = await applyReported(root, plan, { dry_run: true });

        expect(results.map((r) => r.result)).toEqual(['applied', 'failed']);
        expect(await fs.readFile(taskFile(root, 'SI-1'), 'utf8')).toBe(before);
      });
    });

    it('fails a line whose edge op does not name a task id', async () => {
      await withTempActiveRoot(async (root) => {
        await seedTask(root, 'SI-1');
        const plan = await writePlan(root, [edgeLine('SI-1', 'set_parent', 'not an id')]);

        const { results } = await applyReported(root, plan);

        expect(results[0]).toMatchObject({
          result: 'failed',
          error: 'set_parent needs a task id: "not an id"',
        });
      });
    });
  });
});

describe('task.apply draft promotion', () => {
  const GOOD = 'the gate refuses short entries and the tests prove it';
  const REMOVE_DRAFT = [{ slug: SLUG, id: 'SI-1', ops: [{ remove_tag: 'draft' }] }];
  const agent = (root: string): CommandContext => ({ ...ctx(root), caller: 'agent' });

  it('an agent removing draft from a draft with no done_when fails that line and the tag stays', async () => {
    await withTempActiveRoot(async (root) => {
      await seedTask(root, 'SI-1', SLUG, { tags: ['draft'] });
      await seedTask(root, 'SI-2');
      const plan = await writePlan(root, [...REMOVE_DRAFT, { slug: SLUG, id: 'SI-2', ops: [{ add_tag: 'x' }] }]);
      const report = path.join(root, 'report.jsonl');
      const out = await invokeCommand(spiedTaskApply, { plan, report }, agent(root));
      expect(out.exitCode).not.toBe(0);
      const lines = (await fs.readFile(report, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
      expect(lines[0]).toMatchObject({ id: 'SI-1', result: 'failed' });
      expect(lines[0].error).toContain('cannot leave draft');
      expect(lines[1]).toMatchObject({ id: 'SI-2', result: 'applied' });
      expect((await readTask(root, 'SI-1')).tags).toContain('draft');
    });
  });

  it('an agent removing draft from a draft with a usable done_when is applied', async () => {
    await withTempActiveRoot(async (root) => {
      await seedTask(root, 'SI-1', SLUG, { tags: ['draft'], done_when: GOOD });
      const plan = await writePlan(root, REMOVE_DRAFT);
      const out = summaryOf((await invokeCommand(spiedTaskApply, { plan }, agent(root))).envelope);
      expect(out.counts.applied).toBe(1);
      expect((await readTask(root, 'SI-1')).tags).not.toContain('draft');
    });
  });

  it('a human removing draft from a draft with no done_when is applied', async () => {
    await withTempActiveRoot(async (root) => {
      await seedTask(root, 'SI-1', SLUG, { tags: ['draft'] });
      const plan = await writePlan(root, REMOVE_DRAFT);
      expect(summaryOf((await apply(root, plan)).envelope).counts.applied).toBe(1);
    });
  });
});

const REGISTRY = {
  kind: ['epic', 'feature', 'bug'],
  status: [
    { id: 'open', closed: false, dispatchable: true },
    { id: 'done', closed: true, dispatchable: false },
    { id: 'wont-do', closed: true, dispatchable: false },
    { id: 'icebox', closed: false, dispatchable: false },
  ],
  cos: ['standard', 'fixed'],
  area: [{ id: 'store', tier: 0, path: 'packages/store' }],
};

async function seedRegistry(root: string): Promise<void> {
  const file = path.join(root, 'titan-platform', 'categories.yml');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, YAML.stringify(REGISTRY));
}

async function seedBet(root: string, n: number): Promise<string> {
  const id = `${SLUG}/B${n}`;
  const dir = path.join(root, SLUG, 'plan', 'bets');
  await fs.mkdir(dir, { recursive: true });
  const record = {
    id,
    initiative: SLUG,
    week: '2026-W47',
    order: n,
    outcome: `${SLUG}/faster-landing`,
    tasks: [`${SLUG}/SI-1`],
    prediction: { metric: 'p50 minutes', direction: 'decrease', baseline: 40, expected: 25, read_by: '2026-11-30' },
    state: 'proposed',
  };
  await fs.writeFile(path.join(dir, `B${n}.yml`), YAML.stringify(record));
  return id;
}

describe('task.apply set_<field> ops', () => {
  it('applies set_bet and set_estimate to two tasks', async () => {
    await withTempActiveRoot(async (root) => {
      const bet = await seedBet(root, 1);
      await seedTask(root, 'SI-1');
      await seedTask(root, 'SI-2');
      const plan = await writePlan(root, [
        { slug: SLUG, id: 'SI-1', ops: [{ set_bet: bet }, { set_estimate: 2 }] },
        { slug: SLUG, id: 'SI-2', ops: [{ set_bet: bet }, { set_estimate: 0.5 }] },
      ]);

      const out = summaryOf((await apply(root, plan)).envelope);

      expect(out.counts.applied).toBe(2);
      expect(await readTask(root, 'SI-1')).toMatchObject({ bet, estimate: 2 });
      expect(await readTask(root, 'SI-2')).toMatchObject({ bet, estimate: 0.5 });
    });
  });

  it('fails a line naming a bet outside the plan store while the other line applies', async () => {
    await withTempActiveRoot(async (root) => {
      const bet = await seedBet(root, 1);
      await seedTask(root, 'SI-1');
      await seedTask(root, 'SI-2');
      const plan = await writePlan(root, [
        { slug: SLUG, id: 'SI-1', ops: [{ set_bet: `${SLUG}/B9` }] },
        { slug: SLUG, id: 'SI-2', ops: [{ set_bet: bet }] },
      ]);
      const report = path.join(root, 'report.jsonl');

      await apply(root, plan, { report });

      const lines = (await fs.readFile(report, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
      expect(lines[0]).toMatchObject({ id: 'SI-1', result: 'failed' });
      expect(lines[0].error).toContain(`Unknown bet id: ${SLUG}/B9`);
      expect(lines[1]).toMatchObject({ id: 'SI-2', result: 'applied' });
      expect((await readTask(root, 'SI-1')).bet).toBeUndefined();
      expect((await readTask(root, 'SI-2')).bet).toBe(bet);
    });
  });

  it('applies kind, cos, area, due and fold from the registry values', async () => {
    await withTempActiveRoot(async (root) => {
      await seedRegistry(root);
      await seedTask(root, 'SI-1');
      const ops = [
        { set_kind: 'feature' },
        { set_cos: 'fixed' },
        { set_area: 'store' },
        { set_due: '2026-12-31' },
        { set_fold: 'independent' },
      ];
      const plan = await writePlan(root, [{ slug: SLUG, id: 'SI-1', ops }]);

      await apply(root, plan);

      expect(await readTask(root, 'SI-1')).toMatchObject({
        kind: 'feature',
        cos: 'fixed',
        area: 'store',
        due: '2026-12-31',
        fold: 'independent',
      });
    });
  });

  it('fails a set_kind outside the registry naming the allowed values, and the other line applies', async () => {
    await withTempActiveRoot(async (root) => {
      await seedRegistry(root);
      await seedTask(root, 'SI-1');
      await seedTask(root, 'SI-2');
      const plan = await writePlan(root, [
        { slug: SLUG, id: 'SI-1', ops: [{ set_kind: 'chore' }] },
        { slug: SLUG, id: 'SI-2', ops: [{ set_kind: 'bug' }] },
      ]);
      const report = path.join(root, 'report.jsonl');

      await apply(root, plan, { report });

      const lines = (await fs.readFile(report, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
      expect(lines[0]).toMatchObject({ id: 'SI-1', result: 'failed' });
      expect(lines[0].error).toContain('Unknown kind: chore (allowed: epic, feature, bug)');
      expect(lines[1]).toMatchObject({ id: 'SI-2', result: 'applied' });
    });
  });

  it('with no categories.yml, fails a set_kind outside the built-in list and applies a built-in one', async () => {
    await withTempActiveRoot(async (root) => {
      const before = await seedTask(root, 'SI-1');
      await seedTask(root, 'SI-2');
      const plan = await writePlan(root, [
        { slug: SLUG, id: 'SI-1', ops: [{ set_kind: 'nonsense' }] },
        { slug: SLUG, id: 'SI-2', ops: [{ set_kind: 'chore' }] },
      ]);

      const report = path.join(root, 'report.jsonl');

      await apply(root, plan, { report });

      const lines = (await fs.readFile(report, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
      expect(lines.map((line) => line.result)).toEqual(['failed', 'applied']);
      expect(lines[0].error).toContain('Unknown kind: nonsense (allowed: correctness, ');
      expect(await fs.readFile(taskFile(root, 'SI-1'), 'utf8')).toBe(before);
      expect((await readTask(root, 'SI-2')).kind).toBe('chore');
    });
  });

  it('writes nothing on --dry-run but still checks the values', async () => {
    await withTempActiveRoot(async (root) => {
      await seedRegistry(root);
      const before = await seedTask(root, 'SI-1');
      const plan = await writePlan(root, [
        { slug: SLUG, id: 'SI-1', ops: [{ set_kind: 'feature' }, { set_estimate: 3 }] },
      ]);

      const out = summaryOf((await apply(root, plan, { dry_run: true })).envelope);

      expect(out.counts.applied).toBe(1);
      expect(await fs.readFile(taskFile(root, 'SI-1'), 'utf8')).toBe(before);
    });
  });

  it('reports a set value equal to the stored one as unchanged', async () => {
    await withTempActiveRoot(async (root) => {
      await seedTask(root, 'SI-1', SLUG, { estimate: 2 });
      const plan = await writePlan(root, [{ slug: SLUG, id: 'SI-1', ops: [{ set_estimate: 2 }] }]);

      expect(summaryOf((await apply(root, plan)).envelope).counts.unchanged).toBe(1);
    });
  });
});
