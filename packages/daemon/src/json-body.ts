export type JsonBody = { kind: "empty" } | { kind: "invalid" } | { kind: "value"; value: unknown };

/** The one reading of a request body for `/rpc` and `/mcp`; each surface decides what `empty` means. */
export function parseJsonBody(raw: string): JsonBody {
  if (raw.trim() === "") return { kind: "empty" };
  try {
    return { kind: "value", value: JSON.parse(raw) };
  } catch {
    return { kind: "invalid" };
  }
}
