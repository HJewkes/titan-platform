import { promises as fs } from 'node:fs';
import YAML from 'yaml';
import { z } from 'zod';
import type { WorkspaceGraph } from '../session-index/graph.js';
import { parseFrontmatter } from '../utils/gray-matter-io.js';
import type { MentionText } from './edges.js';
import { toAbsolute } from './refs.js';
import type { WorkspaceFile } from './scan.js';

/** A source body past this is skipped by the mention pass: a pasted log is not prose that names ids on purpose. */
const MAX_SOURCE_BYTES = 256 * 1024;

interface MentionTexts {
  texts: MentionText[];
  oversizedSources: number;
}

export type TextReader = (absolutePath: string) => Promise<string>;

/** What the scan saw this pass; its `mtime` and `size` decide whether a cached body still holds. */
export interface BodyScan {
  files: ReadonlyMap<string, WorkspaceFile>;
  full: boolean;
}

interface CachedBody {
  mtime: string;
  size: number;
  body: string;
}

/** `previous` is the last pass; `next` is rebuilt from the surviving rows, so removed files drop out. */
export interface BodyCache {
  previous: ReadonlyMap<string, CachedBody>;
  next: Map<string, CachedBody>;
}

interface OwnerRow {
  path: string;
  ref: string;
  initiative: string;
}

interface MentionPass {
  activeRoot: string;
  source: BodyScan;
  cache: BodyCache;
  readText: TextReader;
}

const bodyCaches = new WeakMap<WorkspaceGraph, BodyCache['next']>();

export function openBodyCache(caches: typeof bodyCaches, graph: WorkspaceGraph): BodyCache {
  return { previous: caches.get(graph) ?? new Map(), next: new Map() };
}

/** A `read` that resolves null failed, and is never cached. */
export async function cachedBody(
  relativePath: string,
  source: BodyScan,
  cache: BodyCache,
  read: () => Promise<string | null>,
): Promise<string> {
  const file = source.files.get(relativePath);
  const hit = cache.previous.get(relativePath);
  if (!source.full && file && hit && hit.mtime === file.mtime && hit.size === file.size) {
    cache.next.set(relativePath, hit);
    return hit.body;
  }
  const body = await read();
  if (file && body !== null) {
    cache.next.set(relativePath, { mtime: file.mtime, size: file.size, body });
  }
  return body ?? '';
}

/** The body, not the file: frontmatter is metadata, and `mentions` is defined over prose. */
export async function readBody(absolutePath: string, readText: TextReader): Promise<string | null> {
  let text: string;
  try {
    text = await readText(absolutePath);
  } catch {
    return null;
  }
  // Unparseable frontmatter is a property of the content, so its empty body is cached like any other.
  try {
    return parseFrontmatter(text).content;
  } catch {
    return '';
  }
}

/** Source bodies and task text, cached per graph for the same reason note bodies are. */
export async function collectMentionTexts(
  activeRoot: string,
  graph: WorkspaceGraph,
  source: BodyScan,
  readText: TextReader,
): Promise<MentionTexts> {
  const sources = graph.db
    .prepare<[], OwnerRow>(
      "SELECT path, source_ref AS ref, initiative FROM source WHERE path LIKE '%.md' ORDER BY path",
    )
    .all();
  const tasks = graph.db
    .prepare<[], OwnerRow>(
      'SELECT path, task_ref AS ref, initiative FROM workspace_task ORDER BY path',
    )
    .all();
  const cache = openBodyCache(bodyCaches, graph);
  const pass = { activeRoot, source, cache, readText };
  const sourceTexts = await Promise.all(sources.map((row) => readSourceText(pass, row)));
  const taskTexts = await Promise.all(tasks.map((row) => readTaskRow(pass, row)));
  bodyCaches.set(graph, cache.next);
  return {
    texts: [...sourceTexts.filter((text) => text !== 'oversized'), ...taskTexts],
    oversizedSources: sourceTexts.filter((text) => text === 'oversized').length,
  };
}

/** The size comes from the scan, so an oversized source is counted on every pass and never read. */
async function readSourceText(pass: MentionPass, row: OwnerRow): Promise<MentionText | 'oversized'> {
  if ((pass.source.files.get(row.path)?.size ?? 0) > MAX_SOURCE_BYTES) return 'oversized';
  const body = await cachedBody(row.path, pass.source, pass.cache, () =>
    readBody(toAbsolute(pass.activeRoot, row.path), pass.readText),
  );
  return { ref: row.ref, initiative: row.initiative, body };
}

async function readTaskRow(pass: MentionPass, row: OwnerRow): Promise<MentionText> {
  const body = await cachedBody(row.path, pass.source, pass.cache, () =>
    readTaskText(toAbsolute(pass.activeRoot, row.path), pass.readText),
  );
  return { ref: row.ref, initiative: row.initiative, body };
}

const TaskTextSchema = z.object({
  title: z.string().optional(),
  done_when: z.string().optional(),
  notes: z.string().optional(),
});

async function readTaskText(absolutePath: string, readText: TextReader): Promise<string | null> {
  try {
    const parsed = TaskTextSchema.parse(YAML.parse(await readText(absolutePath)));
    return [parsed.title, parsed.done_when, parsed.notes].filter(Boolean).join('\n');
  } catch {
    return null;
  }
}
