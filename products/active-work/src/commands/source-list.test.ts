import { promises as fs } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { CROSS_INITIATIVE_LIMIT } from './_list-page.js';
import sourceListCmd from './source-list.js';
import sourceAddCmd from './source-add.js';
import { withEmptyActiveRoot, withTempActiveRoot } from '../test-support/test-helpers.js';

const SLUG = 'sample-initiative';
const ctx = { activeRoot: '', warnings: [], format: 'json' as const, caller: 'owner' as const };

async function writeSourceFiles(root: string, names: string[]): Promise<string> {
  const dir = path.join(root, SLUG, 'sources');
  await fs.mkdir(dir, { recursive: true });
  for (const name of names) {
    await fs.writeFile(path.join(dir, name), `# ${name}\n`, 'utf8');
  }
  return dir;
}

async function writeSourcesIn(root: string, slugs: string[]): Promise<void> {
  for (const slug of slugs) {
    await fs.mkdir(path.join(root, slug, 'sources'), { recursive: true });
    await fs.writeFile(path.join(root, slug, 'sources', `pr-1-${slug}.md`), '# PR\n', 'utf8');
  }
}

async function writeDriftingSourcesIn(root: string, slugs: string[]): Promise<void> {
  await writeSourcesIn(root, slugs);
  for (const slug of slugs) {
    await fs.writeFile(path.join(root, slug, 'sources', `pr-2-${slug}.md`), '# PR\n', 'utf8');
    const brief = ['---', 'schema_version: 1', 'title: T', 'state: focused', '---'];
    brief.push('## References', `- sources/pr-1-${slug}.md`, '');
    await fs.writeFile(path.join(root, slug, 'brief.md'), brief.join('\n'), 'utf8');
  }
}

async function writeCharter(root: string, humanOnly: string[]): Promise<void> {
  const file = path.join(root, 'claude-channels', 'sources', 'autonomy', 'charter.md');
  await fs.mkdir(path.dirname(file), { recursive: true });
  const list = `human_only_initiatives: ${JSON.stringify(humanOnly)}\n`;
  await fs.writeFile(file, `---\n${list}---\nCharter\n`, 'utf8');
}

