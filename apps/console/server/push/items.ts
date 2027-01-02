/**
 * Turns the inbox into what the policy table reads: keys, a kind and a time. No text an item carries goes further than here.
 * Keys and kind come from all of a row's sources: its id and first source change as rows merge, split and fold while the ask
 * stays open.
 */
import type { BrokerEvent } from "@titan-design/chat-protocol/agents";
import type { ConsoleSources } from "../commands.js";
import { readInbox, roundIdOf, type InboxItem } from "../inbox-view.js";
import type { PushItem, PushKind } from "./policy.js";

export interface PushRead {
  items: PushItem[];
  /** The key of every open ask, the folded ones included. */
  open: Set<string>;
  /** Sources that could not be read, so an item missing here may still be open. */
  gaps: number;
}

/** agent-chat marks a background agent's prompt this way; a prompt without it is answered at its own session. */
const BACKGROUND_SOURCE = "hook";
const MERGE_ACTIONS: ReadonlySet<InboxItem["action"]["kind"]> = new Set(["resolve-gate", "owner-release", "hold-release"]);

/** The factory drops a prompt's source, so the kind comes from the broker's own row. */
function chatKind(row: BrokerEvent): PushKind | undefined {
  if (row.kind === "approval_request") return row.meta["source"] === BACKGROUND_SOURCE ? "prompt" : undefined;
  return row.kind === "question" ? "question" : "notice";
}

function depositKind({ action, unblocksNow }: InboxItem): PushKind {
  if (MERGE_ACTIONS.has(action.kind) || (action.kind === "owner-op" && action.op.kind === "merge-at-head")) return "merge";
  return unblocksNow === undefined ? "deposit" : "blocking";
}

type Source = InboxItem["sources"][number];
type QueueRows = ReadonlyMap<string, BrokerEvent>;

/** A round is one ask however many of its questions are still open. */
const keyOf = ({ system, ref }: Source): string => `${system}:${system === "round" ? roundIdOf(ref) : ref}`;
const keysOf = (sources: readonly Source[]): string[] => [...new Set(sources.map(keyOf))];

function sourceKind(item: InboxItem, { system, ref }: Source, rows: QueueRows): PushKind | undefined {
  const row = rows.get(ref);
  switch (system) {
    case "agent-chat":
      return row && chatKind(row);
    case "deposit":
      return depositKind(item);
    case "hitl":
      return "merge";
    case "round":
      return "round";
    default:
      return undefined;
  }
}

/** The first of these any source gives is the row's kind: a gate asked about in chat is still a merge, and a question outlasts a prompt. */
const KIND_ORDER: readonly PushKind[] = ["merge", "question", "prompt", "round", "blocking", "deposit", "notice"];

/** Undefined never pushes: a personal item, or one the console cannot answer. */
function kindOf(item: InboxItem, sources: readonly Source[], rows: QueueRows): PushKind | undefined {
  if (item.personal || item.action.kind === "terminal" || item.action.kind === "open") return undefined;
  const kinds = new Set(sources.map((source) => sourceKind(item, source, rows)));
  return KIND_ORDER.find((kind) => kinds.has(kind));
}

/** The gate notifier files its ask as `gate:<id>`; the gate's own notice stands for it. */
const GATE_TASK = "gate:";

/** The chat asks that notify even after their row has: a question or a background prompt some agent asked itself. */
function ownAsks(sources: readonly Source[], rows: QueueRows): PushItem[] {
  return sources.flatMap((source) => {
    const row = source.system === "agent-chat" ? rows.get(source.ref) : undefined;
    if (row === undefined || row.meta["task"]?.startsWith(GATE_TASK)) return [];
    const kind = chatKind(row);
    return kind === "question" || kind === "prompt" ? [{ keys: [keyOf(source)], kind, openedAt: row.at }] : [];
  });
}

export function pushItems(inbox: readonly InboxItem[], queue: readonly BrokerEvent[]): Omit<PushRead, "gaps"> {
  const rows = new Map(queue.map((row) => [row.msgId, row]));
  /** The inbox may serve a kept read, so a chat ask the broker no longer lists is already closed. */
  const stillOpen = (sources: readonly Source[]) => sources.filter(({ system, ref }) => system !== "agent-chat" || rows.has(ref));
  const items = inbox.flatMap((item) => {
    const sources = stillOpen(item.sources);
    const kind = kindOf(item, sources, rows);
    if (kind === undefined) return [];
    /** A round's row names its own round only, so another round sharing a question with it still gets its notice. */
    const keys = keysOf(kind === "round" ? sources.slice(0, 1) : sources);
    return [{ keys, kind, openedAt: Date.parse(item.openedAt), asks: ownAsks(sources, rows) }];
  });
  return { items, open: new Set(inbox.flatMap((item) => keysOf(stillOpen([...item.sources, ...(item.covers ?? [])])))) };
}

/**
 * The queue read's line for a rounds dir over its cap. Only sent and withdrawn rounds go unread then, so every open ask is
 * still listed and the line holds no push.
 */
const ROUND_CAP_LINE = /^rounds: \d+ sent or withdrawn rounds were not read; only \d+ rounds are read unless more are open$/;

type PushSources = Pick<ConsoleSources, "agents" | "factory" | "inbox" | "inboxCache" | "rounds" | "shepherd">;

/** Leaves out the roster and GitHub reads, which place and decorate a row but never change its kind. */
export async function readPushItems({ agents, factory, inbox, inboxCache, rounds, shepherd }: PushSources): Promise<PushRead> {
  const sources = { factory: inboxCache?.factory ?? factory, inbox, rounds: { dir: rounds.dir }, shepherd };
  const [list, queue] = await Promise.all([readInbox(sources, { lineage: false }), agents.broker.queue()]);
  return { ...pushItems(list.items, queue), gaps: list.gaps.filter((gap) => !ROUND_CAP_LINE.test(gap)).length };
}
