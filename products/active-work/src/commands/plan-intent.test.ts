import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseIntentDigest } from '@titan-design/pm';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { NotFoundError, ValidationError } from '../errors.js';
import type { CommandContext } from '../registry/index.js';
import { withTempActiveRoot, writeAgentVisibleBrief } from '../test-support/test-helpers.js';
import { legacyOwnerMessagesPath, ownerMessagesPath } from '../plan/owner-messages.js';
import { planIntentAdd, planIntentDigest, planIntentImportMessages } from './plan-intent.js';
import { planIntentList, planIntentShow } from './plan-read.js';

const ctx = (activeRoot: string): CommandContext => ({ activeRoot, warnings: [], format: 'json' });

// Synthetic rows in the extractor's shape; no real owner message appears here.
const queueMessage = { id: '0a0a0a0a0a0a0a01', ts: '2026-11-02T09:00:00Z', text: 'Invented: keep the queue short.\nMore words.' };
const diffsMessage = { id: '0a0a0a0a0a0a0a02', ts: '2026-11-03', text: 'Invented: small diffs please' };
const messages = [queueMessage, diffsMessage];
const refMessage = { id: 'abc1', ts: '2026-11-01', text: 'Invented taste' };

async function writeJsonl(file: string, rows: readonly object[]): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
}

async function readIds(file: string): Promise<unknown[]> {
  const raw = await fs.readFile(file, 'utf8');
  return raw.trim().split('\n').map((row): unknown => z.object({ id: z.string() }).parse(JSON.parse(row)).id);
}

const seedRefMessage = (root: string): Promise<void> => writeJsonl(ownerMessagesPath(root), [refMessage]);

describe('plan intent verbs', () => {
  it('add writes the next intent line that show and list read back', async () => {
    await withTempActiveRoot(async (root) => {
      writeAgentVisibleBrief(root, 'alpha');
      await seedRefMessage(root);
      const args = { initiative: 'alpha', section: 'Taste', quote: 'Invented taste', date: '2026-11-01', ref: 'msg:abc1' };

      const added = await planIntentAdd.run(args, ctx(root));
      const next = await planIntentAdd.run({ ...args, section: 'Reasons' }, ctx(root));
      const shown = await planIntentShow.run({ id: 'alpha/I2' }, ctx(root));
      const listed = await planIntentList.run({ initiative: 'alpha' }, ctx(root));

      expect(added).toEqual({ id: 'alpha/I1', section: 'Taste', date: '2026-11-01', quote: 'Invented taste', ref: 'msg:abc1' });
      expect(next.id).toBe('alpha/I2');
      expect(shown).toEqual(next);
      expect(listed).toEqual([added, next]);
      await expect(fs.access(path.join(root, 'alpha/plan/intent/I1.yml'))).resolves.toBeUndefined();
    });
  });

  it('add refuses a line without a quote or a date, writing nothing', async () => {
    await withTempActiveRoot(async (root) => {
      writeAgentVisibleBrief(root, 'alpha');
      await seedRefMessage(root);

      const noQuote = { initiative: 'alpha', section: 'Taste', date: '2026-11-01', ref: 'msg:abc1' };
      const noDate = { initiative: 'alpha', section: 'Taste', quote: 'Invented', ref: 'msg:abc1' };

      await expect(planIntentAdd.run(noQuote, ctx(root))).rejects.toThrow(/quote/);
      await expect(planIntentAdd.run(noDate, ctx(root))).rejects.toThrow(/date/);
      await expect(planIntentList.run({ initiative: 'alpha' }, ctx(root))).resolves.toEqual([]);
    });
  });

  it('add --ref refuses a msg: id the extract lacks, writing nothing, and accepts one it holds', async () => {
    await withTempActiveRoot(async (root) => {
      writeAgentVisibleBrief(root, 'alpha');
      await writeJsonl(ownerMessagesPath(root), messages);
      const base = { initiative: 'alpha', section: 'Taste', quote: 'Invented taste', date: '2026-11-01' };

      const refused = await planIntentAdd.run({ ...base, ref: 'msg:missing' }, ctx(root)).catch((e: unknown) => e);
      const afterRefusal = await planIntentList.run({ initiative: 'alpha' }, ctx(root));
      const accepted = await planIntentAdd.run({ ...base, ref: `msg:${queueMessage.id}` }, ctx(root));

      expect(refused).toBeInstanceOf(NotFoundError);
      expect(String(refused)).toContain('Owner message not found: missing');
      expect(String(refused)).toContain('plan intent import-messages');
      expect(afterRefusal).toEqual([]);
      expect(accepted.ref).toBe(`msg:${queueMessage.id}`);
    });
  });

  it('add --ref accepts a ref that is not a msg: ref without an extract', async () => {
    await withTempActiveRoot(async (root) => {
      writeAgentVisibleBrief(root, 'alpha');
      const args = { initiative: 'alpha', section: 'Taste', quote: 'Invented taste', date: '2026-11-01', ref: 'note:invented' };

      const added = await planIntentAdd.run(args, ctx(root));

      expect(added.ref).toBe('note:invented');
    });
  });

  it('add --message takes the date and message id from the extract and refuses a quote the message lacks', async () => {
    await withTempActiveRoot(async (root) => {
      writeAgentVisibleBrief(root, 'alpha');
      await writeJsonl(ownerMessagesPath(root), messages);
      const base = { initiative: 'alpha', section: 'Standing direction', message: queueMessage.id };

      const line = await planIntentAdd.run({ ...base, quote: 'keep the queue short' }, ctx(root));

      expect(line).toMatchObject({ date: '2026-11-02', quote: 'keep the queue short', ref: `msg:${queueMessage.id}` });
      const refused = await planIntentAdd.run({ ...base, quote: 'words never said' }, ctx(root)).catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(ValidationError);
    });
  });

  it('digest renders a titan-intent-digest whose lines cite their message ids', async () => {
    await withTempActiveRoot(async (root) => {
      writeAgentVisibleBrief(root, 'alpha');
      await writeJsonl(ownerMessagesPath(root), messages);
      await planIntentAdd.run({ initiative: 'alpha', section: 'Taste', message: diffsMessage.id }, ctx(root));
      const out = path.join(root, 'alpha', 'plan', 'intent-digest.md');

      const digest = await planIntentDigest.run({ initiative: 'alpha', out }, ctx(root));
      const parsed = parseIntentDigest(await fs.readFile(out, 'utf8'));

      expect(digest.markdown).toContain(`- I1 2026-11-03 "Invented: small diffs please" (quote: msg:${diffsMessage.id})`);
      expect(parsed).toMatchObject({ ok: true, lines: [{ id: 'alpha/I1', ref: `msg:${diffsMessage.id}` }] });
    });
  });
});

