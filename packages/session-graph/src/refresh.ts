import { promises as fs } from "node:fs";
import { hasTable, type WatermarkAdvance } from "@titan-design/store-sqlite";
import os from "node:os";
import { contentHash, resumePoint } from "@titan-design/locator";
import { TranscriptParseError, expandHome, extractTranscript, type DiscoveredTranscript } from "@titan-design/session-read";
import { deltaSteps, runSteps, runStepsYielding, type WriteStep } from "./apply.js";
import { advanceFacet, backfillFacets } from "./facet.js";
import { allSessionIds, type SessionGraph } from "./graph.js";
import { enrichPrs, type PrEnrichment, type PrResolver } from "./outcomes.js";
import { resolveOrigins, type OriginEnrichment, type OriginResolver } from "./origin.js";
import { purgeTranscript } from "./purge.js";
import { projectReviewRounds, type ReviewerProfilePredicate, type ReviewProjection } from "./review-rounds.js";
import { reconcile, rollupSessions, rollupYielding, type ReconcileCounts } from "./rollup.js";
import { allTaskIds, enrichTasks, NO_ENRICHMENT, type TaskEnrichment, type TaskResolver } from "./tasks.js";
import { parseDescriptorPath } from "./stored-json.js";

type ExtractedDelta = Awaited<ReturnType<typeof extractTranscript>>;

export interface IndexOptions {
  /** Re-hash the already-read prefix to catch same-length rewrites. O(file), so opt in. */
  verifyHash?: boolean;
  /** Store a whole-file content hash for durability reporting. O(file), so opt in. */
  withContentHash?: boolean;
  /** Fill task title, initiative and present status from the caller's store. Absent means transcripts alone. */
  resolveTasks?: TaskResolver;
  /** Record who launched each session. Runs once per `refreshCorpus` pass, never per transcript. Absent means no origin rows. */
  resolveOrigins?: OriginResolver;
  /** Fill PR state, merge, close and review rounds from the caller's forge. Runs once per `refreshCorpus` pass. Absent means transcripts alone. */
  resolvePrs?: PrResolver;
  /** Index prompts the host labels `promptSource: "sdk"`: spawned agents' briefs, and `claude -p` runs a person typed. Default false. */
  indexSdkPrompts?: boolean;
  /** Store `tool_input` and `tool_result` search spans. Default false. */
  indexToolSpans?: boolean;
  /** Store `context_block` audit rows. Default false. Turning it on later fills only bytes read after that; a rebuild fills the rest. */
  contextBlocks?: boolean;
  /** Awaited between bounded synchronous steps so a daemon caller can hand the event loop to readers. Absent, each step runs in one go. */
  yieldPoint?: () => Promise<void>;
  /**
   * Aborts when the caller may no longer write, such as when it lost its lock. The pass then rejects
   * before its next write. A throwing `yieldPoint` is milder: it still rolls up what it indexed.
   */
  signal?: AbortSignal;
}

export interface RefreshOptions extends IndexOptions {
  /** Which sender profiles' chat verdicts count toward review rounds. Defaults to `reviewer` and `*-reviewer`. */
  isReviewerProfile?: ReviewerProfilePredicate;
  /** Roll up every session, not just the ones this pass touched. */
  full?: boolean;
  /** Stale audit facets re-extracted per pass (default 40). `Infinity` clears the backlog. */
  facetLimit?: number;
  /** What a leading `~` in a stored source key means when checking for vanished files. Defaults to the OS home directory. */
  homeDir?: string;
  /** Source keys known to exist this pass even when not visited, such as a sealed transcript the caller skipped. */
  present?: Iterable<string>;
}

export type TranscriptOutcome =
  | { status: "unchanged" | "indexed" | "rewound"; transcriptId: number; sessionIds: string[]; facts: number; tasks: TaskEnrichment }
  | { status: "missing" | "quarantined"; transcriptId: number; sessionIds: string[]; facts: 0; tasks: TaskEnrichment; reason: string };

/**
 * Bring one transcript up to date: read from its watermark (or byte 0 after a
 * rewrite), then apply the delta and advance the watermark in one transaction. A malformed line
 * quarantines the transcript instead of poisoning the pass.
 */
