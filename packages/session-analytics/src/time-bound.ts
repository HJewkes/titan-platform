const ISO_DATE_PREFIX = /^\d{4}-\d{2}-\d{2}/;
const HAS_TIME = /[T ]\d{2}:/i;
const HAS_ZONE = /(Z|[+-]\d{2}(:?\d{2})?)$/i;

/**
 * A `--since`/`--until` value as UTC ISO text. Request times are stored that way and compared as
 * text, so an offset must be resolved first; no zone means UTC. Throws, naming `flag`, on a bad value.
 */
export function normalizeTimeBound(value: string, flag: string): string {
  const zoneless = HAS_TIME.test(value) && !HAS_ZONE.test(value);
  const date = new Date(zoneless ? `${value}Z` : value);
  if (!ISO_DATE_PREFIX.test(value) || Number.isNaN(date.getTime())) {
    throw new Error(`${flag}: not a valid date or ISO timestamp: ${value}`);
  }
  return date.toISOString();
}
