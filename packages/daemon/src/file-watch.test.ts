import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setTimeout as realDelay } from "node:timers/promises";
import { promises as fs } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { watchTree, type TreeWatcher } from "./file-watch.js";

const DEBOUNCE_MS = 20;

let root: string;
let watcher: TreeWatcher | null = null;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "titan-watch-"));
});

afterEach(async () => {
  watcher?.close();
  watcher = null;
  await rm(root, { recursive: true, force: true });
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Write into `dir` until the watcher reports a change.
 *
 * macOS drops the very first `fs.watch` event a few percent of the time when the watcher
 * attaches right after the directory was created (measured directly, not a `watchTree`
 * bug). Retrying keeps the assertion about our debounce rather than about OS delivery.
 */
async function writeUntilChanged(dir: string, counter: { count: number }): Promise<void> {
  const unchanged = (): boolean => counter.count === 0;
  const deadline = Date.now() + 10_000;
  for (let attempt = 0; counter.count === 0 && Date.now() < deadline; attempt++) {
    await writeFile(path.join(dir, `note-${attempt}.md`), "hello");
    const window = Date.now() + 300;
    while (unchanged() && Date.now() < window) await sleep(5);
  }
  if (counter.count === 0) throw new Error(`no change fired for ${dir}`);
}

/**
 * Wait until no change has fired for several debounce windows.
 *
 * Creating a directory fires its own debounced change (and attaching it fires another), so a
 * counter reset right after `whenWatching` can be refilled by that leftover timer instead of by
 * the write under test.
 */
async function settle(counter: { count: number }): Promise<void> {
  let last = -1;
  while (counter.count !== last) {
    last = counter.count;
    await sleep(DEBOUNCE_MS * 5);
  }
}

/** Hold every walk at its read of `root` until `release`, counting the walks that got that far. */
function holdWalks(): { started: () => number; release: () => void } {
  let started = 0;
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  const readdir = fs.readdir.bind(fs);
  vi.spyOn(fs, "readdir").mockImplementation((async (...args: Parameters<typeof readdir>) => {
    if (args[0] === root) {
      started += 1;
      await held;
    }
    return readdir(...args);
  }) as typeof fs.readdir);
  return { started: () => started, release: () => release() };
}

// Native recursive watching (macOS, Windows) never walks the tree.
describe.skipIf(process.platform === "darwin" || process.platform === "win32")("watchTree rescans", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("runs one walk at a time while changes keep landing (TP-7329)", { timeout: 15_000 }, async () => {
    const walks = holdWalks();
    watcher = watchTree(root, () => undefined, { debounceMs: DEBOUNCE_MS });

    for (let i = 0; i < 10; i++) {
      await writeFile(path.join(root, `note-${i}.md`), "hello");
      await sleep(DEBOUNCE_MS * 2);
    }
    const startedWhileHeld = walks.started();
    walks.release();

    expect(startedWhileHeld).toBe(1);
  });

  it("walks again for a change that landed during a walk", { timeout: 15_000 }, async () => {
    const walks = holdWalks();
    watcher = watchTree(root, () => undefined, { debounceMs: DEBOUNCE_MS });
    await writeFile(path.join(root, "first.md"), "hello");
    await vi.waitFor(() => expect(walks.started()).toBe(1), 5_000);
    await writeFile(path.join(root, "second.md"), "hello");
    await sleep(DEBOUNCE_MS * 5);

    walks.release();

    await vi.waitFor(() => expect(walks.started()).toBe(2), 5_000);
  });
});

describe("watchTree", () => {
  it("fires one debounced callback for a write inside a nested subdirectory", { timeout: 15_000 }, async () => {
    const nested = path.join(root, "a", "b");
    await mkdir(nested, { recursive: true });
    const counter = { count: 0 };
    watcher = watchTree(root, () => counter.count++, { debounceMs: DEBOUNCE_MS });
    expect(await watcher.whenWatching(nested)).toBe(true);

    await writeUntilChanged(nested, counter);

    expect(counter.count).toBe(1);
  });

  it("fires when a file at the root changes", { timeout: 15_000 }, async () => {
    const counter = { count: 0 };
    watcher = watchTree(root, () => counter.count++, { debounceMs: DEBOUNCE_MS });
    expect(await watcher.whenWatching(root)).toBe(true);

    await writeUntilChanged(root, counter);

    expect(counter.count).toBeGreaterThan(0);
  });

  it("picks up a directory created after the watcher starts", { timeout: 15_000 }, async () => {
    const counter = { count: 0 };
    watcher = watchTree(root, () => counter.count++, { debounceMs: DEBOUNCE_MS });
    const fresh = path.join(root, "new-initiative");
    await mkdir(fresh);

    expect(await watcher.whenWatching(fresh, 4000)).toBe(true);
    await settle(counter);
    counter.count = 0;
    await writeUntilChanged(fresh, counter);

    expect(counter.count).toBeGreaterThan(0);
  });

  it("watches a directory created inside an already-watched subdirectory", { timeout: 15_000 }, async () => {
    const initiative = path.join(root, "initiative");
    await mkdir(initiative);
    const counter = { count: 0 };
    watcher = watchTree(root, () => counter.count++, { debounceMs: DEBOUNCE_MS });
    expect(watcher.isWatching(initiative)).toBe(true);
    const tasks = path.join(initiative, "tasks");
    await mkdir(tasks);

    expect(await watcher.whenWatching(tasks, 4000)).toBe(true);
    await settle(counter);
    counter.count = 0;
    await writeUntilChanged(tasks, counter);

    expect(counter.count).toBeGreaterThan(0);
  });

  it("resolves whenWatching for a directory created after the watcher starts", async () => {
    watcher = watchTree(root, () => undefined, { debounceMs: DEBOUNCE_MS });
    const late = path.join(root, "late");
    await mkdir(late);

    const watching = await watcher.whenWatching(late, 4000);

    expect(watching).toBe(true);
    expect(watcher.isWatching(late)).toBe(true);
  });

  it("resolves whenWatching false once the watcher is closed", async () => {
    const w = watchTree(root, () => undefined, { debounceMs: DEBOUNCE_MS });
    // The attach timeout is far past the bound below, so only close() can settle this in time.
    const pending = w.whenWatching(path.join(root, "never"), 60_000);

    w.close();

    const outcome = await Promise.race([pending, sleep(500).then(() => "still pending")]);
    expect(outcome).toBe(false);
  });

  it("never fires for writes under an ignored directory", { timeout: 15_000 }, async () => {
    const state = path.join(root, ".state", "db");
    await mkdir(state, { recursive: true });
    const counter = { count: 0 };
    watcher = watchTree(root, () => counter.count++, {
      debounceMs: DEBOUNCE_MS,
      ignore: [path.join(root, ".state")],
    });
    expect(await watcher.whenWatching(root)).toBe(true);

    await writeFile(path.join(root, ".state", "graph.sqlite3"), "rows");
    await writeFile(path.join(state, "graph.sqlite3-wal"), "rows");
    await mkdir(path.join(root, ".state", "fresh"));
    await sleep(DEBOUNCE_MS * 10);

    expect(counter.count).toBe(0);
    expect(watcher.isWatching(state)).toBe(false);
    await writeUntilChanged(root, counter);
  });

  it("stops firing after close", async () => {
    const counter = { count: 0 };
    watcher = watchTree(root, () => counter.count++, { debounceMs: DEBOUNCE_MS });

    watcher.close();
    await writeFile(path.join(root, "after-close.md"), "hello");
    await sleep(DEBOUNCE_MS * 5);

    expect(counter.count).toBe(0);
    expect(watcher.isWatching(root)).toBe(false);
  });

  it("covers a deep tree and still tears down promptly (TP-37)", async () => {
    // 60 nested directories. Watching per directory cost one FSEvents handle each,
    // and each close is a serialized semaphore round-trip — the shape that made a
    // real daemon spend 12.6s in its SIGTERM handler across 1,593 directories.
    let deep = root;
    for (let i = 0; i < 60; i++) {
      deep = path.join(deep, `d${i}`);
      await mkdir(deep);
    }
    watcher = watchTree(root, () => undefined, { debounceMs: DEBOUNCE_MS });
    expect(await watcher.whenWatching(deep)).toBe(true);

    const started = Date.now();
    watcher.close();
    const elapsed = Date.now() - started;
    watcher = null;

    // 60 handles at the measured ~8ms each would be ~480ms; one handle is ~8ms.
    expect(elapsed).toBeLessThan(400);
  });

  it("reports errors instead of throwing when the root is missing", () => {
    const errors: unknown[] = [];

    const missing = watchTree(path.join(root, "absent"), () => undefined, { onError: (err) => errors.push(err) });
    missing.close();

    expect(errors.length).toBeGreaterThan(0);
  });

  it("swallows a missing-root error when no onError is given", () => {
    const missing = watchTree(path.join(root, "absent"), () => undefined);

    expect(missing.isWatching(path.join(root, "absent"))).toBe(false);
    missing.close();
  });

  it("reports paths outside the root or not on disk as unwatched", () => {
    watcher = watchTree(root, () => undefined, { debounceMs: DEBOUNCE_MS });

    expect(watcher.isWatching(path.dirname(root))).toBe(false);
    expect(watcher.isWatching(path.join(root, "missing"))).toBe(false);
  });

  it("resolves whenWatching false when the attach timeout elapses", async () => {
    watcher = watchTree(root, () => undefined, { debounceMs: DEBOUNCE_MS });

    const watching = await watcher.whenWatching(path.join(root, "never"), DEBOUNCE_MS);

    expect(watching).toBe(false);
  });

  it("resolves every waiter on the same late directory", async () => {
    watcher = watchTree(root, () => undefined, { debounceMs: DEBOUNCE_MS });
    const late = path.join(root, "late");
    const waiting = [watcher.whenWatching(late, 4000), watcher.whenWatching(late, 4000)];

    await mkdir(late);

    expect(await Promise.all(waiting)).toEqual([true, true]);
  });

  it("keeps attaching new directories after a watched one is removed", { timeout: 15_000 }, async () => {
    const doomed = path.join(root, "doomed", "inner");
    await mkdir(doomed, { recursive: true });
    watcher = watchTree(root, () => undefined, { debounceMs: DEBOUNCE_MS, onError: () => undefined });
    expect(watcher.isWatching(doomed)).toBe(true);

    await rm(path.join(root, "doomed"), { recursive: true, force: true });
    const fresh = path.join(root, "fresh");
    await mkdir(fresh);

    expect(await watcher.whenWatching(fresh, 4000)).toBe(true);
  });

  it("never fires once closed, even with a change already pending", async () => {
    // Fake timers hold the debounce pending until close(); a real sleep shorter than the
    // debounce lets a loaded event loop expire it first and fire legitimately.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const counter = { count: 0 };
      watcher = watchTree(root, () => counter.count++, { debounceMs: DEBOUNCE_MS });
      for (let attempt = 0; vi.getTimerCount() === 0 && attempt < 100; attempt++) {
        await writeFile(path.join(root, `pending-${attempt}.md`), "hello");
        await realDelay(50);
      }
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      watcher.close();
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 5);

      expect(counter.count).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears its pending debounce timer on close instead of leaving it to expire", { timeout: 15_000 }, async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      watcher = watchTree(root, () => undefined, { debounceMs: DEBOUNCE_MS });
      for (let attempt = 0; vi.getTimerCount() === 0 && attempt < 100; attempt++) {
        await writeFile(path.join(root, `pending-${attempt}.md`), "hello");
        await realDelay(50);
      }
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      watcher.close();

      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
