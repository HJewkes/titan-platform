/** Turns the inbox into what the policy table reads: an id, a kind and a time. No text an item carries goes further than here. */
import type { BrokerEvent } from "@titan-design/chat-protocol/agents";
import type { ConsoleSources } from "../commands.js";
import { readInbox, type InboxItem } from "../inbox-view.js";
import type { PushItem, PushKind } from "./policy.js";

export interface PushRead {
  items: PushItem[];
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

/** Undefined never pushes: a personal item, or one the console cannot answer. */
function kindOf(item: InboxItem, row: BrokerEvent | undefined): PushKind | undefined {
  if (item.personal || item.action.kind === "terminal" || item.action.kind === "open") return undefined;
  switch (item.sources[0]!.system) {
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

export function pushItems(inbox: readonly InboxItem[], queue: readonly BrokerEvent[]): Omit<PushRead, "gaps"> {
  const rows = new Map(queue.map((row) => [row.msgId, row]));
  const rowOf = ({ sources: [source] }: InboxItem) => (source!.system === "agent-chat" ? rows.get(source!.ref) : undefined);
  /** The inbox may serve a kept read, so a chat item the broker no longer lists is already closed. */
  const listed = inbox.filter((item) => item.sources[0]!.system !== "agent-chat" || rowOf(item) !== undefined);
  const items = listed.flatMap((item) => {
    const kind = kindOf(item, rowOf(item));
    return kind === undefined ? [] : [{ id: item.id, kind, openedAt: Date.parse(item.openedAt) }];
  });
  return { items, open: new Set(listed.flatMap((item) => [item.id, ...(item.foldedGates ?? [])])) };
}

type PushSources = Pick<ConsoleSources, "agents" | "factory" | "inbox" | "inboxCache" | "rounds" | "shepherd">;

/** Leaves out the roster and GitHub reads, which place and decorate a row but never change its kind. */
export async function readPushItems({ agents, factory, inbox, inboxCache, rounds, shepherd }: PushSources): Promise<PushRead> {
  const sources = { factory: inboxCache?.factory ?? factory, inbox, rounds: { dir: rounds.dir }, shepherd };
  const [list, queue] = await Promise.all([readInbox(sources, { lineage: false }), agents.broker.queue()]);
  return { ...pushItems(list.items, queue), gaps: list.gaps.length };
}
