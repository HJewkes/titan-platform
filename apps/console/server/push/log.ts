/**
 * The push log: one JSON line per notice or replacement, written and synced before anything is sent, so a restart or a
 * failed send never repeats one. Shadow and live keep separate files, so switching on does not treat an item only the
 * shadow run saw as already notified. Reads fail closed: a complete line that does not parse stops every push.
 */
import { mkdir, open, readFile, truncate } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const noticeEntry = z.object({
  type: z.literal("notice"),
  number: z.number().int(),
  at: z.number(),
  lane: z.enum(["now", "gathered"]),
  sentence: z.string(),
  /** How many items waited when it was written. */
  waiting: z.number().int(),
  /** The items the number stands for, each as its asks' keys; they stay on this machine. */
  items: z.array(z.array(z.string()).min(1)).min(1),
  expiresAt: z.number().nullable(),
});
const answeredEntry = z.object({ type: z.literal("answered"), number: z.number().int(), at: z.number(), waiting: z.number().int() });
const pushEntry = z.discriminatedUnion("type", [noticeEntry, answeredEntry]);

export type PushNotice = z.infer<typeof noticeEntry>;
export type PushEntry = z.infer<typeof pushEntry>;

export interface PushLog {
  entries(): Promise<readonly PushEntry[]>;
  /** Resolves once the line is on disk. */
  append(entry: PushEntry): Promise<void>;
}

function parseLine(line: string): PushEntry {
  try {
    return pushEntry.parse(JSON.parse(line));
  } catch {
    // No cause: a JSON error quotes the line, which holds item keys, and the logger and callers would carry it.
    throw new Error("the push log is malformed");
  }
}

/** A last line with no newline was cut off mid-write, so its push was never sent: it is dropped, and the next line starts clean. */
async function readEntries(file: string): Promise<PushEntry[]> {
  const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  const complete = text.slice(0, text.lastIndexOf("\n") + 1);
  if (complete.length < text.length) await truncate(file, Buffer.byteLength(complete));
  return complete.split("\n").slice(0, -1).map(parseLine);
}

async function writeLine(file: string, entry: PushEntry): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const handle = await open(file, "a", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(entry)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export function pushLog(file: string): PushLog {
  let known: Promise<PushEntry[]> | undefined;
  /** A failed read or write is read again from disk, since the file may hold part of a line. */
  const forget = (error: unknown): never => {
    known = undefined;
    throw error;
  };
  const load = (): Promise<PushEntry[]> => (known ??= readEntries(file).catch(forget));
  return {
    entries: load,
    append: async (entry) => {
      const entries = await load();
      await writeLine(file, entry).catch(forget);
      entries.push(entry);
    },
  };
}