async function withDigestRoot(run: (root: string, outside: string) => Promise<void>): Promise<void> {
  await withTempActiveRoot(async (root) => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'aw-digest-out-'));
    try {
      writeAgentVisibleBrief(root, 'alpha');
      await run(root, outside);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });
}

const digestTo = (out: string, context: CommandContext): Promise<unknown> =>
  planIntentDigest.run({ initiative: 'alpha', out }, context).catch((e: unknown) => e);

const mcp = (root: string): CommandContext => ({ ...ctx(root), caller: 'agent' });

describe('plan intent digest --out containment', () => {
  it.each<[string, Partial<CommandContext>]>([
    ['an agent', { caller: 'agent' }],
    ['an unmarked caller', {}],
    ['the owner over a remote surface', { caller: 'owner', remote: true }],
  ])('refuses a path outside the active root from %s, writing nothing', async (_who, who) => {
    await withDigestRoot(async (root, outside) => {
      const outcome = await digestTo(path.join(outside, 'digest.md'), { ...ctx(root), ...who });

      expect(outcome).toBeInstanceOf(ValidationError);
      expect(await fs.readdir(outside)).toEqual([]);
    });
  });

  it('refuses a path that leaves the active root through ..', async () => {
    await withDigestRoot(async (root, outside) => {
      const out = `${root}/alpha/${path.relative(path.join(root, 'alpha'), outside)}/digest.md`;

      const outcome = await digestTo(out, mcp(root));

      expect(outcome).toBeInstanceOf(ValidationError);
      expect(await fs.readdir(outside)).toEqual([]);
    });
  });

  it('refuses a sibling directory whose name starts with the active root', async () => {
    await withDigestRoot(async (root) => {
      const sibling = `${root}-x`;
      await fs.mkdir(sibling);
      try {
        const outcome = await digestTo(path.join(sibling, 'digest.md'), mcp(root));

        expect(outcome).toBeInstanceOf(ValidationError);
        expect(await fs.readdir(sibling)).toEqual([]);
      } finally {
        await fs.rm(sibling, { recursive: true, force: true });
      }
    });
  });

  it('refuses a path whose parent is a symlink out of the active root', async () => {
    await withDigestRoot(async (root, outside) => {
      await fs.symlink(outside, path.join(root, 'alpha', 'link'));

      const outcome = await digestTo(path.join(root, 'alpha', 'link', 'digest.md'), mcp(root));

      expect(outcome).toBeInstanceOf(ValidationError);
      expect(await fs.readdir(outside)).toEqual([]);
    });
  });

  it('writes where it checked when .. follows a symlink out of the active root', async () => {
    await withDigestRoot(async (root, outside) => {
      const deep = path.join(outside, 'deep');
      await fs.mkdir(deep);
      await fs.symlink(deep, path.join(root, 'alpha', 'link'));

      await digestTo(`${root}/alpha/link/../digest.md`, mcp(root));

      expect(await fs.readdir(outside)).toEqual(['deep']);
      expect(await fs.readdir(path.join(root, 'alpha'))).toContain('digest.md');
    });
  });

  it('accepts a path inside an active root reached through a symlink', async () => {
    await withDigestRoot(async (root, outside) => {
      const linkedRoot = path.join(outside, 'root');
      await fs.symlink(root, linkedRoot);

      await digestTo(path.join(root, 'alpha', 'digest.md'), mcp(linkedRoot));

      expect(await fs.readdir(path.join(root, 'alpha'))).toContain('digest.md');
    });
  });

  it("lets the owner's plain terminal write outside the active root", async () => {
    await withDigestRoot(async (root, outside) => {
      await digestTo(path.join(outside, 'digest.md'), { ...ctx(root), caller: 'owner' });

      expect(await fs.readdir(outside)).toEqual(['digest.md']);
    });
  });
});

