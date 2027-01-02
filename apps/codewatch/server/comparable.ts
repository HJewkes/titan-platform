// The export's live-parity comparison, apart from export.ts because importing that runs the export.
import { canonicalArgs } from "@titan-design/rpc-client";
import { z } from "zod";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Fields that differ by design: the export says "static", serves flagged files only, and carries the newest snapshot alone. */
export function comparable(command: string, envelope: unknown): string {
  const value = structuredClone(envelope);
  // Throws on a missing envelope, not on a failed one, which has no `data`. The parsed `data` is the
  // same object as `value.data`, so the deletes reach `value`.
  const { data } = z.object({ data: z.unknown().optional() }).parse(value);
  if (command === "api.describe" && isRecord(data)) {
    delete data.dataset;
    delete data.capabilities;
    delete data.indexVersions;
  }
  const excerpt = isRecord(data) ? data.excerpt : undefined;
  if (isRecord(excerpt)) delete excerpt.origin;
  return JSON.stringify(canonicalArgs(value));
}
