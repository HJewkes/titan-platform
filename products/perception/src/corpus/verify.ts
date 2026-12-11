import { verifyClip, type Clip, type VerifyResult } from "@titan-design/media-replay";

/** Failure lines shown per set before the rest are counted. */
const SHOWN_FAILURES = 10;

type Failure = { clip: Clip; result: Extract<VerifyResult, { ok: false }> };

function groupBySet(clips: readonly Clip[], requested: readonly string[]): Map<string, Clip[]> {
  const sets = new Map<string, Clip[]>(requested.map((set) => [set, []]));
  for (const clip of clips) sets.set(clip.set, [...(sets.get(clip.set) ?? []), clip]);
  return sets;
}

function setLines(set: string, total: number, failures: readonly Failure[]): string[] {
  if (total === 0) return [`FAIL ${set} 0/0 clips: the manifest has no rows for this set`];
  if (failures.length === 0) return [`PASS ${set} ${total}/${total} clips`];
  const reasons = new Map<string, number>();
  for (const { result } of failures) reasons.set(result.reason, (reasons.get(result.reason) ?? 0) + 1);
  const summary = [...reasons].map(([reason, n]) => `${n} ${reason}`).join(", ");
  const shown = failures.slice(0, SHOWN_FAILURES).map(({ clip, result }) => `  ${result.reason} ${clip.id}: ${result.detail}`);
  const more = failures.length > SHOWN_FAILURES ? [`  and ${failures.length - SHOWN_FAILURES} more`] : [];
  return [`FAIL ${set} ${total - failures.length}/${total} clips: ${summary}`, ...shown, ...more];
}

/**
 * Checks every blob the manifest names and prints one PASS or FAIL line per set, failures listed under it.
 * A requested set with no rows fails, so an empty manifest never reads as a pass.
 */
export async function verifyCorpus(
  clips: readonly Clip[],
  root: string,
  requested: readonly string[],
): Promise<{ ok: boolean; lines: string[]; failures: Failure[] }> {
  const groups = [...groupBySet(clips, requested)].sort(([a], [b]) => (a < b ? -1 : 1));
  if (groups.length === 0) return { ok: false, lines: ["FAIL no clips to verify"], failures: [] };
  const lines: string[] = [];
  const all: Failure[] = [];
  for (const [set, members] of groups) {
    const failures: Failure[] = [];
    for (const clip of members) {
      const result = await verifyClip(root, clip);
      if (!result.ok) failures.push({ clip, result });
    }
    lines.push(...setLines(set, members.length, failures));
    all.push(...failures);
  }
  const empty = groups.some(([, members]) => members.length === 0);
  return { ok: all.length === 0 && !empty, lines, failures: all };
}
