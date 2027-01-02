import type { SendError } from "../contract.js";

type SharedKind = "unreachable" | "indeterminate" | "unauthorized" | "rejected" | "rate-limited" | "unknown";

/**
 * `gone` means the device address is dead for this host and topic: stop sending
 * to it. The other kinds keep the meaning they have on `SendError`.
 */
export type ApnsError =
  | Extract<SendError, { kind: SharedKind }>
  | { kind: "gone"; status: number; message: string };

export type ApnsResult = { ok: true; apnsId?: string } | { ok: false; error: ApnsError };

function reasonOf(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== "object" || parsed === null || !("reason" in parsed)) return "";
    return typeof parsed.reason === "string" ? parsed.reason : "";
  } catch {
    return "";
  }
}

function refusal(status: number, reason: string): ApnsError {
  const message = `APNs answered ${status} ${reason}`.trimEnd();
  if (status === 410 || reason === "BadDeviceToken") return { kind: "gone", status, message };
  if (status === 403) return { kind: "unauthorized", message };
  if (status === 429) return { kind: "rate-limited", message };
  if (status >= 400 && status < 500) return { kind: "rejected", status, message };
  return { kind: "unknown", message };
}

export function resultOfResponse(status: number, apnsId: string | undefined, body: string): ApnsResult {
  if (status !== 200) return { ok: false, error: refusal(status, reasonOf(body)) };
  return apnsId === undefined ? { ok: true } : { ok: true, apnsId };
}
