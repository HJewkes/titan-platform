/**
 * What may notify the owner's phone, and when (TP-7218). One table, so every sender follows the same rules. `planSweep` is
 * pure: the open items, what the log already records and the clock go in, and the log lines to write and send come out.
 */
import { randomInt } from "node:crypto";
import type { PushEntry, PushNotice } from "./log.js";

const MINUTE = 60_000;

/** `off` reads and writes nothing, `shadow` logs what it would send, `on` sends. */
export type PushMode = "off" | "shadow" | "on";

export interface PushConfig {
  /** Phone notifications, from `TITAN_CONSOLE_PUSH`; absent in a hand-built config means off. */
  push?: PushMode;
}

/** `now` pushes on its own; `gathered` waits for the next gather hour. */
type PushLane = "now" | "gathered";

interface KindRule {
  lane: PushLane;
  sentence: string;
  /** A push about an item older than this is pointless: the asker has stopped waiting. */
  expiresAfterMs?: number;
}

/** An item that matches no kind never pushes. The sentences are fixed, as a push may not quote an item. */
const KINDS = {
  /** A background agent's permission prompt, refused after 30 minutes, so its push expires a little before that. */
  prompt: { lane: "now", sentence: "An agent needs a yes or no", expiresAfterMs: 25 * MINUTE },
  question: { lane: "now", sentence: "An agent has a question" },
  /** A deposit that says what its answer unblocks. */
  blocking: { lane: "now", sentence: "Work is waiting for your answer" },
  round: { lane: "now", sentence: "A review round is ready" },
  merge: { lane: "gathered", sentence: "Items are waiting in the inbox" },
  deposit: { lane: "gathered", sentence: "Items are waiting in the inbox" },
  notice: { lane: "gathered", sentence: "Items are waiting in the inbox" },
} as const satisfies Record<string, KindRule>;

export type PushKind = keyof typeof KINDS;

/** Hours are the console machine's local time. */
export const PUSH_POLICY = {
  quietFromHour: 22,
  quietToHour: 7,
  gatherHours: [7, 12, 18],
  /** Immediate notices a day; the gathered ones come on top. */
  dailyLimit: 8,
  /** An item closed this quickly never pushes. */
  graceMs: MINUTE,
  /** The least time between two notices; items that arrive in between share the next one. */
  bundleMs: 5 * MINUTE,
} as const;

const SEVERAL = "Several items are waiting";
const GATHERED = "Items are waiting in the inbox";
const ALREADY_ANSWERED = "Already answered";

/** All a sender gets, and so all that can leave the machine: fixed words, a random number, a count and an expiry. */
export interface PushMessage {
  /** Random and made for the push. A later message with the same number replaces the earlier one. */
  number: number;
  sentence: string;
  waiting: number;
  sound: boolean;
  expiresAt: number | null;
}

export interface PushItem {
  /** Every ask the item stands for; a notice that held any of them already covers it, apart from its `asks`. */
  keys: readonly string[];
  kind: PushKind;
  openedAt: number;
  /** The asks that still need their own notice when they join an item already notified, each with its own kind and time. */
  asks?: readonly PushItem[];
}

interface SweepInput {
  /** Every open item that may push. */
  items: readonly PushItem[];
  /** Every open item's keys, whether or not it may push. */
  open: ReadonlySet<string>;
  history: readonly PushEntry[];
  now: number;
}

const expiryOf = ({ kind, openedAt }: PushItem): number | null => {
  const rule: KindRule = KINDS[kind];
  return rule.expiresAfterMs === undefined ? null : openedAt + rule.expiresAfterMs;
};

const isLive = (item: PushItem, now: number): boolean => (expiryOf(item) ?? Infinity) > now;

/** An item the log has not heard of goes as one; a notified one yields only the asks that joined it since. */
function unsent(item: PushItem, notified: ReadonlySet<string>): readonly PushItem[] {
  const heard = ({ keys }: PushItem): boolean => keys.some((key) => notified.has(key));
  return heard(item) ? (item.asks ?? []).filter((ask) => !heard(ask)) : [item];
}

function isQuiet(now: number): boolean {
  const hour = new Date(now).getHours();
  return hour >= PUSH_POLICY.quietFromHour || hour < PUSH_POLICY.quietToHour;
}

const todayAt = (now: number, hour: number): number => new Date(now).setHours(hour, 0, 0, 0);

