import type { OwnerItem } from "./schema.js";

const ALARM_PREFIX = "alarm:";

/** One asker's alarm source; undefined for an item with no alarm key. */
function sourceOf(item: OwnerItem): string | undefined {
  const key = item.keys.find((each) => each.startsWith(ALARM_PREFIX));
  return key === undefined ? undefined : JSON.stringify([item.asker ?? "", key]);
}

interface Repeat {
  newest: OwnerItem;
  all: OwnerItem[];
}

/** A tie goes to the later item, as the spool lists a later file name after an earlier one. */
const isNewer = (item: OwnerItem, than: OwnerItem): boolean => Date.parse(item.openedAt) >= Date.parse(than.openedAt);

function repeatsBySource(items: readonly OwnerItem[]): Map<string, Repeat> {
  const repeats = new Map<string, Repeat>();
  for (const item of items) {
    const source = sourceOf(item);
    if (source === undefined) continue;
    const held = repeats.get(source);
    repeats.set(source, { newest: held === undefined || isNewer(item, held.newest) ? item : held.newest, all: [...(held?.all ?? []), item] });
  }
  return repeats;
}

/**
 * The newest item's sources lead, as an answer goes to the first. The older repeats' follow, so a
 * reader that knows an alarm by an earlier deposit still finds it after a new one arrives.
 */
function standingFor({ newest, all }: Repeat): OwnerItem {
  const sources = [newest, ...all.filter((each) => each !== newest)].flatMap((each) => each.sources);
  return { ...newest, sources, repeats: all.length };
}

/**
 * Collapses open items one asker filed with the same `alarm:` key into the newest of them, which
 * carries `repeats` and every repeat's sources when it stands for more than itself. Items with no alarm key pass through;
 * the kept item holds its own place in the order.
 */
export function collapseRepeats(items: readonly OwnerItem[]): OwnerItem[] {
  const repeats = repeatsBySource(items);
  return items.flatMap((item) => {
    const source = sourceOf(item);
    if (source === undefined) return [item];
    const repeat = repeats.get(source)!;
    if (repeat.newest !== item) return [];
    return [repeat.all.length > 1 ? standingFor(repeat) : item];
  });
}