export async function indexTranscript(graph: SessionGraph, transcript: DiscoveredTranscript, options: IndexOptions = {}): Promise<TranscriptOutcome> {
  const { signal } = options;
  signal?.throwIfAborted();
  const row = graph.transcripts.ensure(transcript.displayPath);
  const entry = { path: transcript.displayPath, lastByteOffset: row.lastOffset, prefixHash: row.prefixHash, mtime: row.fileMtime };
  const point = await resumePoint(entry, transcript.absolutePath, { verifyHash: options.verifyHash });
  signal?.throwIfAborted();
  const base = { transcriptId: row.sourceId, sessionIds: [] as string[], tasks: NO_ENRICHMENT };
  if (point.state === "missing") {
    graph.transcripts.markStatus(transcript.displayPath, "missing", "source file no longer exists");
    return { ...base, status: "missing", facts: 0, reason: "source file no longer exists" };
  }
  if (point.state === "unchanged") {
    // A file that vanished and came back unchanged resumes at EOF, so there are no
    // bytes to read and `advance()` — the only writer of status 'ok' — never runs,
    // stranding the row on 'missing' forever. Clear it here rather than forcing a
    // re-read, which would rewrite the prefix hash from a zero-byte delta.
    // Quarantine is deliberately not cleared: the same bytes still will not parse.
    if (row.status === "missing") graph.transcripts.markStatus(transcript.displayPath, "ok", null);
    return { ...base, status: "unchanged", facts: 0 };
  }

  try {
    const delta = await extractTranscript(transcript.absolutePath, {
      fromByteOffset: point.start,
      priorPrefixHash: point.state === "rewritten" ? null : row.prefixHash,
      subagentId: transcript.subagentId,
      toolSpans: options.indexToolSpans ?? false,
      contextBlocks: options.contextBlocks ?? false,
    });
    signal?.throwIfAborted();
    // Two ways to learn a transcript was rewritten, and both must purge. `resumePoint`
    // catches a file that shrank; `extractTranscript` re-hashes the prefix it was asked
    // to skip and restarts from zero on its own when the bytes moved — a rotation that
    // left the file the same length or longer. Ignoring its answer replays the whole
    // file onto rows that were never removed, which is the accumulation purge exists
    // to prevent, reached by a different road.
    const rewound = point.state === "rewritten" || delta.restartedFromZero;
    // Every await comes before the write: a stop between the rows and the watermark would make
    // the next pass apply the same bytes again and double the session counters.
    const watermark = await nextWatermark(transcript.absolutePath, delta, options.withContentHash ?? false);
    signal?.throwIfAborted();
    const handedOff = await writeTranscript(graph, transcript, { transcriptId: row.sourceId, from: rewound ? 0 : point.start, rewound, delta, watermark }, options);
    const sessionIds = [...handedOff, ...delta.sessions.map((s) => s.sessionId)];
    const taskIds = delta.tasks.map((t) => t.taskId);
    const tasks = taskIds.length > 0 ? await enrichTasks(graph, options.resolveTasks, taskIds, signal) : NO_ENRICHMENT;
    return { ...base, sessionIds, tasks, status: rewound ? "rewound" : "indexed", facts: delta.facts.length };
  } catch (err) {
    if (!(err instanceof TranscriptParseError)) throw err;
    signal?.throwIfAborted();
    graph.transcripts.markStatus(transcript.displayPath, "quarantined", err.message);
    return { ...base, status: "quarantined", facts: 0, reason: err.message };
  }
}

interface TranscriptWrite {
  transcriptId: number;
  /** First byte the delta covers. */
  from: number;
  rewound: boolean;
  delta: ExtractedDelta;
  watermark: WatermarkAdvance;
}

async function nextWatermark(absolutePath: string, delta: ExtractedDelta, withContentHash: boolean): Promise<WatermarkAdvance> {
  const stat = await fs.stat(absolutePath);
  return {
    lastOffset: delta.lastByteOffset,
    prefixHash: delta.prefixHash,
    fileSize: stat.size,
    fileMtime: stat.mtime.toISOString(),
    contentHash: withContentHash ? await contentHash(absolutePath) : null,
  };
}

/** Purge, rows, facet and watermark commit together or not at all. Returns the sessions a purge handed to another transcript. */
async function writeTranscript(graph: SessionGraph, transcript: DiscoveredTranscript, write: TranscriptWrite, options: IndexOptions): Promise<string[]> {
  const { transcriptId, delta } = write;
  const source = { account: transcript.account, indexSdkPrompts: options.indexSdkPrompts };
  const handedOff: string[] = [];
  function* steps(): Generator<WriteStep> {
    // After extraction, never before: a parse failure quarantines the transcript,
    // and purging first would destroy rows we could then no longer rebuild.
    if (write.rewound) yield () => void handedOff.push(...purgeTranscript(graph, transcriptId));
    yield* deltaSteps(graph, transcriptId, delta, source);
    yield () => {
      advanceFacet(graph.db, transcriptId, write.from, delta.lastByteOffset);
      graph.transcripts.advance(transcript.displayPath, write.watermark);
    };
  }
  if (options.yieldPoint) await runStepsYielding(graph.db, steps(), options.yieldPoint, options.signal);
  else runSteps(graph.db, steps());
  return handedOff;
}

export interface RefreshSummary {
  transcripts: number;
  indexed: number;
  unchanged: number;
  rewound: number;
  missing: number;
  quarantined: number;
  facts: number;
  turnsRolledUp: number;
  reconciled: ReconcileCounts;
  tasks: TaskEnrichment;
  origins: OriginEnrichment;
  prs: PrEnrichment;
  reviews: ReviewProjection;
  markedMissing: number;
  facetsBackfilled: number;
  /** Transcripts whose audit facet is still stale after this pass. */
  facetBacklog: number;
}

