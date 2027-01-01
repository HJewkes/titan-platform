/**
 * A stale-while-revalidate read for an upstream slower than the page waiting on it (TP-4390: the factory's needs.list
 * takes seconds). A value younger than `freshMs` is served as is; one younger than `staleMs` is served while a single
 * refresh runs behind it; anything older, or nothing, waits for the read. A failed read is never kept, so the caller sees
 * the failure once the kept value is too old to serve. With `keptMs`, a value past `staleMs` is still served behind one
 * refresh up to that age, until a refresh fails: then `staleMs` bounds it again, so a down upstream still surfaces.
 */
export interface CachedRead<T> {
  read(): Promise<T>;
  /** TP-6749: as `read`, but resolves only once any load running behind it has, so a caller can count loads in flight. */
  settle(): Promise<T>;
  /** After a write the kept value may be wrong, so the next read waits for a fresh one; a read already running is dropped. */
  invalidate(): void;
  /**
   * The upstream moved under the kept value: it is still served, and the next read refreshes it behind. A read already
   * running is kept, since it is newer than the kept value, but it stays stale.
   */
  stale(): void;
}

export interface CacheTimes {
  freshMs: number;
  staleMs: number;
  /** TP-6703: how old a value may be and still be served behind a refresh while no refresh has failed. */
  keptMs?: number;
}

interface CacheState<T> {
  kept?: { at: number; value: T; stale: boolean };
  running?: Promise<T>;
  /** Bumped by each invalidate, so a read started before it is returned to its caller but never kept. */
  generation: number;
  /** Bumped by each `stale`, so a read started before it is kept but still refreshed by the next read. */
  moves: number;
  /** Set when a read served a value `stale` marked, so the refresh it started reports when it lands. */
  owed: boolean;
  /** The last refresh failed, so a value past `staleMs` is no longer served. */
  failed: boolean;
}

/** One read at a time; callers that arrive while it runs share it. */
function refresh<T>(state: CacheState<T>, load: () => Promise<T>, now: () => number, onRefreshed?: () => void): Promise<T> {
  if (state.running !== undefined) return state.running;
  const started = { at: now(), generation: state.generation, moves: state.moves };
  const run = load().then((value) => {
    if (started.generation !== state.generation) return value;
    state.kept = { at: started.at, value, stale: started.moves !== state.moves };
    state.failed = false;
    if (state.owed) {
      state.owed = false;
      onRefreshed?.();
    }
    return value;
  });
  const settled = () => {
    if (state.running === run) state.running = undefined;
  };
  const failed = () => {
    if (started.generation === state.generation) state.failed = true;
    settled();
  };
  state.running = run;
  run.then(settled, failed);
  return run;
}

const keptWindow = ({ staleMs, keptMs }: CacheTimes): number => Math.max(staleMs, keptMs ?? staleMs);

/**
 * How long the kept value may still be served behind a refresh. TP-6747: once a refresh runs, the read that started it
 * already waits on it, so a read that arrives meanwhile is served the kept value for the whole kept window, failed or not.
 */
function servedMs(state: CacheState<unknown>, times: CacheTimes): number {
  return times.keptMs === undefined || (state.failed && state.running === undefined) ? times.staleMs : keptWindow(times);
}

/** `onRefreshed` is called when a refresh that a `stale` asked for lands, so a page served the old value can read again. */
export function cachedRead<T>(load: () => Promise<T>, times: CacheTimes, now: () => number = Date.now, onRefreshed?: () => void): CachedRead<T> {
  const state: CacheState<T> = { generation: 0, moves: 0, owed: false, failed: false };
  const read = (): Promise<T> => {
    const { kept } = state;
    const age = kept === undefined ? Infinity : now() - kept.at;
    if (kept === undefined || age >= servedMs(state, times)) return refresh(state, load, now, onRefreshed);
    // A value past `staleMs` may predate an edit no frame announced, so the page hears when its refresh lands.
    if (kept.stale || age >= times.staleMs) state.owed = true;
    if (kept.stale || age >= times.freshMs) refresh(state, load, now, onRefreshed).catch(() => undefined);
    return Promise.resolve(kept.value);
  };
  return {
    read,
    settle() {
      const served = read();
      return state.running ?? served;
    },
    invalidate() {
      state.kept = undefined;
      state.running = undefined;
      state.generation += 1;
    },
    stale() {
      state.moves += 1;
      if (state.kept !== undefined) state.kept.stale = true;
    },
  };
}

interface CachedReads<A, T> {
  read(args: A): Promise<T>;
  /** As `CachedRead.settle`, for the key `args` names. */
  settle(args: A): Promise<T>;
  /** Drops every key, so each next read waits for a fresh one; reads already running are returned to their callers but never kept. */
  invalidate(): void;
  /** Marks every key stale, as `CachedRead.stale` does for one. */
  stale(): void;
}

interface KeyedOptions<A> {
  /** Two arguments with the same key share one kept value and one running read. */
  keyOf(args: A): string;
  /** The least recently read key goes first once more are kept. */
  maxKeys: number;
  now?: () => number;
  /** As `cachedRead`'s, for any key. */
  onRefreshed?: () => void;
}

/** `cachedRead` for a read that takes arguments: each key has its own value, and all keys share the times. */
export function cachedReads<A, T>(load: (args: A) => Promise<T>, times: CacheTimes, { keyOf, maxKeys, now = Date.now, onRefreshed }: KeyedOptions<A>): CachedReads<A, T> {
  let entries = new Map<string, CachedRead<T>>();
  const entryOf = (args: A): CachedRead<T> => {
    const key = keyOf(args);
    const entry = entries.get(key) ?? cachedRead(() => load(args), times, now, onRefreshed);
    entries.delete(key);
    entries.set(key, entry);
    for (const oldest of entries.keys()) {
      if (entries.size <= maxKeys) break;
      entries.delete(oldest);
    }
    return entry;
  };
  return {
    read: (args) => entryOf(args).read(),
    settle: (args) => entryOf(args).settle(),
    invalidate() {
      for (const entry of entries.values()) entry.invalidate();
      entries = new Map();
    },
    stale() {
      for (const entry of entries.values()) entry.stale();
    },
  };
}

/** JSON with object keys sorted, so `{a, b}` and `{b, a}` name one read. */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)))
      : inner,
  );
}
