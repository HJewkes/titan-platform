import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { NotFoundError, ValidationError } from '../errors.js';
import { defineCommand } from '../registry/index.js';
import { assertCreatableSlug } from './_assert-creatable-slug.js';

const ArgsSchema = z.object({
  old_slug: z.string().min(1),
  new_slug: z.string().min(1),
});

const ResultSchema = z.object({
  from: z.string(),
  to: z.string(),
});

async function dirExists(p: string): Promise<boolean> {
  try {
    const stat = await fs.stat(p);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

export default defineCommand({
  name: 'rename',
  description: 'Rename an initiative slug (moves the directory; task_prefix unchanged).',
  args: ArgsSchema,
  result: ResultSchema,
  cli: {
    positional: ['old_slug', 'new_slug'],
    usage: 'active-work rename <old-slug> <new-slug>',
  },
  async run(args, ctx) {
    assertCreatableSlug(args.new_slug, 'new slug');

    const from = path.join(ctx.activeRoot, args.old_slug);
    const to = path.join(ctx.activeRoot, args.new_slug);

    if (!(await dirExists(from))) {
      throw new NotFoundError(`Initiative not found: ${args.old_slug}`);
    }
    if (await dirExists(to)) {
      throw new ValidationError(`Destination already exists: ${args.new_slug}`);
    }

    await fs.rename(from, to);
    return { from, to };
  },
});