/**
 * One pass over a corpus: index every transcript, re-extract a bounded batch of
 * stale audit facets, roll up the sessions that changed, resolve session
 * origins, reconcile cross-transcript observations, resolve PR outcomes,
 * project review rounds, enrich tasks, and mark rows whose source file is gone. Idempotent: a second pass over unchanged
 * files changes nothing.
 *
 * The resolver is hoisted out of the per-transcript loop and run once over the
 * whole task table, so a corpus of N transcripts costs one resolver call rather
 * than N, and a task whose store row changed refreshes even when no transcript
 * did. That bounds staleness to one pass.
 */
export async function refreshCorpus(graph: SessionGraph, transcripts: readonly DiscoveredTranscript[], options: RefreshOptions = {}): Promise<RefreshSummary> {
  const { resolveTasks, resolveOrigins: originResolver, resolvePrs, isReviewerProfile, full, facetLimit, homeDir, present, ...perTranscript } = options;
  const { yieldPoint, signal } = perTranscript;
  const pause = async (): Promise<void> => {
    await yieldPoint?.();
    signal?.throwIfAborted();
  };
  const { counts, touched, facts } = await indexAll(graph, transcripts, perTranscript, pause);
  // The backfill deletes and rewrites `context_block`, so it must follow the same policy as the forward read.
  const facets = await backfillFacets(graph, transcripts, { limit: facetLimit, contextBlocks: perTranscript.contextBlocks, signal });
  touched.push(...facets.sessionIds);
  const rollupIds = full ? allSessionIds(graph) : touched;
  const turnsRolledUp = yieldPoint ? await rollupYielding(graph, rollupIds, yieldPoint, signal) : rollupSessions(graph, rollupIds);
  // Before reconcile, so a worker's subagent row gets its ended_at in the same pass.
  const origins = await resolveOrigins(graph, originResolver, signal);
  await pause();
  const reconciled = reconcile(graph);
  await pause();
  // After reconcile, so a merge a transcript witnessed is already sticky when the forge answers.
  const prs = await enrichPrs(graph, resolvePrs, signal);
  const reviews = projectReviewRounds(graph, { isReviewerProfile });
  await pause();
  const tasks = await enrichTasks(graph, resolveTasks, allTaskIds(graph), signal);
  const markedMissing = await markMissing(graph, transcripts, homeDir ?? os.homedir(), present, signal);
  const facetSummary = { facetsBackfilled: facets.backfilled, facetBacklog: facets.backlog };
  return { transcripts: transcripts.length, ...counts, facts, turnsRolledUp, reconciled, tasks, origins, prs, reviews, markedMissing, ...facetSummary };
}

async function indexAll(graph: SessionGraph, transcripts: readonly DiscoveredTranscript[], options: IndexOptions, pause: () => Promise<void>) {
  const counts = { indexed: 0, unchanged: 0, rewound: 0, missing: 0, quarantined: 0 };
  const touched: string[] = [];
  let facts = 0;
  for (const transcript of transcripts) {
    const outcome = await indexTranscript(graph, transcript, options);
    counts[outcome.status] += 1;
    facts += outcome.facts;
    touched.push(...outcome.sessionIds);
    await pause();
  }
  return { counts, touched, facts };
}

/** Rows absent from discovery are only nominated; an `fs.stat` decides, so an empty scan cannot condemn the corpus. */
async function markMissing(graph: SessionGraph, discovered: readonly DiscoveredTranscript[], homeDir: string, alsoPresent: Iterable<string> = [], signal?: AbortSignal): Promise<number> {
  const present = new Set([...discovered.map((t) => t.displayPath), ...alsoPresent]);
  const hasNormalized = hasTable(graph.db, "normalized_source");
  const byPath = new Map(discovered.map((t) => [t.displayPath, t.absolutePath]));
  let marked = 0;
  for (const row of graph.transcripts.list()) {
    if (row.status === "missing" || present.has(row.sourceKey)) continue;
    const normalized = hasNormalized ? graph.db.prepare<[number], { descriptor: string }>("SELECT descriptor FROM normalized_source WHERE transcript_id = ?").get(row.sourceId) : undefined;
    const absolute = normalized ? parseDescriptorPath(normalized.descriptor) : byPath.get(row.sourceKey) ?? row.sourceKey;
    if (await exists(expandHome(absolute, homeDir))) continue;
    signal?.throwIfAborted();
    graph.transcripts.markStatus(row.sourceKey, "missing", "source file no longer exists");
    marked += 1;
  }
  return marked;
}

async function exists(absolutePath: string): Promise<boolean> {
  try {
    await fs.stat(absolutePath);
    return true;
  } catch {
    return false;
  }
}
