import nodePath from 'node:path';
import { ConfigError } from '../errors.js';
import { getActiveRoot } from '../utils/paths.js';
import { lintAll, lintHashes, type LintFinding } from '../lint/index.js';
import { loadTasks } from '../bootstrap/load.js';
import { loadNotesFromDir } from '../notes/note-file.js';
import { NOTE_TITLE_MAX_LENGTH } from '../schemas/note.js';
import { HumanOnlyUnreadableError, loadHumanOnlyInitiatives } from '../sessions/charter.js';
import { sweepAllLeases, type LeaseSweepResult } from '../sessions/lease.js';
import { listShownSlugs, type Shown } from '../sessions/visibility.js';
import { openGraph, type WorkspaceGraph } from '../session-index/graph.js';
import { checkWorkspaceIndex, type WorkspaceIndexHealth } from '../workspace-index/doctor.js';
import {
  deriveOpenLoops,
  findSessionIssues,
  type DanglingKind,
  type DanglingResolve,
  type MalformedSession,
} from '../sessions/open-loops.js';
import { RESERVED_MINER_KEYS } from '../commands/_miner-redact.js';
import type { DoctorCheck, DoctorDeps } from './index.js';

/** Each rejection kind has a different remedy, so each gets its own sentence. */
const DANGLING_REMEDY: Record<DanglingKind, string> = {
  missing: 'no such next_step — fix or drop the ref',
  'not-prior':
    'target session ended at or after the resolver, so the close was rejected — re-file the resolve from a later session',
  self: 'a session cannot resolve its own loop — resolve it from a later session',
};

function describeDangling(kind: DanglingKind, entries: string[]): string {
  return `${DANGLING_REMEDY[kind]}: ${entries.join(', ')}`;
}

function openLoopsCheck(byKind: Map<DanglingKind, string[]>): DoctorCheck {
  if (byKind.size === 0) {
    return { name: 'open-loops', status: 'ok', detail: 'no dangling resolves' };
  }
  const parts = [...byKind.entries()].map(([kind, refs]) => describeDangling(kind, refs));
  return { name: 'open-loops', status: 'warn', detail: parts.join('; ') };
}

function taskRefsCheck(entries: string[]): DoctorCheck {
  if (entries.length === 0) {
    return { name: 'task-refs', status: 'ok', detail: 'every next_steps task ref resolves' };
  }
  return {
    name: 'task-refs',
    status: 'warn',
    // Mirrors dangling resolves, but for the other half of the ledger: unlike
    // a bad `resolves` ref, a bad `next_steps` ref is never rejected — the
    // loop just stays open and silent forever.
    detail: `next_steps reference a task that does not exist: ${entries.join('; ')}`,
  };
}

/** `kind: 'task'` open loops whose `ref` names no task in this initiative. */
async function collectBadTaskRefs(
  slug: string,
  initiativeDir: string,
  now: Date,
): Promise<string[]> {
  const { tasks } = await loadTasks(initiativeDir);
  const taskIds = new Set(tasks.map((t) => t.id));
  const loops = await deriveOpenLoops(initiativeDir, { now, tasks });
  const bad: string[] = [];
  for (const loop of loops) {
    if (loop.kind !== 'task' || loop.targetRef === undefined) continue;
    if (taskIds.has(loop.targetRef)) continue;
    bad.push(
      `${slug}/sessions/${loop.sessionFile}.md ${loop.ref} -> ${loop.targetRef} (no such task)`,
    );
  }
  return bad;
}

function sessionFilesCheck(malformed: string[]): DoctorCheck {
  if (malformed.length === 0) {
    return { name: 'session-files', status: 'ok', detail: 'every session file parses' };
  }
  return {
    name: 'session-files',
    status: 'warn',
    // These files are invisible in the ledger: their loops vanish and the loops
    // they closed come back. Only this check can surface them.
    detail: `${malformed.length} session file(s) unreadable — their loops are missing from the ledger: ${malformed.join('; ')}`,
  };
}

/**
 * Walk every initiative once and report both integrity signals derivation
 * cannot express in the ledger: rejected `resolves` and unparseable sessions.
 */
export async function checkSessions(deps: DoctorDeps): Promise<DoctorCheck[]> {
  const activeRoot = deps.activeRoot ?? getActiveRoot();
  const slugs = await listShownSlugs(activeRoot, deps.shown);
  const byKind = new Map<DanglingKind, string[]>();
  const malformed: string[] = [];
  const badTaskRefs: string[] = [];
  const now = new Date();
  for (const slug of slugs) {
    const initiativeDir = nodePath.join(activeRoot, slug);
    const issues = await findSessionIssues(initiativeDir);
    for (const entry of issues.dangling) collectDangling(byKind, slug, entry);
    for (const entry of issues.malformed) malformed.push(describeMalformed(slug, entry));
    badTaskRefs.push(...(await collectBadTaskRefs(slug, initiativeDir, now)));
  }
  return [openLoopsCheck(byKind), sessionFilesCheck(malformed), taskRefsCheck(badTaskRefs)];
}

