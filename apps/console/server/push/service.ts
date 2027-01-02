/**
 * The console's push service (TP-7218): reads the inbox on relay frames and once a minute, asks the policy table what to
 * send, writes each line to the log and only then sends it. It answers nothing and starts no other program.
 */
import path from "node:path";
import type { Logger } from "@titan-design/daemon";
import type { ConsoleSources } from "../commands.js";
import { addressStore, type AddressStore, type PushAddress } from "./addresses.js";
import { readPushItems, type PushRead } from "./items.js";
import { pushLog, type PushEntry, type PushLog } from "./log.js";
import { messageOf, planSweep, type PushMode } from "./policy.js";
import { senderFor, type PushSender } from "./sender.js";
import type { PushStatusSource } from "./status.js";

const SWEEP_EVERY_MS = 60_000;
/** Frames arrive every few seconds, and each sweep reads two upstreams, so a burst shares one sweep. */
const FRAME_WAIT_MS = 10_000;
const SEND_TIMEOUT_MS = 5000;

interface PushServiceOptions {
  mode: PushMode;
  read: () => Promise<PushRead>;
  log: PushLog;
  addresses: AddressStore;
  /** Absent, nothing is logged or sent. */
  sender: PushSender | undefined;
  logger: Logger;
  now?: () => number;
}

export interface PushService {
  /** One pass; a call during a pass joins it. Never rejects. */
  sweep(): Promise<void>;
  /** A relay frame said an upstream moved. */
  moved(): void;
  start(): void;
  /** Aborts a send in flight and resolves once the running pass has ended. */
  close(): Promise<void>;
  status: PushStatusSource;
}

/** Rejects when `signal` aborts, whether or not the sender watches it. */
function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const stop = (): void => reject(new Error("the send was stopped"));
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
}

/** The pass itself; answers how many inbox sources were unreadable. */
function sweeper({ mode, read, log, addresses, sender, logger, now = Date.now }: PushServiceOptions, closing: AbortSignal): () => Promise<number> {
  const deliver = async (to: PushSender, entry: PushEntry, targets: readonly PushAddress[]): Promise<void> => {
    const signal = AbortSignal.any([closing, AbortSignal.timeout(SEND_TIMEOUT_MS)]);
    try {
      const { gone } = await Promise.race([to.send(messageOf(entry), targets, signal), aborted(signal)]);
      if (gone.length > 0) await addresses.remove(gone);
    } catch (error) {
      logger.warn({ number: entry.number, err: error }, "push: a send failed; it is not sent again");
    }
  };
  return async () => {
    const targets = await addresses.list();
    if (sender === undefined || (mode === "on" && targets.length === 0)) return 0;
    const { items, open, gaps } = await read();
    if (gaps > 0) return gaps;
    for (const entry of planSweep({ items, open, history: await log.entries(), now: now() })) {
      if (closing.aborted) break;
      await log.append(entry);
      await deliver(sender, entry, targets);
    }
    return 0;
  };
}

interface Schedule {
  moved(): void;
  start(): void;
  stop(): void;
}

/** One sweep a minute, and one shortly after the first frame of a burst. */
function schedule(sweep: () => Promise<void>): Schedule {
  let every: ReturnType<typeof setInterval> | undefined;
  let soon: ReturnType<typeof setTimeout> | undefined;
  return {
    start: () => {
      every = setInterval(() => void sweep(), SWEEP_EVERY_MS).unref();
    },
    moved: () => {
      if (every === undefined || soon !== undefined) return;
      soon = setTimeout(() => {
        soon = undefined;
        void sweep();
      }, FRAME_WAIT_MS).unref();
    },
    stop: () => {
      clearInterval(every);
      clearTimeout(soon);
      every = undefined;
    },
  };
}

/** Runs the pass without ever rejecting, and keeps how the last one ended for the Settings card. */
function recorded(pass: () => Promise<number>, now: () => number, logger: Logger): { last: PushStatusSource["last"]; run: () => Promise<void> } {
  const last = { at: null as number | null, gaps: 0, failed: false };
  const run = async (): Promise<void> => {
    try {
      Object.assign(last, { gaps: await pass(), failed: false });
    } catch (error) {
      last.failed = true;
      logger.warn({ err: error }, "push: the sweep failed; nothing was sent");
    }
    last.at = now();
  };
  return { last, run };
}

export function createPushService(options: PushServiceOptions): PushService {
  const { mode, log, addresses, sender, logger, now = Date.now } = options;
  const closing = new AbortController();
  const { last, run } = recorded(sweeper(options, closing.signal), now, logger);
  let running: Promise<void> | undefined;
  const clear = (): void => {
    running = undefined;
  };
  const sweep = (): Promise<void> => (mode === "off" || closing.signal.aborted ? Promise.resolve() : (running ??= run().finally(clear)));
  const timers = schedule(sweep);
  return {
    sweep,
    moved: timers.moved,
    start: () => {
      if (mode !== "off") timers.start();
    },
    close: async () => {
      closing.abort();
      timers.stop();
      await running;
    },
    status: { mode, hasSender: sender !== undefined, log, addresses, now, last },
  };
}

/** The daemon's service, under `<state>/push`, sweeping on agent-chat and factory frames. */
export function consolePush({ mode = "off", stateDir }: { mode: PushMode | undefined; stateDir: string }, sources: ConsoleSources, logger: Logger): PushService {
  const dir = path.join(stateDir, "push");
  const service = createPushService({
    mode,
    read: () => readPushItems(sources),
    log: pushLog(path.join(dir, `${mode}.jsonl`)),
    addresses: addressStore(path.join(dir, "addresses.json")),
    sender: senderFor(mode),
    logger,
  });
  if (mode !== "off") for (const source of ["agent-chat", "factory"] as const) sources.invalidation?.on(source, service.moved);
  return service;
}
