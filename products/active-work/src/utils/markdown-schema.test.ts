import { promises as fs, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { readMarkdownWithSchema } from './markdown-schema.js';

const Schema = z.object({ title: z.string(), tags: z.array(z.string()) });

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'aw-markdown-schema-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('readMarkdownWithSchema', () => {
  it('names each failing field with its message instead of printing the issue array', async () => {
    const target = path.join(dir, 'broken.md');
    await fs.writeFile(target, '---\ntitle: 1\ntags: [ok, 2]\n---\nbody\n');

    const error = await readMarkdownWithSchema(target, Schema).catch((e: unknown) => e);

    expect(error).toHaveProperty(
      'message',
      `Frontmatter validation failed for ${target}: title: Invalid input: expected string, received number; tags.1: Invalid input: expected string, received number`,
    );
  });
});
