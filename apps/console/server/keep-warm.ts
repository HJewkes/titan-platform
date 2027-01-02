import type { Logger } from "@titan-design/daemon";
import type { ActiveWork, ReadName, ReadResult } from "./active-work.js";
import { awaitingRefresh } from "./active-work-cache.js";
import { inFlightLimit } from "./bounded.js";
import type { RelaySource } from "./events-relay.js";
import type { GateStripReader } from "./gate-strip.js";
import type { EvidenceReader } from "./repo-evidence.js";
import type { ShepherdSource } from "./shepherd.js";
import { otherLiveTasks, readEvidence } from "./tasks.js";

/**
 * TP-6748: the live active-work daemon is an old build that stalls under load, so the primer's fan-outs (one brief read per
 * initiative, one strip per active PR) are held to this many upstream calls in flight.
 */
const MAX_IN_FLIGHT = 6;

/** The whole-tree active-work reads the owner's work, tasks and inbox pages open with. */
const WHOLE_TREE_READS: ReadonlyArray<readonly [ReadName, Record<string, unknown>]> = [
  ["inventory", {}],
  ["task.list", { all_initiatives: true }],
  ["artifact.list", { all_initiatives: true }],
];

interface KeepWarmSources {
  /** The cached client, so each read here fills the kept answer the pages are served. */
  activeWork: ActiveWork;
  /**
   * The inbox's kept needs.list and finished runs, so each read here fills what `inbox.list` is served; `shown` reads the
   * rows the default view shows, which keeps each merge row's lineage (TP-6751).
   */
  inbox: { factory?: { list(): Promise<unknown> }; finished: { read(): Promise<unknown> }; strips: Pick<GateStripReader, "warm">; shown(): Promise<unknown> };
  /** The active runs whose gate strips the inbox opens with. */
  shepherd: Pick<ShepherdSource, "list">;
  /** `work.tasks`' kept git and GitHub evidence for every repo the artifacts name (TP-6751); absent, none is primed. */
  evidence?: EvidenceReader;
  /**
   * Reads `coord.cards` once, so its merge times and titles are kept (TP-6756); absent, they are not primed. Its
   * active-work reads go through the `activeWork` it is handed, which shares the primer's limit.
   */
  cards?: (activeWork: ActiveWork) => Promise<void>;
  logger: Pick<Logger, "warn">;
}

interface KeepWarm {
  /** Reads every kept whole-tree answer once; never rejects. */
  prime(): Promise<void>;
  /** The upstream's stream reopened, so it may have restarted and lost its own kept reads: read this source's again. */
  reconnected(source: RelaySource): Promise<void>;
}

/**
 * TP-6749: one limit over every read the primer causes, since the daemon feels their sum. A slot is held until the
 * upstream answers, not until the cache serves its kept value.
 */
function limited(activeWork: ActiveWork): ActiveWork {
  const upstream = awaitingRefresh(activeWork);
  const slot = inFlightLimit(MAX_IN_FLIGHT);
  return { read: (command, args) => slot(() => upstream.read(command, args)) };
}

/**
 * TP-6703: the first page after a console or upstream restart paid every cold whole-tree read (seconds each), since nothing
 * read them until the owner did. The daemon primes them at serve start and on each reconnect, never inside the registry, so
 * a test that builds the registry reads no more than it did. A factory read also warms the factory's own kept leg.
 */
export function keepWarm({ activeWork, inbox, shepherd, evidence, cards, logger }: KeepWarmSources): KeepWarm {
  /** One for the daemon's life, so overlapping passes and the cards share it. */
  const reader = limited(activeWork);
  /** The portfolio reads every initiative's brief for its task prefix (TP-6746), so the primer reads each into the same kept answer. */
  const briefs = async (list: ReadResult<"list">): Promise<void> => {
    const slugs = list.sections.flatMap((section) => section.items.map((item) => item.slug));
    const settled = await Promise.allSettled(slugs.map((slug) => reader.read("source.read", { slug, path: "brief.md" })));
    const failed = settled.filter((result) => result.status === "rejected").length;
    if (failed > 0) throw new Error(`${failed} brief reads failed`);
  };
  const strips = async (): Promise<void> => inbox.strips.warm(await shepherd.list("active"), MAX_IN_FLIGHT);
  const readsOf: Record<RelaySource, () => Array<Promise<unknown> | undefined>> = {
    "active-work": () => {
      const list = reader.read("list", {});
      const repos = evidence === undefined ? undefined : readEvidence(reader, evidence);
      return [list, list.then(briefs), ...WHOLE_TREE_READS.map(([command, args]): Promise<unknown> => reader.read(command, args)), otherLiveTasks(reader), repos];
    },
    factory: () => [inbox.factory?.list(), inbox.finished.read(), strips(), inbox.shown(), cards?.(reader)],
    "agent-chat": () => [],
  };
  const warm = async (sources: readonly RelaySource[]): Promise<void> => {
    const settled = await Promise.allSettled(sources.flatMap((source) => readsOf[source]()));
    const failed = settled.filter((result) => result.status === "rejected").length;
    if (failed > 0) logger.warn({ sources, failed }, "keep-warm: reads failed; the next page read retries them");
  };
  return { prime: () => warm(["active-work", "factory"]), reconnected: (source) => warm([source]) };
}
