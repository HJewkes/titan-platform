import path from 'node:path';
import { z } from 'zod';
import { inferType, listSources, readTitle, type SourceEntry } from '../sources/list.js';
import { lintSources } from '../lint/sources.js';
import { getActiveRoot, getInitiativeDir } from '../utils/paths.js';
import { scanNestedSources, type InventoryFile } from '../workspace-index/inventory.js';
import { itemId, mtimeOf } from '../workspace-index/wire.js';
import { defineCommand } from '../registry/index.js';
import { effectiveLimit, pageList } from './_list-page.js';
import { humanOnlyPredicate, resolveListSlugs } from './_list-scope.js';

const SourceTypeSchema = z.enum(['pr', 'deepdive', 'session', 'pointer']);

const MAX_CROSS_DRIFT_CHARS = 500;

const ArgsSchema = z.object({
  slug: z.string().min(1).optional(),
  all_initiatives: z.boolean().optional(),
  type: SourceTypeSchema.optional(),
  nested: z.boolean().optional(),
  limit: z.number().int().positive().optional(),
  cursor: z.string().min(1).optional(),
});

const SourceEntrySchema = z.object({
  // `<slug>:sources:<filename>`, unique across initiatives.
  id: z.string(),
  slug: z.string(),
  // Relative to `sources/`: a bare filename at the top level, `<dir>/.../<file>` when nested.
  filename: z.string(),
  // Absolute, top-level and nested alike.
  path: z.string(),
  type: SourceTypeSchema,
  title: z.string(),
  // Under a `sources/` subdirectory: listed by path, not in the search index.
  nested: z.boolean(),
  // The charter marks the initiative human-only; true for all when the charter is unreadable.
  human_only: z.boolean(),
  // ISO timestamp; null only when the file vanished mid-listing.
  mtime: z.string().nullable(),
});

const DriftEntrySchema = z.object({
  path: z.string(),
  slug: z.string(),
  // Same flag as the sources: true for all when the charter is unreadable.
  human_only: z.boolean(),
});

const ResultSchema = z.object({
  sources: z.array(SourceEntrySchema),
  // Drift between the directory and brief.md's hand-written references. Empty
  // when the brief keeps no reference list at all. `path` is the finding text.
  drift: z.array(DriftEntrySchema),
  // False when the charter is unreadable; every source is then flagged human_only.
  human_only_known: z.boolean(),
  // Paging fields, absent when one initiative is listed with neither `limit` nor `cursor`.
  // Sources matching the filters, before paging.
  total: z.number().int().optional(),
  truncated: z.boolean().optional(),
  // Pass back as `cursor` for the next page; null on the last page.
  next_cursor: z.string().nullable().optional(),
});

type Args = z.infer<typeof ArgsSchema>;
type Result = z.infer<typeof ResultSchema>;
type Entry = z.infer<typeof SourceEntrySchema>;
type DriftEntry = z.infer<typeof DriftEntrySchema>;

type UnflaggedEntry = Omit<Entry, 'human_only'>;

async function topLevelEntry(slug: string, entry: SourceEntry): Promise<UnflaggedEntry> {
  const id = itemId(slug, 'sources', entry.filename);
  return { id, slug, ...entry, nested: false, mtime: await mtimeOf(entry.path) };
}

/** Titles come from markdown headings only; other nested files are named by their path. */
async function nestedEntry(
  slug: string,
  sourcesDir: string,
  file: InventoryFile,
): Promise<UnflaggedEntry> {
  const filename = path.relative(sourcesDir, file.absolutePath).split(path.sep).join('/');
  const base = path.basename(filename);
  const title = base.endsWith('.md') ? await readTitle(file.absolutePath, base) : filename;
  return {
    id: itemId(slug, 'sources', filename),
    slug,
    filename,
    path: file.absolutePath,
    type: inferType(base),
    title,
    nested: true,
    mtime: file.mtime,
  };
}

