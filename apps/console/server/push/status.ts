/** `push.status`: what the Settings card shows. It counts phones and notices, and names no address, device or item. */
import { z } from "zod";
import { readCommand } from "../owner-guard.js";
import type { AddressStore } from "./addresses.js";
import type { PushLog } from "./log.js";
import { PUSH_POLICY, sentToday, type PushMode } from "./policy.js";

const RECENT_SHOWN = 10;

export interface PushStatusSource {
  mode: PushMode;
  hasSender: boolean;
  log: PushLog;
  addresses: AddressStore;
  now: () => number;
  /** The last pass: when it ended, how many inbox sources it could not read, and whether it failed. */
  last: Readonly<{ at: number | null; gaps: number; failed: boolean }>;
}

const recentNotice = z.object({ at: z.number(), lane: z.enum(["now", "gathered"]), items: z.number().int() });

const pushStatus = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("off") }),
  z.object({
    mode: z.enum(["shadow", "on"]),
    hasSender: z.boolean(),
    phones: z.number().int(),
    sweptAt: z.number().nullable(),
    gaps: z.number().int(),
    failed: z.boolean(),
    sentToday: z.number().int(),
    dailyLimit: z.number().int(),
    /** Newest first. */
    recent: z.array(recentNotice),
  }),
]);
type PushStatus = z.infer<typeof pushStatus>;

async function readStatus({ mode, hasSender, log, addresses, now, last }: PushStatusSource): Promise<PushStatus> {
  if (mode === "off") return { mode };
  const [entries, phones] = await Promise.all([log.entries(), addresses.list()]);
  const notices = entries.filter((entry) => entry.type === "notice");
  return {
    mode,
    hasSender,
    phones: phones.length,
    sweptAt: last.at,
    gaps: last.gaps,
    failed: last.failed,
    sentToday: sentToday(entries, now()),
    dailyLimit: PUSH_POLICY.dailyLimit,
    recent: notices.slice(-RECENT_SHOWN).reverse().map(({ at, lane, items }) => ({ at, lane, items: items.length })),
  };
}

export function pushCommands(source: PushStatusSource) {
  return {
    "push.status": readCommand({
      name: "push.status",
      description: "Whether phone notifications are off, in shadow or on, today's count against the daily limit, and the newest notices by time and size; never an address or an item",
      args: z.object({}),
      result: pushStatus,
      run: () => readStatus(source),
    }),
  };
}
