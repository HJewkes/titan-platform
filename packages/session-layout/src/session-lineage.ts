import { z } from "zod";

/** The ways Claude Code starts a new session id that continues the user's work on an old one. */
const CONTINUES: ReadonlySet<string | undefined> = new Set(["branch", "fork", "clear"]);

const derivedFromSchema = z.object({
  type: z.literal("derived-from"),
  sessionId: z.string(),
  sessions: z.array(z.object({ id: z.string(), via: z.string().optional() })),
});

function parseDerivedFrom(line: string): z.infer<typeof derivedFromSchema> | null {
  if (!line.includes('"derived-from"')) return null;
  try {
    return derivedFromSchema.safeParse(JSON.parse(line)).data ?? null;
  } catch {
    // The live process may be halfway through writing its last line.
    return null;
  }
}

/** Newest first. The record also names sessions that only launched this one, which it does not continue. */
function directPredecessors(sessionId: string, transcript: Iterable<string>): string[] {
  const ids: string[] = [];
  for (const line of transcript) {
    const record = parseDerivedFrom(line);
    // A branch starts as a copy of the old transcript, so only records written for this id count.
    if (record?.sessionId !== sessionId) continue;
    ids.push(...record.sessions.filter(({ via }) => CONTINUES.has(via)).map(({ id }) => id));
  }
  return ids.reverse();
}

/**
 * The sessions this one was branched, forked or cleared from, nearest first, for `MarksStore.carry`.
 *
 * `readTranscript` returns a session's raw JSONL lines, or null when there is no file. It is asked
 * about each predecessor too, so a session that came and went between two looks does not break the
 * chain. Empty also means "not known yet": the record can appear later than the new session id.
 */
export function sessionPredecessors(sessionId: string, readTranscript: (sessionId: string) => Iterable<string> | null): string[] {
  const seen = new Set([sessionId]);
  const visit = (id: string): void => {
    for (const predecessor of directPredecessors(id, readTranscript(id) ?? [])) {
      if (seen.has(predecessor)) continue;
      seen.add(predecessor);
      visit(predecessor);
    }
  };
  visit(sessionId);
  return [...seen].slice(1);
}
