import { promises as fs } from 'node:fs';
import path from 'node:path';
import { getActiveRoot } from '../utils/paths.js';
import { visibilityFor, type Shown } from '../sessions/visibility.js';
import type { CommandContext } from '../registry/types.js';
import type {
  DiscoveryConfig,
  DiscoveryHit,
  DiscoveryResult,
  DiscoverySourceError,
} from './types.js';
import { discoverGitHub } from './github.js';
import { discoverGit } from './git.js';
import { discoverProjects } from './projects.js';
import { discoverClaudeSessions } from './claude.js';

/**
 * Run every discovery source the config asks for, aggregate hits, then
 * cross-reference against the set of known initiative slugs sitting in
 * `<activeRoot>/*` and suppress anything already triaged via
 * `<activeRoot>/.triaged.log`. A caller is served only the hits `visibilityFor`
 * shows it, so a non-owner gets no hit that matches no initiative, and a warning
 * counts what was withheld.
 */

export async function runDiscovery(
  config: DiscoveryConfig,
  ctx: Pick<CommandContext, 'caller' | 'warnings'>
): Promise<DiscoveryResult> {
  const allHits: DiscoveryHit[] = [];
  const allErrors: DiscoverySourceError[] = [];

  const githubRepos = config.github_repos ?? [];
  const localRepos = config.local_repos ?? [];
  const projectsRoot = config.projects_root ?? '';

  if (githubRepos.length > 0) {
    const r = await discoverGitHub(githubRepos);
    allHits.push(...r.hits);
    allErrors.push(...r.errors);
  }
  if (localRepos.length > 0) {
    const r = await discoverGit(localRepos);
    allHits.push(...r.hits);
    allErrors.push(...r.errors);
  }
  if (projectsRoot.length > 0) {
    const r = await discoverProjects(projectsRoot);
    allHits.push(...r.hits);
    allErrors.push(...r.errors);
  }
  // Claude session scanning is cheap and config-free, so always run it.
  const claude = await discoverClaudeSessions();
  allHits.push(...claude.hits);
  allErrors.push(...claude.errors);

  const activeRoot = getActiveRoot();
  const slugs = await loadSlugs(activeRoot);
  const suppressed = await loadTriagedRefs(activeRoot);

  const shown = await visibilityFor({ ...ctx, activeRoot });
  const candidates = allHits.filter((hit) => !suppressed.has(hit.ref));
  const hits = crossReference(candidates, slugs, shown);
  noteWithheld(ctx.warnings, candidates.length - hits.length);

  return { hits, errors: allErrors };
}

function crossReference(
  hits: DiscoveryHit[],
  slugs: string[],
  shown: Shown
): DiscoveryHit[] {
  const served: DiscoveryHit[] = [];
  for (const hit of hits) {
    const matches = matchSlugs(hit, slugs);
    // Every match, not just the stamped one: a shown slug can sit inside a hidden slug's path.
    if (!(matches.length > 0 ? matches : [null]).every((slug) => shown(slug))) continue;
    const match = matches[0];
    if (match) {
      hit.slug_match = match;
      hit.untracked = false;
    } else {
      hit.untracked = true;
    }
    served.push(hit);
  }
  return served;
}

/** A count only: naming a withheld hit would serve it. */
function noteWithheld(warnings: string[], withheld: number): void {
  if (withheld === 0) return;
  const noun = withheld === 1 ? 'hit' : 'hits';
  warnings.push(
    `${withheld} discovery ${noun} withheld from a non-owner caller; run \`active-work discover\` from the owner's own terminal to see them`
  );
}

async function loadSlugs(activeRoot: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(activeRoot, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name);
  } catch {
    return [];
  }
}

async function loadTriagedRefs(activeRoot: string): Promise<Set<string>> {
  const logPath = path.join(activeRoot, '.triaged.log');
  const refs = new Set<string>();
  try {
    const raw = await fs.readFile(logPath, 'utf8');
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      const parts = line.split('\t');
      // Format: <iso>\t<action>\t<ref>\t<extra>
      const ref = parts[2];
      if (ref) refs.add(ref);
    }
  } catch {
    // No log yet — nothing to suppress.
  }
  return refs;
}

function matchSlugs(hit: DiscoveryHit, slugs: string[]): string[] {
  const haystacks: string[] = [hit.ref.toLowerCase()];
  const cwd = hit.metadata?.cwd;
  if (typeof cwd === 'string') haystacks.push(cwd.toLowerCase());
  return slugs.filter((slug) => {
    const needle = slug.toLowerCase();
    return haystacks.some((h) => h.includes(needle));
  });
}

export type { DiscoveryConfig, DiscoveryHit, DiscoveryResult } from './types.js';
