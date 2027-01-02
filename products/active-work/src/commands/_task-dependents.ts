import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { CommandContext } from '../registry/index.js';
import { TaskSchema, type Task } from '../schemas/task.js';
import { listSlugsForCaller } from '../sessions/visibility.js';
import { mapConcurrent } from '../utils/map-concurrent.js';
import { getInitiativeDir } from '../utils/paths.js';
import { readYaml } from '../utils/yaml-io.js';

const READ_CONCURRENCY = 16;

interface TaskFile {
  slug: string;
  file: string;
}

async function unlessMissing<T>(read: Promise<T>, fallback: T): Promise<T> {
  try {
    return await read;
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'ENOENT') return fallback;
    throw err;
  }
}

async function taskFiles(slug: string): Promise<TaskFile[]> {
  const dir = path.join(getInitiativeDir(slug), 'tasks');
  const names = await unlessMissing(fs.readdir(dir), []);
  return names.filter((name) => name.endsWith('.yml')).map((name) => ({ slug, file: path.join(dir, name) }));
}

async function loadIfNaming({ slug, file }: TaskFile, id: string): Promise<(Task & { slug: string }) | undefined> {
  const text = await unlessMissing(fs.readFile(file, 'utf8'), '');
  if (!text.includes(id)) return undefined;
  const task = await unlessMissing(readYaml(file, TaskSchema), undefined);
  return task && { ...task, slug };
}

/**
 * Every task whose file text contains `id`, by priority. A CLI process has no parse cache, so parsing the
 * whole root costs seconds. The match is a substring (`TP-1` is inside `TP-12`): the caller checks the edges.
 */
export async function readTasksNaming(
  activeRoot: string,
  id: string,
  ctx: CommandContext,
): Promise<Array<Task & { slug: string }>> {
  const slugs = await listSlugsForCaller(activeRoot, ctx);
  const files = (await mapConcurrent(slugs, READ_CONCURRENCY, taskFiles)).flat();
  const loaded = await mapConcurrent(files, READ_CONCURRENCY, (file) => loadIfNaming(file, id));
  return loaded.filter((task) => task !== undefined).sort((a, b) => a.priority - b.priority);
}