const noticesIn = (history: readonly PushEntry[]): PushNotice[] => history.filter((entry) => entry.type === "notice");

/** Immediate notices logged since local midnight, the count the daily limit holds down. */
export function sentToday(history: readonly PushEntry[], now: number): number {
  return noticesIn(history).filter((notice) => notice.lane === "now" && notice.at >= todayAt(now, 0)).length;
}

/**
 * The gathered notice takes whatever was already waiting at the last gather hour, so a restart that slept through the hour
 * still sends it, once, and an item that came later waits for the next hour. Immediate items still unsent join it.
 */
function gathered(fresh: readonly PushItem[], notices: readonly PushNotice[], now: number): PushItem[] {
  const hour = Math.max(...PUSH_POLICY.gatherHours.map((each) => todayAt(now, each)).filter((at) => at <= now));
  if (notices.some((notice) => notice.lane === "gathered" && notice.at >= hour)) return [];
  if (!fresh.some((item) => item.openedAt <= hour)) return [];
  return fresh.filter((item) => item.openedAt <= hour || KINDS[item.kind].lane === "now");
}

function sentenceOf(items: readonly PushItem[], lane: PushLane): string {
  if (lane === "gathered") return GATHERED;
  return items.length === 1 ? KINDS[items[0]!.kind].sentence : SEVERAL;
}

/** The notice expires only when everything in it does. */
function sharedExpiry(items: readonly PushItem[]): number | null {
  const expiries = items.map(expiryOf).filter((at) => at !== null);
  return expiries.length === items.length ? Math.max(...expiries) : null;
}

function nextNotice({ items, history, now }: SweepInput, waiting: number): PushNotice[] {
  const notices = noticesIn(history);
  const last = notices.at(-1);
  if (last !== undefined && now - last.at < PUSH_POLICY.bundleMs) return [];
  const notified = new Set(notices.flatMap((notice) => notice.items.flat()));
  const fresh = items.flatMap((item) => unsent(item, notified)).filter((item) => isLive(item, now) && now - item.openedAt >= PUSH_POLICY.graceMs);
  const due = gathered(fresh, notices, now);
  const lane: PushLane = due.length > 0 ? "gathered" : "now";
  const atOnce = sentToday(history, now) < PUSH_POLICY.dailyLimit ? fresh.filter((item) => KINDS[item.kind].lane === "now") : [];
  const chosen = due.length > 0 ? due : atOnce;
  if (chosen.length === 0) return [];
  const sentence = sentenceOf(chosen, lane);
  return [{ type: "notice", number: randomInt(1, 2 ** 47), at: now, lane, sentence, waiting, items: chosen.map((item) => [...item.keys]), expiresAt: sharedExpiry(chosen) }];
}

/** A notice whose items have all closed is replaced once, without sound, and does not count toward any limit. */
function replacements({ open, history, now }: SweepInput, waiting: number): PushEntry[] {
  const replaced = new Set(history.filter((entry) => entry.type === "answered").map((entry) => entry.number));
  const closed = noticesIn(history).filter((notice) => !replaced.has(notice.number) && !notice.items.flat().some((key) => open.has(key)));
  return closed.map(({ number }) => ({ type: "answered", number, at: now, waiting }));
}

/** At most one new notice, plus a replacement for each answered one; nothing at all in the quiet hours. */
export function planSweep(input: SweepInput): PushEntry[] {
  if (isQuiet(input.now)) return [];
  /** A row past its expiry still waits while an ask that joined it has not expired. */
  const waiting = input.items.filter((item) => [item, ...(item.asks ?? [])].some((each) => isLive(each, input.now))).length;
  return [...replacements(input, waiting), ...nextNotice(input, waiting)];
}

export function messageOf(entry: PushEntry): PushMessage {
  const { number, waiting } = entry;
  if (entry.type === "answered") return { number, waiting, sentence: ALREADY_ANSWERED, sound: false, expiresAt: null };
  return { number, waiting, sentence: entry.sentence, sound: true, expiresAt: entry.expiresAt };
}

/** Any other value is refused rather than read as off, so a typo is never silent. */
export function pushModeFrom(raw: string | undefined): PushMode {
  if (raw === undefined || raw === "") return "off";
  if (raw === "off" || raw === "shadow" || raw === "on") return raw;
  throw new Error(`TITAN_CONSOLE_PUSH must be off, shadow or on, got "${raw}"`);
}