describe('plan intent lanes', () => {
  const args = { section: 'Taste', quote: 'Invented taste', date: '2026-11-01', ref: 'msg:abc1' };

  it('add --lane numbers lines <lane>/I<n> per lane under the initiative, apart from its own lines', async () => {
    await withTempActiveRoot(async (root) => {
      writeAgentVisibleBrief(root, 'alpha');
      await seedRefMessage(root);

      const first = await planIntentAdd.run({ ...args, initiative: 'alpha', lane: 'ui' }, ctx(root));
      const second = await planIntentAdd.run({ ...args, initiative: 'alpha', lane: 'ui' }, ctx(root));
      const other = await planIntentAdd.run({ ...args, initiative: 'alpha', lane: 'data' }, ctx(root));
      const own = await planIntentAdd.run({ ...args, initiative: 'alpha' }, ctx(root));

      expect([first.id, second.id, other.id, own.id]).toEqual(['ui/I1', 'ui/I2', 'data/I1', 'alpha/I1']);
      await expect(fs.access(path.join(root, 'alpha/plan/intent/ui/I2.yml'))).resolves.toBeUndefined();
      await expect(planIntentList.run({ initiative: 'alpha' }, ctx(root))).resolves.toEqual([own]);
    });
  });

  it('add refuses a lane named after another initiative, writing nothing', async () => {
    await withTempActiveRoot(async (root) => {
      writeAgentVisibleBrief(root, 'alpha');
      writeAgentVisibleBrief(root, 'beta');
      await seedRefMessage(root);

      const outcome = await planIntentAdd.run({ ...args, initiative: 'alpha', lane: 'beta' }, ctx(root)).catch((e: unknown) => e);

      expect(outcome).toBeInstanceOf(ValidationError);
      await expect(fs.readdir(path.join(root, 'alpha', 'plan'))).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });

  it('digest --lane renders the lane as slug and the initiative as initiative, and parses', async () => {
    await withTempActiveRoot(async (root) => {
      writeAgentVisibleBrief(root, 'alpha');
      await seedRefMessage(root);
      await planIntentAdd.run({ ...args, initiative: 'alpha', lane: 'ui' }, ctx(root));
      await planIntentAdd.run({ ...args, initiative: 'alpha' }, ctx(root));

      const digest = await planIntentDigest.run({ initiative: 'alpha', lane: 'ui' }, ctx(root));

      expect(digest.markdown).toContain('slug: ui\ninitiative: alpha\n');
      expect(digest.lines.map((line) => line.id)).toEqual(['ui/I1']);
    });
  });

  it('a lane equal to the initiative gives the same digest and files as no lane', async () => {
    await withTempActiveRoot(async (root) => {
      writeAgentVisibleBrief(root, 'alpha');
      await seedRefMessage(root);
      await planIntentAdd.run({ ...args, initiative: 'alpha', lane: 'alpha' }, ctx(root));

      const plain = await planIntentDigest.run({ initiative: 'alpha' }, ctx(root));
      const explicit = await planIntentDigest.run({ initiative: 'alpha', lane: 'alpha' }, ctx(root));

      expect(explicit.markdown).toBe(plain.markdown);
      expect(plain.markdown).toContain('slug: alpha\ninitiative: alpha\n');
      await expect(fs.access(path.join(root, 'alpha/plan/intent/I1.yml'))).resolves.toBeUndefined();
    });
  });
});

describe('owner-message extract', () => {
  it('import writes the extract to factory/plan/owner-messages.jsonl, skipping ids already there', async () => {
    await withTempActiveRoot(async (root) => {
      await writeJsonl(legacyOwnerMessagesPath(root), messages);
      await writeJsonl(ownerMessagesPath(root), [queueMessage]);

      const result = await planIntentImportMessages.run({}, ctx(root));

      expect(ownerMessagesPath(root)).toBe(path.join(root, 'factory', 'plan', 'owner-messages.jsonl'));
      expect(result).toEqual({ path: ownerMessagesPath(root), added: 1, total: 2 });
      expect(await readIds(ownerMessagesPath(root))).toEqual(messages.map((m) => m.id));
    });
  });

  it('add --message falls back to the old sources/owner-intent extract when the new file is absent', async () => {
    await withTempActiveRoot(async (root) => {
      writeAgentVisibleBrief(root, 'alpha');
      await writeJsonl(legacyOwnerMessagesPath(root), messages);

      const args = { initiative: 'alpha', section: 'Taste', message: diffsMessage.id };
      const outcome = await planIntentAdd.run(args, ctx(root)).catch((e: unknown) => e);

      expect(outcome).toMatchObject({ ref: `msg:${diffsMessage.id}` });
    });
  });
});
