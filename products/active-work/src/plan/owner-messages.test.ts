import { promises as fs } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ValidationError } from '../errors.js';
import { withTempActiveRoot } from '../test-support/test-helpers.js';
import { appendOwnerMessages, ownerMessagesPath, readOwnerMessageFile } from './owner-messages.js';

// Synthetic rows only; no real owner message appears here.
const row = (n: number) => ({ id: `invented${n}`, ts: '2026-11-02', text: `Invented message ${n}` });

async function storedIds(root: string): Promise<string[]> {
  return (await readOwnerMessageFile(ownerMessagesPath(root))).map((stored) => stored.id);
}

describe('appendOwnerMessages', () => {
  it('appends only the ids the extract lacks, once each', async () => {
    await withTempActiveRoot(async (root) => {
      await appendOwnerMessages(root, [row(1)]);

      const result = await appendOwnerMessages(root, [row(1), row(2), row(2)]);

      expect(result).toEqual({ added: 1, total: 2 });
      expect(await storedIds(root)).toEqual([row(1).id, row(2).id]);
    });
  });

  it('keeps both rows readable when the extract lacks a final newline', async () => {
    await withTempActiveRoot(async (root) => {
      const file = ownerMessagesPath(root);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, JSON.stringify(row(1)));

      await appendOwnerMessages(root, [row(2)]);

      const lines = (await fs.readFile(file, 'utf8')).split('\n');
      expect(lines).toEqual([JSON.stringify(row(1)), JSON.stringify(row(2)), '']);
      expect(await storedIds(root)).toEqual([row(1).id, row(2).id]);
    });
  });

  it.each([
    ['missing', null],
    ['empty', ''],
  ])('writes no leading blank line when the extract is %s', async (_name, content) => {
    await withTempActiveRoot(async (root) => {
      const file = ownerMessagesPath(root);
      await fs.mkdir(path.dirname(file), { recursive: true });
      if (content !== null) await fs.writeFile(file, content);

      await appendOwnerMessages(root, [row(1)]);

      expect(await fs.readFile(file, 'utf8')).toBe(`${JSON.stringify(row(1))}\n`);
    });
  });

  it('writes each id once when concurrent imports overlap', async () => {
    await withTempActiveRoot(async (root) => {
      const batches = Array.from({ length: 8 }, (_, i) => [row(i), row(i + 1), row(i + 2)]);
      const unique = Array.from({ length: 10 }, (_, i) => row(i).id);

      const results = await Promise.all(batches.map((batch) => appendOwnerMessages(root, batch)));

      expect((await storedIds(root)).sort()).toEqual(unique.sort());
      expect(results.reduce((sum, result) => sum + result.added, 0)).toBe(unique.length);
    });
  });

  it('releases the lock after a failed import, so a later one succeeds', async () => {
    await withTempActiveRoot(async (root) => {
      const file = ownerMessagesPath(root);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, 'not a row\n');
      await expect(appendOwnerMessages(root, [row(1)])).rejects.toThrow(ValidationError);

      await fs.writeFile(file, '');

      await expect(appendOwnerMessages(root, [row(1)])).resolves.toEqual({ added: 1, total: 1 });
    });
  });
});
