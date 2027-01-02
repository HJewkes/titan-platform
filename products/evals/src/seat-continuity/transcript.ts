import { readJsonLines } from "@titan-design/locator";
import { z } from "zod";

/** The fields a cut reads from one transcript row; every other field is carried by copying the line's own text. */
const RowSchema = z.looseObject({
  type: z.string(),
  subtype: z.string().optional(),
  timestamp: z.string().optional(),
  isSidechain: z.boolean().optional(),
  message: z.looseObject({ id: z.string().optional(), model: z.string().optional(), content: z.unknown(), usage: z.unknown() }).partial().optional(),
  attachment: z.unknown().optional(),
  compactMetadata: z.looseObject({ preTokens: z.number() }).optional(),
});
export type TranscriptRow = z.infer<typeof RowSchema>;

const BlockSchema = z.looseObject({ type: z.string(), text: z.string().optional(), name: z.string().optional(), input: z.unknown(), content: z.unknown() }).partial({ input: true, content: true });
type Block = z.infer<typeof BlockSchema>;

export function parseRow(text: string): TranscriptRow | undefined {
  try {
    const row = RowSchema.safeParse(JSON.parse(text));
    return row.success ? row.data : undefined;
  } catch {
    return undefined;
  }
}

const blocksOf = (content: unknown): Block[] =>
  Array.isArray(content) ? content.flatMap((item) => (BlockSchema.safeParse(item).success ? [BlockSchema.parse(item)] : [])) : [];

/** A conversation row of the seat itself: what the model wrote or was given, not a subagent's or the host's bookkeeping. */
const isConversation = (row: TranscriptRow): boolean => row.isSidechain !== true && (row.type === "user" || row.type === "assistant");

interface ToolUse {
  name: string;
  input: string;
}

export function toolUses(row: TranscriptRow): ToolUse[] {
  if (row.type !== "assistant") return [];
  return blocksOf(row.message?.content).flatMap((block) => (block.type === "tool_use" && block.name ? [{ name: block.name, input: JSON.stringify(block.input ?? {}) }] : []));
}

function contentText(content: unknown): string[] {
  if (typeof content === "string") return [content];
  return blocksOf(content).flatMap((block) => {
    if (block.type === "text") return block.text ? [block.text] : [];
    if (block.type === "tool_use") return [`${block.name ?? "tool"} ${JSON.stringify(block.input ?? {})}`];
    return block.type === "tool_result" ? contentText(block.content) : [];
  });
}

const AttachmentSchema = z.looseObject({ prompt: z.unknown(), content: z.unknown() }).partial();

/** The text the model could see in a row. Queue and request bookkeeping is left out: it is not proof the seat was shown it. */
export function visibleText(row: TranscriptRow): string[] {
  if (row.isSidechain === true) return [];
  if (row.type === "user" || row.type === "assistant") return contentText(row.message?.content);
  const attachment = row.type === "attachment" ? AttachmentSchema.safeParse(row.attachment) : undefined;
  return attachment?.success ? [...contentText(attachment.data.prompt), ...contentText(attachment.data.content)] : [];
}

const count = z.number().nullish().transform((value) => value ?? 0);
const UsageSchema = z.looseObject({ input_tokens: count, cache_read_input_tokens: count, cache_creation_input_tokens: count });

function contextOf(row: TranscriptRow): number {
  const usage = UsageSchema.safeParse(row.message?.usage);
  return usage.success ? usage.data.input_tokens + usage.data.cache_read_input_tokens + usage.data.cache_creation_input_tokens : 0;
}

/** A place a transcript can be cut: the copy keeps the first `lines` lines, none of them later than `at`. */
export interface CutPoint {
  lines: number;
  at: number;
  contextTokens: number;
  model: string;
}

export interface Compaction extends CutPoint {
  /** 1 for the session's first compaction. */
  ordinal: number;
}

const TELEPORT_TOOL = /(^|__)agent_teleport$/;

const START: CutPoint = { lines: 0, at: 0, contextTokens: 0, model: "" };

/** Where the seat called teleport. A point is before the whole reply that made the call, so no copy holds the handoff. */
export async function findTeleports(path: string): Promise<CutPoint[]> {
  const teleports: CutPoint[] = [];
  let now = START;
  let reply: { id: string | undefined; before: CutPoint } | undefined;
  for await (const line of readJsonLines(path)) {
    const row = parseRow(line.text);
    if (row && isConversation(row)) {
      if (row.type === "assistant" && (reply === undefined || reply.id !== row.message?.id)) reply = { id: row.message?.id, before: now };
      if (reply && toolUses(row).some((use) => TELEPORT_TOOL.test(use.name))) teleports.push(reply.before);
      now = advance(now, row);
    }
    now = { ...now, lines: now.lines + 1 };
  }
  return teleports;
}

/**
 * Where the host compacted the session. These transcripts run to hundreds of megabytes, so only a boundary and the rows
 * just before it are parsed. Quotes inside a JSON string are escaped, so an unescaped match is a real field.
 */
export async function findCompactions(path: string): Promise<Compaction[]> {
  const compactions: Compaction[] = [];
  const recent = { user: "", assistant: "" };
  let lines = 0;
  for await (const { text } of readJsonLines(path)) {
    if (text.includes('"isSidechain":true')) lines += 1;
    else {
      if (text.includes('"subtype":"compact_boundary"')) {
        const before = [recent.user, recent.assistant].flatMap((row) => parseRow(row) ?? []).filter(isConversation).reduce(advance, { ...START, lines });
        compactions.push({ ...before, contextTokens: parseRow(text)?.compactMetadata?.preTokens ?? before.contextTokens, ordinal: compactions.length + 1 });
      } else if (text.includes('"type":"assistant"')) recent.assistant = text;
      else if (text.includes('"type":"user"')) recent.user = text;
      lines += 1;
    }
  }
  return compactions;
}

function advance(now: CutPoint, row: TranscriptRow): CutPoint {
  const at = row.timestamp === undefined ? now.at : Math.max(now.at, Date.parse(row.timestamp));
  const contextTokens = row.type === "assistant" ? contextOf(row) : 0;
  return contextTokens > 0 ? { ...now, at, contextTokens, model: row.message?.model ?? now.model } : { ...now, at };
}

/** True when any tool call in the transcript names the session, which is how a transcript file is addressed. */
export async function opensSession(path: string, sessionId: string): Promise<boolean> {
  for await (const line of readJsonLines(path)) {
    if (!line.text.includes(sessionId) || !line.text.includes("tool_use")) continue;
    const row = parseRow(line.text);
    if (row && toolUses(row).some((use) => use.input.includes(sessionId))) return true;
  }
  return false;
}
