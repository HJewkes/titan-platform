import { promises as fs } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { withEmptyActiveRoot } from '../test-support/test-helpers.js';
import newCommand from './new.js';
import renameCommand from './rename.js';
import trackCommand from './track.js';

const RESERVED = ['unknown', 'other', 'owner-only'];
const REFUSAL = /reserved as a miner report key/;

function ctx(activeRoot: string) {
  return { activeRoot, warnings: [], format: 'json' as const, caller: 'owner' as const };
}

/** The miner keys sessions by these names, so an initiative so named would pass as one (TP-5750). */
describe('new', () => {
  it.each(RESERVED)('refuses the reserved miner key %s as a slug', async (slug) => {
    await withEmptyActiveRoot(async (activeRoot) => {
      const run = newCommand.run({ slug, title: 'Reserved' }, ctx(activeRoot));
      await expect(run).rejects.toThrow(REFUSAL);
    });
  });
});

describe('track', () => {
  it.each(RESERVED)('refuses the reserved miner key %s and creates nothing', async (slug) => {
    await withEmptyActiveRoot(async (activeRoot) => {
      const run = trackCommand.run({ ref: 'feat/synthetic', slug }, ctx(activeRoot));
      await expect(run).rejects.toThrow(REFUSAL);
      expect(await fs.readdir(activeRoot)).toEqual([]);
    });
  });
});

describe('rename', () => {
  it.each(RESERVED)('refuses the reserved miner key %s and moves nothing', async (slug) => {
    await withEmptyActiveRoot(async (activeRoot) => {
      await fs.mkdir(path.join(activeRoot, 'old-name'));
      const run = renameCommand.run({ old_slug: 'old-name', new_slug: slug }, ctx(activeRoot));
      await expect(run).rejects.toThrow(REFUSAL);
      expect(await fs.readdir(activeRoot)).toEqual(['old-name']);
    });
  });
});
