import { promises as fs } from 'node:fs';
import path from 'node:path';

/** Where `active-work archive <slug> <domain>` moves an initiative: beside the active root, not in it. */
export function archiveDirFor(activeRoot: string, domain: string): string {
  return path.join(path.resolve(activeRoot, '..'), domain, 'archive');
}

export function archivedName(slug: string, yearMonth: string): string {
  return `${slug}-${yearMonth}`;
}

const ARCHIVED_NAME = /^(.+)-\d{4}-\d{2}$/;

async function readNames(dir: string): Promise<string[]> {
  return fs.readdir(dir).catch(() => []);
}

async function archivedSlugIn(dir: string, name: string): Promise<string[]> {
  const slug = ARCHIVED_NAME.exec(name)?.[1];
  if (slug === undefined) return [];
  // Other programs keep dated archives beside the root too; only an initiative has a brief.
  const isInitiative = await fs.access(path.join(dir, name, 'brief.md')).then(
    () => true,
    () => false,
  );
  return isInitiative ? [slug] : [];
}

/**
 * The slugs archived beside this root, best effort: a directory that cannot be read adds none, and
 * neither does a domain given as a nested path.
 */
export async function listArchivedSlugs(activeRoot: string): Promise<string[]> {
  const domains = await readNames(path.resolve(activeRoot, '..'));
  const perDomain = await Promise.all(
    domains.map(async (domain) => {
      const dir = archiveDirFor(activeRoot, domain);
      const slugs = await Promise.all((await readNames(dir)).map((name) => archivedSlugIn(dir, name)));
      return slugs.flat();
    }),
  );
  return [...new Set(perDomain.flat())];
}
