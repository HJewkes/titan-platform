import { open, type FileHandle } from "node:fs/promises";
import { LiveSessionClassifier, type LiveClaudeSession, type LiveSessionReading } from "@titan-design/session-read/live";
import { errorCode } from "@titan-design/rpc-protocol/narrow";
import { stateWithoutTranscript } from "./rows.js";
import { findTranscript, type TranscriptOwner } from "./transcripts.js";

const NEWLINE = 0x0a;
const CHUNK_BYTES = 1024 * 1024;
const NOTHING = Buffer.alloc(0);

/** `sessionPredecessors` checks each line in full; this only keeps the few it could want. */
export const namesPredecessor = (line: string): boolean => line.includes('"derived-from"');

/** Classifies one process's session and reads each byte of its transcript once, however often it is asked. */
export class TranscriptTail {
  readonly #startedAt: number | null;
  #classifier: LiveSessionClassifier;
  #derivedFrom: string[] = [];
  #path: string | null = null;
  #inode: number | null = null;
  #offset = 0;
  /** The bytes after the last newline: a line the session is still writing. */
  #partial = NOTHING;
  #readable = false;

  constructor({ startedAt }: Pick<LiveClaudeSession, "startedAt">) {
    this.#startedAt = startedAt;
    this.#classifier = new LiveSessionClassifier(startedAt);
  }

  /** The raw lines that may name a predecessor. */
  get derivedFrom(): readonly string[] {
    return this.#derivedFrom;
  }

  /** Reads what was appended since the last call. A transcript that shrank or was replaced is read from the start. */
  async advance(owner: TranscriptOwner): Promise<void> {
    try {
      this.#readable = await this.#follow(owner);
    } catch {
      this.#readable = false;
    }
  }

  read(session: LiveClaudeSession, now: Date): LiveSessionReading {
    const reading = this.#classifier.read(session, now.getTime());
    return this.#readable ? reading : { ...reading, state: stateWithoutTranscript(reading.state), restedAt: null };
  }

  /** False when a transcript may exist but cannot be read. */
  async #follow(owner: TranscriptOwner): Promise<boolean> {
    if (this.#path !== null && (await this.#readAppended(this.#path))) return true;
    this.#reset();
    const lookup = findTranscript(owner);
    if (lookup.status !== "found") return lookup.status === "not_written";
    this.#path = lookup.source.path;
    return this.#readAppended(this.#path);
  }

  #reset(): void {
    this.#classifier = new LiveSessionClassifier(this.#startedAt);
    this.#derivedFrom = [];
    this.#path = null;
    this.#inode = null;
    this.#offset = 0;
    this.#partial = NOTHING;
  }

  /** False when `path` no longer holds the file read so far. */
  async #readAppended(path: string): Promise<boolean> {
    const handle = await openIfPresent(path);
    if (handle === null) return false;
    try {
      const { ino, size } = await handle.stat();
      if ((this.#inode !== null && ino !== this.#inode) || size < this.#offset) return false;
      this.#inode = ino;
      await this.#readTo(size, handle);
      return true;
    } finally {
      await handle.close();
    }
  }

  async #readTo(size: number, handle: FileHandle): Promise<void> {
    while (this.#offset < size) {
      const chunk = Buffer.alloc(Math.min(CHUNK_BYTES, size - this.#offset));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, this.#offset);
      if (bytesRead === 0) return;
      this.#offset += bytesRead;
      this.#consume(chunk.subarray(0, bytesRead));
    }
  }

  /** Splits on newline bytes before decoding, so no character is cut in two. */
  #consume(chunk: Buffer): void {
    const end = chunk.lastIndexOf(NEWLINE);
    if (end === -1) {
      this.#partial = Buffer.concat([this.#partial, chunk]);
      return;
    }
    const lines = Buffer.concat([this.#partial, chunk.subarray(0, end)]).toString("utf8").split("\n");
    this.#partial = Buffer.from(chunk.subarray(end + 1));
    this.#classifier.observe(lines);
    this.#derivedFrom.push(...lines.filter(namesPredecessor));
  }
}

async function openIfPresent(path: string): Promise<FileHandle | null> {
  try {
    return await open(path, "r");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}
