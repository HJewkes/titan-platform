import type { LineageLink } from "./lineage.js";
import type { RecallPorts } from "./index-store.js";
import type { EventRow } from "./snapshot-types.js";

/** Event id and minute are the same number, so a row's place in the log is also its time. */
export const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
export const message = (eventId: number, from: string, to: string, body: string, over: Partial<EventRow> = {}): EventRow => ({
  eventId, at: at(eventId), kind: "message", actor: from, target: to, msgId: `m-${eventId}`, ref: null, body, meta: {}, ...over,
});

export const sessionOf = (generation: number) => `aaaa000${generation}-0000-4000-8000-000000000000`;
export const pathOf = (generation: number) => `/transcripts/g${generation}.jsonl`;
/** Generation `n` of the seat, started at minute `100 * n`. */
export const link = (n: number, over: Partial<LineageLink> = {}): LineageLink => ({
  agentName: "seat", agentId: `id-${n}`, sessionId: sessionOf(n), transcriptPath: pathOf(n), start: at(100 * n), end: null, began: n === 1 ? "spawn" : "teleport", compactionCuts: [], ...over,
});

const record = (type: "assistant" | "user", minute: number, content: unknown, over: object = {}) => JSON.stringify({ type, timestamp: at(minute), message: { role: type, content }, ...over });
export const says = (minute: number, text: string) => record("assistant", minute, [{ type: "text", text }]);
export const typed = (minute: number, text: string, over: object = {}) => record("user", minute, text, { promptSource: "typed", ...over });
export const calls = (minute: number, name: string, input: object) => record("assistant", minute, [{ type: "tool_use", id: `t${minute}`, name, input }]);
export const returns = (minute: number, text: string) => record("user", minute, [{ type: "tool_result", tool_use_id: `t${minute}`, content: text }]);

/** Files and an event log in memory, which count what is read from them. */
export class World {
  readonly files = new Map<string, Buffer>();
  readonly events: EventRow[] = [];
  bytesRead = 0;
  rowsRead = 0;
  private writes = 0;
  private readonly writtenAt = new Map<string, number>();

  write(path: string, lines: readonly string[]): void {
    this.writeRaw(path, lines.map((line) => `${line}\n`).join(""));
  }

  append(path: string, text: string): void {
    this.writeRaw(path, `${this.files.get(path)?.toString("utf8") ?? ""}${text}`);
  }

  readonly ports: RecallPorts = {
    transcriptStat: (path) => {
      const file = this.files.get(path);
      return file ? { size: file.length, mtimeMs: this.writtenAt.get(path)! } : null;
    },
    transcriptBytes: async (path, start, end) => {
      const bytes = this.files.get(path)?.subarray(start, end) ?? null;
      this.bytesRead += bytes?.length ?? 0;
      return bytes;
    },
    eventsNaming: (names, after) => this.counted(this.events.filter((e) => e.eventId > after && (names.includes(e.actor) || names.includes(e.target ?? "")))),
    eventsById: async (ids) => this.counted(this.events.filter((e) => ids.includes(e.eventId))),
    eventsAbout: async (refs) => this.counted(this.events.filter((e) => e.ref !== null && refs.includes(e.ref))),
  };

  private counted(rows: EventRow[]): EventRow[] {
    this.rowsRead += rows.length;
    return rows;
  }

  private writeRaw(path: string, text: string): void {
    this.files.set(path, Buffer.from(text));
    this.writtenAt.set(path, ++this.writes);
  }
}
