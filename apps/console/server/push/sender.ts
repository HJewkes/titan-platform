import type { PushAddress } from "./addresses.js";
import type { PushMessage, PushMode } from "./policy.js";

/** The one way a push leaves the console. A sender gets the message and the addresses, and nothing it could look an item up with. */
export interface PushSender {
  /** Resolves with the ids of addresses that no longer exist, which the service then forgets. `signal` aborts a slow send. */
  send(message: PushMessage, addresses: readonly PushAddress[], signal: AbortSignal): Promise<{ gone: readonly string[] }>;
}

/** Sends nothing: in shadow mode the log line is the whole result. */
const shadowSender: PushSender = { send: async () => ({ gone: [] }) };

/** No sender reaches a phone yet, so `on` has none; the service then logs nothing, or the first real sender would skip those items. */
export function senderFor(mode: PushMode): PushSender | undefined {
  return mode === "shadow" ? shadowSender : undefined;
}
