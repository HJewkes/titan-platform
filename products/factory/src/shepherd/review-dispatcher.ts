import type { WaitingReview } from "./review-queue.js";
import type { QueuedTarget, ReviewAsk, ReviewStart } from "./ports.js";

/** The queued review's pull request moved to a new head or closed before its turn, so it never started. */
export class ReviewSuperseded extends Error {
  override readonly name = "ReviewSuperseded";

  /** `moved` is set when the live PR read, not the cached list, found the move; the step then answers as a resync would. */
  constructor(message: string, readonly moved?: { from: string; to: string }) {
    super(message);
  }
}

/** The open PR's head now; undefined when it cannot be read or is no longer open. */
export type LiveHead = (target: { repo: string; pr: number }) => Promise<string | undefined>;

/** A queued review's head, from a list every waiter shares; it may be a tick old. Undefined as for `LiveHead`. */
export type ListedHead = (target: QueuedTarget) => Promise<string | undefined>;

/** What the dispatcher needs from the gate: the one queue, and the verdict that admits or defers the review at its front. */
interface DispatcherPorts {
  enter(name: string, review: ReviewAsk): void;
  order(): readonly WaitingReview[];
  remove(name: string): void;
  /** Throws `deferred` when the machine or the slots would not take the review now. */
  admit(name: string, running: readonly number[], review: ReviewAsk): void;
  deferred: (error: unknown) => boolean;
  /** Read once per pass for every waiter; absent means only the front's head is read. */
  listedHead?: ListedHead;
  /** Read for the front alone, before it may start; absent means no live read is made. */
  liveHead?: LiveHead;
  /** Thrown to a review still queued after `holdMs`, so its step can give up as it did on a long machine hold. */
  expired: (waitedMs: number) => Error;
  now: () => number;
  tickMs: number;
  holdMs: number;
}

interface Waiter extends ReviewStart {
  review: ReviewAsk;
  since: number;
  resolve: () => void;
  reject: (error: unknown) => void;
  detach: () => void;
}

/** The queued starts by name, and a tick armed only while one waits. */
function waiterBook(ports: DispatcherPorts, onTick: () => void) {
  const waiting = new Map<string, Waiter>();
  let timer: ReturnType<typeof setInterval> | undefined;
  /** Takes `name` out of the queue, rejecting its waiter when `error` is given; returns the waiter it took. */
  const settle = (name: string, error?: unknown): Waiter | undefined => {
    const waiter = waiting.get(name);
    if (!waiter) return undefined;
    waiting.delete(name);
    waiter.detach();
    ports.remove(name);
    if (waiting.size === 0) clearInterval(timer);
    if (waiting.size === 0) timer = undefined;
    if (error !== undefined) waiter.reject(error);
    return waiter;
  };
  /** Queues `name`'s waiter; its signal aborting settles it with the signal's reason, unless a later queue of `name` replaced it. */
  const add = (name: string, entry: Omit<Waiter, "detach">) => {
    const abort = () => void (waiting.get(name) === waiter && settle(name, entry.signal?.reason));
    const waiter: Waiter = { ...entry, detach: () => entry.signal?.removeEventListener("abort", abort) };
    waiting.set(name, waiter);
    entry.signal?.addEventListener("abort", abort, { once: true });
    timer ??= setInterval(onTick, ports.tickMs);
    timer.unref();
  };
  return { waiting, settle, add };
}

type Book = ReturnType<typeof waiterBook>;

/** Gives up the waiter when `headOf` shows its PR at another head; one that cannot be read stays queued. */
async function dropIfMoved(book: Book, name: string, { target }: ReviewAsk, headOf: ListedHead | undefined): Promise<void> {
  if (!headOf || !target?.head) return;
  const current = await headOf(target).catch(() => undefined);
  if (current === undefined || current === target.head || !book.waiting.has(name)) return;
  book.settle(name, new ReviewSuperseded(`superseded: the pull request moved from head ${target.head} to ${current}`, { from: target.head, to: current }));
}

/** The queue's front that still has a waiter; undefined when none does. */
function frontOf(ports: DispatcherPorts, { waiting }: Book): (Waiter & { name: string }) | undefined {
  const name = ports.order().find((queued) => waiting.has(queued.name))?.name;
  const waiter = name === undefined ? undefined : waiting.get(name);
  return name === undefined || !waiter ? undefined : { ...waiter, name };
}

/** One pass over the front of the queue: gives up the moved and the expired, then admits and launches until the gate defers one. The front's head is read live, so none starts at a head the list has not shown moving. */
async function pass(ports: DispatcherPorts, book: Book): Promise<void> {
  const at = ports.now();
  await Promise.all([...book.waiting].map(([name, { review }]) => dropIfMoved(book, name, review, ports.listedHead)));
  for (const [name, waiter] of book.waiting) if (at - waiter.since >= ports.holdMs) book.settle(name, ports.expired(at - waiter.since));
  for (let front = frontOf(ports, book); front; front = frontOf(ports, book)) {
    try {
      await dropIfMoved(book, front.name, front.review, ports.liveHead);
      if (!book.waiting.has(front.name)) continue;
      const reviewers = await front.running();
      if (!book.waiting.has(front.name)) continue;
      ports.admit(front.name, reviewers, front.review);
    } catch (error) {
      if (ports.deferred(error)) return;
      book.settle(front.name, error);
      continue;
    }
    const started = book.settle(front.name);
    started?.launch().then(started.resolve, started.reject);
  }
}

/** Runs `work` one at a time; a call while it runs makes it run once more after, so no trigger is lost. */
function serial(work: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | undefined;
  let asked = 0;
  const loop = async () => {
    for (let served = -1; served !== asked; ) {
      served = asked;
      await work();
    }
  };
  return () => {
    asked += 1;
    running ??= loop().finally(() => (running = undefined));
    return running;
  };
}

/**
 * Starts queued reviews from the front of the one queue, as many as the gate admits, on three triggers only: an enqueue, a
 * review ending, and a tick while anything waits. A review never asks again on its own, so nothing polls per pull request.
 */
export function reviewDispatcher(ports: DispatcherPorts) {
  const book = waiterBook(ports, () => void pump());
  const pump = serial(() => pass(ports, book));
  return {
    /**
     * The enqueue trigger: resolves once the review has launched, rejects when its launch fails, it is superseded, it outwaits
     * `holdMs`, or its step's signal aborts.
     */
    queue(name: string, review: ReviewAsk, start: ReviewStart): Promise<void> {
      book.settle(name, new ReviewSuperseded(`${name} was queued again`));
      if (start.signal?.aborted) return Promise.reject(start.signal.reason);
      const started = new Promise<void>((resolve, reject) => book.add(name, { ...start, review, since: ports.now(), resolve, reject }));
      ports.enter(name, review);
      void pump();
      return started;
    },
    /** The review-ended trigger, and the tick's. */
    wake: (): Promise<void> => pump(),
    /** The queue dropped `name` because its pull request moved past `head`. */
    dropped(name: string, head: string | undefined): void {
      book.settle(name, new ReviewSuperseded(`its pull request moved past head ${head ?? "unknown"}`));
    },
  };
}
