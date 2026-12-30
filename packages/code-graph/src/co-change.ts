import { computeChangeCoupling, entriesWithin, type ChurnEntry, type ChurnWindow } from "./history/index.js";
import { windowSuffix } from "./history-recency.js";
import type { CodeGraphStore } from "./store.js";

/** Two files, `fileA` before `fileB` by path, and the commits in the window that changed both. */
export interface CoChangePair {
  fileA: string;
  fileB: string;
  count: number;
}

/** One churn window's co-change measurement. */
export interface CoChangeWindow {
  window: ChurnWindow;
  /** Pairs below this many shared commits were not kept. */
  minCount: number;
  /** Distinct commit authors in the window, over every path under the id root, indexed or not. */
  authorCount: number;
  /** Most shared commits first, then by path. */
  pairs: CoChangePair[];
}

/** One shared commit is usually coincidence; two is the floor codewatch's coupling report already used. */
export const DEFAULT_CO_CHANGE_MIN_COUNT = 2;

export interface CoChangeInput {
  /** Churn entries covering the widest window. */
  entries: readonly ChurnEntry[];
  windows: readonly ChurnWindow[];
  nowEpoch: number;
  knownPaths: ReadonlySet<string>;
  minCount?: number;
}

/** Co-change per window from one wide log; sweeping commits are skipped as in `computeChangeCoupling`. */
export function computeCoChangeWindows(input: CoChangeInput): CoChangeWindow[] {
  const { entries, windows, nowEpoch, knownPaths, minCount = DEFAULT_CO_CHANGE_MIN_COUNT } = input;
  return windows.map((window) => {
    const within = window === "lifetime" ? entries : entriesWithin(entries, window, nowEpoch);
    const { pairs } = computeChangeCoupling(within, { knownPaths, minCount, maxCommitsPerPair: 0 });
    return {
      window,
      minCount,
      authorCount: new Set(within.map((e) => e.author)).size,
      pairs: pairs.map(({ fileA, fileB, count }) => ({ fileA, fileB, count })),
    };
  });
}

export function saveCoChange(store: CodeGraphStore, snapshotId: number, windows: readonly CoChangeWindow[]): void {
  const insertWindow = store.db.prepare(
    "INSERT INTO co_change_window (snapshot_id, churn_window, min_count, author_count) VALUES (?, ?, ?, ?)",
  );
  const insertPair = store.db.prepare(
    "INSERT INTO co_change_pair (snapshot_id, churn_window, file_a, file_b, count) VALUES (?, ?, ?, ?, ?)",
  );
  store.atomically(() => {
    for (const { window, minCount, authorCount, pairs } of windows) {
      const key = windowSuffix(window);
      insertWindow.run(snapshotId, key, minCount, authorCount);
      for (const p of pairs) insertPair.run(snapshotId, key, p.fileA, p.fileB, p.count);
    }
  });
}

/**
 * The stored co-change of one churn window, or null when the snapshot never measured it: indexed before
 * 0.38.0, without git history, or with other windows. A measured window with no pairs returns `pairs: []`.
 */
export function getCoChange(store: CodeGraphStore, snapshotId: number, window: ChurnWindow): CoChangeWindow | null {
  const key = windowSuffix(window);
  const measured = store.db
    .prepare<[number, string], Omit<CoChangeWindow, "window" | "pairs">>(
      `SELECT min_count AS minCount, author_count AS authorCount
       FROM co_change_window WHERE snapshot_id = ? AND churn_window = ?`,
    )
    .get(snapshotId, key);
  if (!measured) return null;
  const pairs = store.db
    .prepare<[number, string], CoChangePair>(
      `SELECT file_a AS fileA, file_b AS fileB, count FROM co_change_pair
       WHERE snapshot_id = ? AND churn_window = ? ORDER BY count DESC, file_a, file_b`,
    )
    .all(snapshotId, key);
  return { window, ...measured, pairs };
}