describe('source.list', () => {
  it.each(['..', '.', 'Bad Slug', 'a/b'])('refuses the invalid slug %j', async (slug) => {
    await withEmptyActiveRoot(async () => {
      await expect(sourceListCmd.run({ slug }, ctx)).rejects.toThrow(/Invalid slug/);
    });
  });

  it('lists what is on disk, sorted, with no index file involved', async () => {
    await withTempActiveRoot(async (root) => {
      await writeSourceFiles(root, ['pr-9-b.md', 'deepdive-a.md']);
      const res = await sourceListCmd.run({ slug: SLUG }, ctx);
      expect(res.sources.map((s) => s.filename)).toEqual(['deepdive-a.md', 'pr-9-b.md']);
      expect(res.drift).toEqual([]);
    });
  });

  it('filters by type', async () => {
    await withTempActiveRoot(async (root) => {
      await writeSourceFiles(root, ['pr-9-b.md', 'deepdive-a.md']);
      const res = await sourceListCmd.run({ slug: SLUG, type: 'pr' }, ctx);
      expect(res.sources.map((s) => s.filename)).toEqual(['pr-9-b.md']);
    });
  });

  describe('limit', () => {
    async function setMtimes(dir: string, ageDaysByName: Record<string, number>): Promise<void> {
      const base = Date.parse('2026-01-10T00:00:00Z');
      for (const [name, days] of Object.entries(ageDaysByName)) {
        const when = new Date(base - days * 86_400_000);
        await fs.utimes(path.join(dir, name), when, when);
      }
    }

    it('returns the newest N with the total and truncated flag', async () => {
      await withTempActiveRoot(async (root) => {
        const dir = await writeSourceFiles(root, [
          'pr-1-a.md',
          'pr-2-b.md',
          'pr-3-c.md',
          'pr-4-d.md',
          'pr-5-e.md',
        ]);
        await setMtimes(dir, { 'pr-1-a.md': 4, 'pr-2-b.md': 0, 'pr-3-c.md': 3, 'pr-4-d.md': 1, 'pr-5-e.md': 2 });

        const res = await sourceListCmd.run({ slug: SLUG, limit: 2 }, ctx);

        expect(res.sources.map((s) => s.filename)).toEqual(['pr-2-b.md', 'pr-4-d.md']);
        expect(res.total).toBe(5);
        expect(res.truncated).toBe(true);
      });
    });

    it('caps after the type filter and counts only matching sources in total', async () => {
      await withTempActiveRoot(async (root) => {
        const dir = await writeSourceFiles(root, ['pr-1-a.md', 'pr-2-b.md', 'pr-3-c.md', 'deepdive-x.md']);
        await setMtimes(dir, { 'deepdive-x.md': 0, 'pr-1-a.md': 3, 'pr-2-b.md': 1, 'pr-3-c.md': 2 });

        const res = await sourceListCmd.run({ slug: SLUG, type: 'pr', limit: 2 }, ctx);

        expect(res.sources.map((s) => s.filename)).toEqual(['pr-2-b.md', 'pr-3-c.md']);
        expect(res.total).toBe(3);
        expect(res.truncated).toBe(true);
      });
    });

    it('is not truncated when the limit exceeds the count', async () => {
      await withTempActiveRoot(async (root) => {
        await writeSourceFiles(root, ['pr-1-a.md', 'pr-2-b.md']);
        const res = await sourceListCmd.run({ slug: SLUG, limit: 5 }, ctx);
        expect(res.sources).toHaveLength(2);
        expect(res.total).toBe(2);
        expect(res.truncated).toBe(false);
      });
    });

    it('leaves order and shape unchanged without a limit', async () => {
      await withTempActiveRoot(async (root) => {
        const dir = await writeSourceFiles(root, ['deepdive-a.md', 'pr-9-b.md']);
        await setMtimes(dir, { 'deepdive-a.md': 5, 'pr-9-b.md': 0 });
        const res = await sourceListCmd.run({ slug: SLUG }, ctx);
        expect(res.sources.map((s) => s.filename)).toEqual(['deepdive-a.md', 'pr-9-b.md']);
        expect(res.total).toBeUndefined();
        expect(res.truncated).toBeUndefined();
      });
    });
  });

  it('caps a cross-initiative list by default and the cursor returns every source once', async () => {
    await withEmptyActiveRoot(async (root) => {
      const count = CROSS_INITIATIVE_LIMIT + 5;
      const slugs = Array.from({ length: count }, (_, i) => `init-${i}`);
      await writeSourcesIn(root, slugs);
      const tied = new Date('2026-01-10T00:00:00Z');
      for (const slug of slugs) {
        await fs.utimes(path.join(root, slug, 'sources', `pr-1-${slug}.md`), tied, tied);
      }

      const first = await sourceListCmd.run({ all_initiatives: true }, ctx);
      const last = await sourceListCmd.run(
        { all_initiatives: true, cursor: first.next_cursor ?? undefined },
        ctx,
      );

      expect(first).toMatchObject({ total: count, truncated: true });
      expect(first.sources).toHaveLength(CROSS_INITIATIVE_LIMIT);
      expect(last).toMatchObject({ total: count, truncated: false, next_cursor: null });
      const ids = [...first.sources, ...last.sources].map((s) => s.id);
      expect(ids.sort()).toEqual(slugs.map((slug) => `${slug}:sources:pr-1-${slug}.md`).sort());
    });
  });

  it('cuts a long drift row across initiatives but not for one initiative', async () => {
    await withEmptyActiveRoot(async (root) => {
      await writeDriftingSourcesIn(root, ['alpha']);
      const extra = Array.from({ length: 40 }, (_, i) => `deepdive-unlisted-topic-${i}.md`);
      for (const name of extra) {
        await fs.writeFile(path.join(root, 'alpha', 'sources', name), '# X\n', 'utf8');
      }

      const across = await sourceListCmd.run({ all_initiatives: true }, ctx);
      const single = await sourceListCmd.run({ slug: 'alpha' }, ctx);

      expect(across.drift.at(0)?.path).toMatch(/cut; `active-work source list alpha` has the rest/);
      expect(across.drift.at(0)?.path.length).toBeLessThan(600);
      expect(extra.every((name) => single.drift.at(0)?.path.includes(name))).toBe(true);
    });
  });

  it('picks up a source added by source.add without any index update', async () => {
    await withTempActiveRoot(async (root) => {
      const inbox = path.join(root, '_inbox');
      await fs.mkdir(inbox, { recursive: true });
      const raw = path.join(inbox, 'raw.md');
      await fs.writeFile(raw, '# Fresh\n', 'utf8');
      await sourceAddCmd.run(
        { slug: SLUG, file: raw, type: 'deepdive', topic: 'Caching Strategy' },
        ctx,
      );
      const res = await sourceListCmd.run({ slug: SLUG }, ctx);
      expect(res.sources).toEqual([
        expect.objectContaining({
          filename: 'deepdive-caching-strategy.md',
          type: 'deepdive',
          title: 'Fresh',
        }),
      ]);
    });
  });

  it('reports drift when the brief reference list omits a file', async () => {
    await withTempActiveRoot(async (root) => {
      await writeSourceFiles(root, ['pr-1-a.md', 'deepdive-forgotten.md']);
      await fs.writeFile(
        path.join(root, SLUG, 'brief.md'),
        [
          '---',
          'schema_version: 1',
          'title: Sample',
          'state: focused',
          '---',
          '## References',
          '- sources/pr-1-a.md',
          '',
        ].join('\n'),
        'utf8',
      );
      const res = await sourceListCmd.run({ slug: SLUG }, ctx);
      expect(res.drift).toHaveLength(1);
      expect(res.drift[0]).toMatchObject({ slug: SLUG });
      expect(res.drift.at(0)?.path).toContain('sources/deepdive-forgotten.md');
    });
  });

  it('returns an empty listing for an initiative with no sources', async () => {
    await withTempActiveRoot(async (root) => {
      await fs.rm(path.join(root, SLUG, 'sources'), { recursive: true, force: true });
      const res = await sourceListCmd.run({ slug: SLUG }, ctx);
      expect(res).toMatchObject({ sources: [], drift: [] });
    });
  });

  it('lists nested sources by path only when asked', async () => {
    await withTempActiveRoot(async (root) => {
      const dir = await writeSourceFiles(root, ['deepdive-a.md']);
      await fs.mkdir(path.join(dir, 'research', 'deep'), { recursive: true });
      await fs.writeFile(path.join(dir, 'research', 'deep', 'x.md'), '# Deep X\n', 'utf8');
      await fs.writeFile(path.join(dir, 'research', 'raw.jsonl'), '{}\n', 'utf8');
      await fs.mkdir(path.join(dir, 'notes'), { recursive: true });
      await fs.writeFile(path.join(dir, 'notes', '2026-01-01-n.md'), 'note\n', 'utf8');

      const flat = await sourceListCmd.run({ slug: SLUG }, ctx);
      const nested = await sourceListCmd.run({ slug: SLUG, nested: true }, ctx);

      expect(flat.sources.map((s) => s.filename)).toEqual(['deepdive-a.md']);
      expect(nested.sources.find((s) => s.nested)!.id).toBe(`${SLUG}:sources:research/deep/x.md`);
      expect(nested.sources.map((s) => [s.filename, s.title, s.nested])).toEqual([
        ['deepdive-a.md', 'deepdive-a.md', false],
        ['research/deep/x.md', 'Deep X', true],
        ['research/raw.jsonl', 'research/raw.jsonl', true],
      ]);
    });
  });

  it('lists sources from every initiative, each tagged with its slug', async () => {
    await withEmptyActiveRoot(async (root) => {
      for (const slug of ['alpha', 'beta']) {
        await fs.mkdir(path.join(root, slug, 'sources'), { recursive: true });
        await fs.writeFile(path.join(root, slug, 'sources', `pr-1-${slug}.md`), '# PR\n', 'utf8');
      }

      const res = await sourceListCmd.run({ all_initiatives: true }, ctx);
      expect(res.sources.map((s) => s.id).sort()).toEqual([
        'alpha:sources:pr-1-alpha.md',
        'beta:sources:pr-1-beta.md',
      ]);
      expect(res.sources.every((s) => s.mtime !== null && !Number.isNaN(Date.parse(s.mtime)))).toBe(
        true,
      );
    });
  });

  it('flags sources from a human-only initiative across initiatives', async () => {
    await withEmptyActiveRoot(async (root) => {
      await writeSourcesIn(root, ['alpha', 'beta']);
      await writeCharter(root, ['beta']);
      const context = { activeRoot: '', warnings: [] as string[], format: 'json' as const, caller: 'owner' as const };

      const res = await sourceListCmd.run({ all_initiatives: true }, context);

      expect(res.human_only_known).toBe(true);
      expect(Object.fromEntries(res.sources.map((s) => [s.slug, s.human_only]))).toEqual({
        alpha: false,
        beta: true,
      });
      expect(context.warnings).toEqual([]);
    });
  });

  it.each([
    ['malformed', '---\nhuman_only_initiatives: not-a-list\n---\n'],
    ['missing', null],
  ])(
    'flags every source and drift row and warns when the charter is %s',
    async (_label, charterBody) => {
      await withEmptyActiveRoot(async (root) => {
        await writeDriftingSourcesIn(root, ['alpha', 'beta']);
        if (charterBody !== null) {
          const charter = path.join(root, 'claude-channels', 'sources', 'autonomy', 'charter.md');
          await fs.mkdir(path.dirname(charter), { recursive: true });
          await fs.writeFile(charter, charterBody, 'utf8');
        }
        const context = { activeRoot: '', warnings: [] as string[], format: 'json' as const, caller: 'owner' as const };

        const res = await sourceListCmd.run({ all_initiatives: true }, context);

        expect(res.human_only_known).toBe(false);
        expect(res.sources).toHaveLength(4);
        expect(res.sources.every((s) => s.human_only)).toBe(true);
        expect(res.drift.map((d) => [d.slug, d.human_only])).toEqual([
          ['alpha', true],
          ['beta', true],
        ]);
        const warning = context.warnings.join('\n');
        expect(warning).toMatch(/Cannot read human_only_initiatives from .*charter\.md/);
        expect(warning).toMatch(/every initiative is flagged human_only/);
        expect(warning).not.toMatch(/precedents are withheld/);
      });
    },
  );

  it('flags drift rows from the human-only initiative only', async () => {
    await withEmptyActiveRoot(async (root) => {
      await writeDriftingSourcesIn(root, ['alpha', 'beta']);
      await writeCharter(root, ['beta']);

      const res = await sourceListCmd.run({ all_initiatives: true }, ctx);

      expect(res.drift.map((d) => [d.slug, d.human_only])).toEqual([
        ['alpha', false],
        ['beta', true],
      ]);
      expect(res.drift.at(0)?.path).toContain('sources/pr-2-alpha.md');
    });
  });

  it('flags a single human-only initiative listed by slug', async () => {
    await withEmptyActiveRoot(async (root) => {
      await writeSourcesIn(root, ['beta']);
      await writeCharter(root, ['beta']);

      const res = await sourceListCmd.run({ slug: 'beta' }, ctx);

      expect(res.human_only_known).toBe(true);
      expect(res.sources.map((s) => s.human_only)).toEqual([true]);
    });
  });

  it('refuses a slug together with all_initiatives', async () => {
    await withEmptyActiveRoot(async () => {
      await expect(sourceListCmd.run({ slug: SLUG, all_initiatives: true }, ctx)).rejects.toThrow(
        /not both/,
      );
    });
  });
});
