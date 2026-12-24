import { readFile, writeFile } from "node:fs/promises";
import { ReplayEventSchema, type ReplayEvent } from "./schemas.js";

/** One JSON object per line, each ending in a newline. */
export function formatEventLog(events: readonly ReplayEvent[]): string {
  return events.map((event) => `${JSON.stringify(event)}\n`).join("");
}

/** Parses JSONL text; a malformed line throws with its 1-based line number. */
export function parseEventLog(text: string): ReplayEvent[] {
  const events: ReplayEvent[] = [];
  for (const [i, line] of text.split("\n").entries()) {
    if (line.trim() === "") continue;
    try {
      events.push(ReplayEventSchema.parse(JSON.parse(line)));
    } catch (error) {
      throw new Error(`event log line ${i + 1}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return events;
}

export async function writeEventLog(path: string, events: readonly ReplayEvent[]): Promise<void> {
  await writeFile(path, formatEventLog(events), "utf8");
}

export async function readEventLog(path: string): Promise<ReplayEvent[]> {
  return parseEventLog(await readFile(path, "utf8"));
}
