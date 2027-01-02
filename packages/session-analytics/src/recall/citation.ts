/** A pointer to one transcript line or one event-log row. */
export type RecallCitation = { kind: "transcript"; session8: string; line: number } | { kind: "event"; eventId: number };

const TRANSCRIPT_FORM = /^t:([0-9a-f]{8}):L([1-9]\d*)$/;
const EVENT_FORM = /^e:([1-9]\d*)$/;

/** The citation as `t:<session8>:L<line>` or `e:<event id>`. Throws on one that `parseCitation` would refuse. */
export function formatCitation(citation: RecallCitation): string {
  const text = citation.kind === "event" ? `e:${citation.eventId}` : `t:${citation.session8}:L${citation.line}`;
  if (!parseCitation(text)) throw new RangeError(`not a citation: ${text}`);
  return text;
}

/** Null unless the whole text is one citation. */
export function parseCitation(text: string): RecallCitation | null {
  const [, session8, line] = TRANSCRIPT_FORM.exec(text) ?? [];
  if (session8 && Number.isSafeInteger(Number(line))) return { kind: "transcript", session8, line: Number(line) };
  const eventId = Number(EVENT_FORM.exec(text)?.[1]);
  return Number.isSafeInteger(eventId) ? { kind: "event", eventId } : null;
}