function collectDangling(
  byKind: Map<DanglingKind, string[]>,
  slug: string,
  entry: DanglingResolve,
): void {
  const line = `${slug}/sessions/${entry.sessionFile}.md resolves ${entry.ref}`;
  const existing = byKind.get(entry.kind);
  if (existing) existing.push(line);
  else byKind.set(entry.kind, [line]);
}

function describeMalformed(slug: string, entry: MalformedSession): string {
  return `${slug}/sessions/${entry.file} (${entry.reason})`;
}

function noteTitlesCheck(entries: string[]): DoctorCheck {
  if (entries.length === 0) {
    return {
      name: 'note-titles',
      status: 'ok',
      detail: `every note title is at most ${NOTE_TITLE_MAX_LENGTH} characters`,
    };
  }
  return {
    name: 'note-titles',
    status: 'warn',
    // `note.add` rejects these now, so anything here predates the bound: the
    // read path stays permissive on purpose, and this is the only place those
    // notes get named.
    detail:
      `note title longer than ${NOTE_TITLE_MAX_LENGTH} characters ` +
      `(rename the title in the file's frontmatter): ${entries.join('; ')}`,
  };
}

/** Notes whose stored title exceeds the write-time bound. */
export async function checkNoteTitles(deps: DoctorDeps): Promise<DoctorCheck> {
  const activeRoot = deps.activeRoot ?? getActiveRoot();
  const slugs = await listShownSlugs(activeRoot, deps.shown);
  const overlong: string[] = [];
  for (const slug of slugs) {
    const { notes } = await loadNotesFromDir(nodePath.join(activeRoot, slug));
    for (const note of notes) {
      if (note.frontmatter.title.length <= NOTE_TITLE_MAX_LENGTH) continue;
      overlong.push(
        `${slug}/sources/notes/${note.filename} (${note.frontmatter.title.length} chars)`,
      );
    }
  }
  return noteTitlesCheck(overlong);
}

/**
 * Session leases under `<activeRoot>/.sessions/` (CC-9).
 *
 * Dead leases are swept by whoever next bootstraps the initiative, so this is
 * mostly a visibility check — but a directory that cannot be pruned means the
 * sibling warning would eventually fire on every launch forever, and that is
 * worth naming before the operator starts ignoring the warning. Never `fail`:
 * leases are advisory, and an install is not broken because one is stuck.
 */
export async function checkLeases(deps: DoctorDeps): Promise<DoctorCheck> {
  const activeRoot = deps.activeRoot ?? getActiveRoot();
  const result = await (deps.sweepLeases ?? sweepAllLeases)(activeRoot);
  const counts = `${result.live} live, ${result.pruned} pruned`;
  if (result.error) {
    return {
      name: 'session-leases',
      status: 'warn',
      detail: `${describeSweepFailure(activeRoot, result, deps.shown)} — stale leases will keep warning every bootstrap`,
    };
  }
  return { name: 'session-leases', status: 'ok', detail: counts };
}

/**
 * An fs error message carries the failing path, so under an initiative the caller may not see,
 * the failure is reported as a count and the message is dropped (TP-5747).
 */
function describeSweepFailure(activeRoot: string, result: LeaseSweepResult, shown: Shown): string {
  if (result.failedSlug !== undefined && !shown(result.failedSlug)) {
    return 'could not sweep the leases of 1 initiative hidden from this caller';
  }
  return `could not sweep ${nodePath.join(activeRoot, '.sessions')} (${result.error})`;
}

/** An indexed path is relative to the active root, so its first segment is the initiative it sits in. */
function pathShown(shown: Shown): (relativePath: string) => boolean {
  return (relativePath) => shown(relativePath.split('/')[0] ?? null);
}

function artifactHashesCheck(drifted: string[]): DoctorCheck {
  if (drifted.length === 0) {
    return {
      name: 'artifact-hashes',
      status: 'ok',
      detail: 'no hand-edits detected in tracked structured artifacts',
    };
  }
  return {
    name: 'artifact-hashes',
    status: 'warn',
    detail: `hand-edited outside active-work: ${drifted.join('; ')}`,
  };
}