async function unflaggedEntries(slug: string, nested: boolean): Promise<UnflaggedEntry[]> {
  const initiativeDir = getInitiativeDir(slug);
  const listed = await listSources(initiativeDir);
  const top = await Promise.all(listed.map((entry) => topLevelEntry(slug, entry)));
  if (!nested) return top;
  const sourcesDir = path.join(initiativeDir, 'sources');
  const files = await scanNestedSources(getActiveRoot(), slug);
  return [...top, ...(await Promise.all(files.map((f) => nestedEntry(slug, sourcesDir, f))))];
}

async function entriesForSlug(slug: string, nested: boolean, humanOnly: boolean): Promise<Entry[]> {
  const entries = await unflaggedEntries(slug, nested);
  return entries.map((entry) => ({ ...entry, human_only: humanOnly }));
}

async function driftForSlug(slug: string, humanOnly: boolean): Promise<DriftEntry[]> {
  const findings = await lintSources(slug, getInitiativeDir(slug));
  return findings.map((finding) => ({ path: finding.message, slug, human_only: humanOnly }));
}

/** Null mtimes last; ties break on id so a cursor resumes in the same order. */
function newestFirst(a: Entry, b: Entry): number {
  if (a.mtime === b.mtime) return a.id.localeCompare(b.id);
  if (a.mtime === null) return 1;
  if (b.mtime === null) return -1;
  return a.mtime < b.mtime ? 1 : -1;
}

/** One initiative listed with neither limit nor cursor keeps its order and shape. */
function pageSources(
  sources: Entry[],
  args: Args,
): Pick<Result, 'sources' | 'total' | 'truncated' | 'next_cursor'> {
  const limit = effectiveLimit(args);
  if (limit === undefined && args.cursor === undefined) return { sources };
  const { items, ...page } = pageList([...sources].sort(newestFirst), { limit, cursor: args.cursor });
  return { sources: items, ...page };
}

/** One drift message names every unlisted file, so across initiatives a single row can outgrow the page. */
function clipDrift(row: DriftEntry): DriftEntry {
  if (row.path.length <= MAX_CROSS_DRIFT_CHARS) return row;
  const rest = `… (cut; \`active-work source list ${row.slug}\` has the rest)`;
  return { ...row, path: row.path.slice(0, MAX_CROSS_DRIFT_CHARS) + rest };
}

export default defineCommand<Args, Result>({
  name: 'source.list',
  description:
    "List an initiative's sources, or every initiative's with all_initiatives, derived by reading sources/*.md — never a stored index. With nested, also list files under sources/<dir>/ by path. Across initiatives a page holds the 100 newest unless limit is set; pass next_cursor back as cursor for the rest.",
  args: ArgsSchema,
  result: ResultSchema,
  cli: {
    positional: ['slug'],
    options: {
      all_initiatives: {
        long: '--all-initiatives',
        description: 'List sources from every initiative under the active root',
      },
      type: {
        long: '--type',
        description: 'Only sources of this type: pr | deepdive | session | pointer',
      },
      nested: {
        long: '--nested',
        description: 'Also list files under sources/<dir>/ (not notes/) by path',
      },
      limit: {
        long: '--limit',
        description: 'Return at most this many sources, newest first (default 100 with --all-initiatives, else all); reports total, truncated and next_cursor',
      },
      cursor: {
        long: '--cursor',
        description: 'Resume after the page whose next_cursor this is',
      },
    },
    usage:
      'active-work source list <slug>|--all-initiatives [--type pr|deepdive|session|pointer] [--nested] [--limit N] [--cursor C]',
  },
  async run(args, ctx) {
    const [slugs, humanOnly] = await Promise.all([
      resolveListSlugs('source.list', args, ctx),
      humanOnlyPredicate(getActiveRoot(), ctx.warnings),
    ]);
    const nested = args.nested ?? false;
    const [entries, drift] = await Promise.all([
      Promise.all(slugs.map((slug) => entriesForSlug(slug, nested, humanOnly.isHumanOnly(slug)))),
      Promise.all(slugs.map((slug) => driftForSlug(slug, humanOnly.isHumanOnly(slug)))),
    ]);
    const all = entries.flat();
    const matching = args.type ? all.filter((entry) => entry.type === args.type) : all;
    return {
      ...pageSources(matching, args),
      drift: args.all_initiatives ? drift.flat().map(clipDrift) : drift.flat(),
      human_only_known: humanOnly.known,
    };
  },
});
