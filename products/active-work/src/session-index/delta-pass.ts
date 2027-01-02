import {
  discoverTranscripts,
  transcriptFromPath,
  type DiscoveredTranscript,
  type TranscriptRoot,
} from '@titan-design/session-read';
import {
  allTaskIds,
  enrichTasks,
  indexTranscript,
  rollupSessions,
  rollupYielding,
} from '@titan-design/session-graph';
import type { WorkspaceGraph } from './graph.js';
import type { DrainedDirtySet } from './dirty-set.js';
import { taskResolver } from './tasks.js';
import { snapshotOffsets } from './episodes.js';
import { clearDocumentFrequency } from '../search/document-frequency.js';
import { bytesAdvanced, dbBytes, lapTimer, rowsWrittenCounter } from './pass-metrics.js';
import type { RefreshSummary } from './refresh.js';
import type { RefreshSteps } from './refresh-steps.js';

type IndexStatus = 'indexed' | 'unchanged' | 'rewound' | 'missing' | 'quarantined';

/** An unknown root only re-checks rows modified this recently; older ones are settled. */
const UNKNOWN_ROOT_WINDOW_MS = 24 * 60 * 60 * 1000;

interface DeltaPassOptions {
  graph: WorkspaceGraph;
  transcripts: readonly DiscoveredTranscript[];
  yieldPoint: () => Promise<void>;
  taskRoot?: string;
  episodeLimit?: number;
  /** The caller saw the active root change; otherwise the workspace half is skipped. */
  activeRootChanged?: boolean;
  activeRoot?: string;
  skipWorkspace?: boolean;
  /** Called once scan and rollup have committed, before the episode step. */
  onIndexed?: () => void;
  /** The refresh lock's signal; `yieldPoint` must also reject once it aborts. */
  signal?: AbortSignal;
  steps: RefreshSteps;
}

/**
 * The files an unknown root might hide changes in: every file with no row, plus
 * rows modified inside the window. Discovery only lists directories; nothing is
 * statted here, so settled rows cost no I/O.
 */
export async function unknownRootCandidates(
  graph: WorkspaceGraph,
  { root, account }: TranscriptRoot,
  now: number = Date.now(),
): Promise<DiscoveredTranscript[]> {
  const listed = await discoverTranscripts(root);
  return listed
    .map((transcript) => ({ ...transcript, account }))
    .filter((transcript) => {
      const row = graph.transcripts.get(transcript.displayPath);
      if (!row?.fileMtime) return true;
      return now - Date.parse(row.fileMtime) <= UNKNOWN_ROOT_WINDOW_MS;
    });
}

/** Turn a drained dirty set into the transcripts to visit, deduplicated by path. */
export async function transcriptsFromDirty(
  graph: WorkspaceGraph,
  drained: DrainedDirtySet,
  roots: readonly TranscriptRoot[],
  now: number = Date.now(),
): Promise<DiscoveredTranscript[]> {
  const byPath = new Map<string, DiscoveredTranscript>();
  for (const absolute of drained.paths) {
    const transcript = transcriptFromPath(absolute, roots);
    if (transcript) byPath.set(transcript.absolutePath, transcript);
  }
  for (const root of roots.filter(({ root }) => drained.unknownRoots.includes(root))) {
    for (const transcript of await unknownRootCandidates(graph, root, now)) {
      byPath.set(transcript.absolutePath, transcript);
    }
  }
  return [...byPath.values()];
}

const NO_PRESERVED = { restored: 0, merged: 0, skipped: 0 };

/**
 * Index each transcript in turn. A throw mid-scan (a shutdown abort at the
 * yield point) still rolls up the sessions already committed: their offsets
 * have advanced, so no later delta pass would revisit them (TP-791). Not once
 * `signal` aborts: the lock is lost. The next full pass rolls up turns left open;
 * a closed turn that gained rows stays stale until its session is next touched.
 */
async function scanTranscripts(
  graph: WorkspaceGraph,
  transcripts: readonly DiscoveredTranscript[],
  yieldPoint: () => Promise<void>,
  signal: AbortSignal | undefined,
): Promise<{ counts: Record<IndexStatus, number>; touched: string[]; facts: number }> {
  const counts = { indexed: 0, unchanged: 0, rewound: 0, missing: 0, quarantined: 0 };
  const touched: string[] = [];
  let facts = 0;
  try {
    for (const transcript of transcripts) {
      const outcome = await indexTranscript(graph, transcript, { signal });
      counts[outcome.status] += 1;
      facts += outcome.facts;
      touched.push(...outcome.sessionIds);
      await yieldPoint();
    }
  } catch (err) {
    if (!signal?.aborted) rollupSessions(graph, touched);
    throw err;
  } finally {
    if (counts.indexed + counts.rewound > 0) clearDocumentFrequency(graph.db.name);
  }
  return { counts, touched, facts };
}

/**
 * Index only `transcripts`, roll up the sessions they touched and enrich new
 * tasks. Skips what a full pass does over the whole corpus: facet backfill,
 * reconcile, PR outcomes, review rounds, missing-row marking, preserved-row
 * replay and the quarantine report.
 */
export async function runDeltaPass(options: DeltaPassOptions): Promise<RefreshSummary> {
  const { graph, transcripts, yieldPoint, steps, signal } = options;
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const offsetsBefore = snapshotOffsets(graph);
  const rowsWritten = rowsWrittenCounter(graph.db);
  const lap = lapTimer();
  const phases: Record<string, number> = {};
  const tasksBefore = new Set(allTaskIds(graph));
  const { counts, touched, facts } = await scanTranscripts(graph, transcripts, yieldPoint, signal);
  phases.scan = lap();
  const turnsRolledUp = await rollupYielding(graph, touched, yieldPoint, signal);
  const newTasks = allTaskIds(graph).filter((id) => !tasksBefore.has(id));
  const tasks = await enrichTasks(graph, taskResolver(options.taskRoot), newTasks, signal);
  phases.rollup = lap();
  options.onIndexed?.();
  const episodes = await steps.refreshEpisodes(
    graph,
    offsetsBefore,
    options.episodeLimit,
    yieldPoint,
    false,
    steps.writeEpisodes,
  );
  phases.episodes = lap();
  const workspace =
    options.activeRootChanged && !options.skipWorkspace
      ? await steps.refreshWorkspace(graph, { activeRoot: options.activeRoot ?? options.taskRoot, signal })
      : null;
  phases.workspace = lap();
  return {
    kind: 'delta',
    startedAt,
    durationMs: Date.now() - started,
    transcripts: transcripts.length,
    scanned: transcripts.length,
    filesOpened: counts.indexed + counts.rewound + counts.quarantined,
    bytesRead: bytesAdvanced(offsetsBefore, snapshotOffsets(graph)),
    rowsWritten: rowsWritten(),
    dbBytes: dbBytes(graph.db),
    phases,
    ...counts,
    reconciledMissing: 0,
    facetsBackfilled: 0,
    facetBacklog: 0,
    ...episodes,
    factsAdded: facts,
    turnsRolledUp,
    tasksRequested: tasks.requested,
    tasksApplied: tasks.applied,
    prsPolled: 0,
    workspace,
    preserved: NO_PRESERVED,
    errors: tasks.failed ? [`tasks: ${tasks.error ?? 'resolver failed'}`] : [],
  };
}