function workspaceIndexCheck(health: WorkspaceIndexHealth | null): DoctorCheck {
  if (health === null) {
    return { name: 'workspace-index', status: 'ok', detail: 'no index built yet' };
  }
  if (health.missing.length === 0) {
    return {
      name: 'workspace-index',
      status: 'ok',
      detail: `${health.checked} indexed refs all resolve to a file that opens`,
    };
  }
  return {
    name: 'workspace-index',
    status: 'warn',
    // Brain's whole failure, made visible: 5,013 of 5,065 notes detached on one
    // directory move and nothing noticed, because nothing checked.
    detail:
      `${health.missing.length} of ${health.checked} indexed refs point at a file that no longer opens ` +
      `(run \`active-work miner refresh\`): ${health.missing.slice(0, 5).join('; ')}`,
  };
}

/** Indexed refs whose file is gone (TP-24). Absent index is not a fault — it is rebuildable. */
export async function checkWorkspaceIndexRefs(deps: DoctorDeps): Promise<DoctorCheck> {
  const activeRoot = deps.activeRoot ?? getActiveRoot();
  let graph: WorkspaceGraph;
  try {
    graph = openGraph();
  } catch (err) {
    // A graph from a newer active-work is a fault to report, not an index to rebuild.
    if (err instanceof ConfigError)
      return { name: 'workspace-index', status: 'fail', detail: err.message };
    return workspaceIndexCheck(null);
  }
  try {
    return workspaceIndexCheck(await checkWorkspaceIndex(graph, activeRoot, pathShown(deps.shown)));
  } finally {
    graph.db.close();
  }
}

/** Structured artifacts (tasks/*.yml, artifacts.yml, brief.md) whose content no longer matches the last CLI write (AW-66). */
export async function checkArtifactHashes(deps: DoctorDeps): Promise<DoctorCheck> {
  const activeRoot = deps.activeRoot ?? getActiveRoot();
  const slugs = await listShownSlugs(activeRoot, deps.shown);
  const drifted: string[] = [];
  for (const slug of slugs) {
    const findings = await lintHashes(slug, nodePath.join(activeRoot, slug));
    drifted.push(...findings.map((f) => `${slug}/${f.file}`));
  }
  return artifactHashesCheck(drifted);
}


/** Initiatives created before `new` refused reserved miner keys; the miner would read them as its own buckets (TP-5782). */
export async function checkReservedSlugs(deps: DoctorDeps): Promise<DoctorCheck> {
  const activeRoot = deps.activeRoot ?? getActiveRoot();
  const slugs = await listShownSlugs(activeRoot, deps.shown);
  const reserved = slugs.filter((slug) => RESERVED_MINER_KEYS.has(slug));
  if (reserved.length === 0) {
    return { name: 'reserved-slugs', status: 'ok', detail: 'no initiative slug is a reserved miner key' };
  }
  return {
    name: 'reserved-slugs',
    status: 'warn',
    detail:
      'initiative slug is reserved as a miner report key ' +
      `(rename the initiative directory): ${reserved.join(', ')}`,
  };
}

/**
 * While the charter is unreadable agents are shown nothing, and the owner, who still sees
 * everything, gets no other sign of it. The detail carries the reason only: the charter's path
 * runs through an initiative directory.
 */
export async function checkCharter(deps: DoctorDeps): Promise<DoctorCheck> {
  try {
    await (deps.loadHumanOnly ?? loadHumanOnlyInitiatives)(deps.activeRoot ?? getActiveRoot());
  } catch (err) {
    if (!(err instanceof HumanOnlyUnreadableError)) throw err;
    return {
      name: 'charter',
      status: 'warn',
      detail: `the autonomy charter cannot be read (${err.reason}), so every initiative is withheld from agents`,
    };
  }
  return { name: 'charter', status: 'ok', detail: 'the autonomy charter is readable' };
}

function lintCheck(findings: LintFinding[]): DoctorCheck {
  if (findings.length === 0) return { name: 'lint', status: 'ok', detail: 'no lint findings' };
  const lines = findings.map((f) => `${f.slug}/${f.file} ${f.message}`);
  return { name: 'lint', status: 'warn', detail: lines.join('; ') };
}

/** An fs error message carries a path, possibly under a withheld initiative, so only its code is kept. */
export async function checkLint(deps: DoctorDeps): Promise<DoctorCheck> {
  const activeRoot = deps.activeRoot ?? getActiveRoot();
  try {
    return lintCheck(await lintAll({ activeRoot, shown: deps.shown }));
  } catch (err) {
    const code = err instanceof Error && 'code' in err ? String(err.code) : 'unknown error';
    return { name: 'lint', status: 'warn', detail: `the lint could not run (${code})` };
  }
}
