import { createHash } from "node:crypto";

/** Short sha256 of a text; stored finding keys and footprints depend on the exact 16 hex chars. */
export function hashText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
}
