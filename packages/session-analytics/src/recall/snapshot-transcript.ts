import { isUntypedPrompt, stripInjected } from "@titan-design/session-graph";
import { classifyInbound, decodeClaudeToolLines, parseGitIntent, parseTaskIntents, type ClaudeToolLine } from "@titan-design/session-read";
import type { LineageLink } from "./lineage.js";
import type { SnapshotClaim, SnapshotCut, SnapshotItem, SnapshotMessage, SnapshotPorts, SnapshotTouch } from "./snapshot-types.js";

export interface PullRequestMention extends SnapshotItem {
  pr: string;
  opened: boolean;
  head: string | null;
}
export interface SessionFacts {
  ownerMessages: SnapshotMessage[];
  opened: PullRequestMention[];
  claims: Map<string | null, SnapshotClaim>;
  tasks: SnapshotTouch[];
  branches: SnapshotTouch[];
}
interface TranscriptLine extends SnapshotItem {
  raw: string;
  record: Json;
}
type Json = Record<string, unknown>;
type ToolCall = Extract<ClaudeToolLine, { kind: "tool_call" }>;

const PULL_REQUEST = /([\w.-]+\/[\w.-]+)(?:#|\/pull\/)(\d+)/;

/** The first `<owner>/<repo>#<number>` or pull request URL in the text, in the short form. */
export function pullRequestIn(text: string): string | null {
  const [, repo, number] = PULL_REQUEST.exec(text) ?? [];
  return repo ? `${repo}#${number}` : null;
}

const time = (at: string): number => Date.parse(at);

/** The facts in `generation`'s transcripts up to the cut; a prompt that holds one of `briefs` is the launcher's, not the owner's. */
export async function readSession(ports: SnapshotPorts, generation: readonly LineageLink[], briefs: readonly string[], cut: SnapshotCut): Promise<SessionFacts> {
  const facts: SessionFacts = { ownerMessages: [], opened: [], claims: new Map(), tasks: [], branches: [] };
  const isBrief = briefMatcher(briefs);
  for (const link of new Map(generation.map((l) => [l.transcriptPath, l])).values()) {
    const calls = new Map<string, { call: ToolCall; line: TranscriptLine }>();
    for await (const line of linesBefore(ports, link, cut, link.transcriptPath === generation.at(-1)?.transcriptPath)) {
      if (isPrompt(line.record) && !isBrief(promptText(line.record))) noteTyped(facts, line);
      for (const tool of decodeClaudeToolLines([line.raw])) {
        const made = calls.get(tool.callId);
        if (tool.kind === "tool_call") calls.set(tool.callId, { call: tool, line });
        else if (made && tool.isError !== true) noteResult(facts, made.call, made.line, textOf(tool.output).trim());
      }
    }
  }
  return facts;
}

/** A brief pasted into a terminal looks typed. It can follow an initiative briefing, and a resumed session gets its own mid-transcript. */
function briefMatcher(briefs: readonly string[]): (prompt: string) => boolean {
  const squash = (text: string) => text.replace(/\s+/g, " ").trim();
  const known = briefs.map(squash).filter((brief) => brief !== "");
  return (prompt) => known.some((brief) => squash(prompt).includes(brief));
}

async function* linesBefore(ports: SnapshotPorts, link: LineageLink, cut: SnapshotCut, isCurrent: boolean): AsyncGenerator<TranscriptLine> {
  if (!link.transcriptPath || !link.sessionId) return;
  const size = (isCurrent ? cut.byteOffset : undefined) ?? Infinity;
  const session8 = link.sessionId.slice(0, 8);
  let [at, line, end] = [link.start ?? cut.at, 0, -1];
  for await (const raw of ports.transcriptLines(link.transcriptPath)) {
    line += 1;
    end += Buffer.byteLength(raw) + 1;
    if (end > size) return;
    const record = parseRecord(raw);
    if (!record) continue;
    if (typeof record.timestamp === "string" && !Number.isNaN(time(record.timestamp))) at = record.timestamp;
    if (time(at) <= time(cut.at)) yield { raw, record, at, citation: { kind: "transcript", session8, line } };
  }
}

const isJson = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const asJson = (value: unknown): Json | null => (isJson(value) ? value : null);

function parseRecord(raw: string): Json | null {
  try {
    return asJson(JSON.parse(raw));
  } catch {
    return null;
  }
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.flatMap((block) => asJson(block)?.text ?? []).join("\n") : "";
}

/** A prompt sent while the agent was working arrives as a `queued_command` attachment. */
const promptText = (record: Json): string => textOf(record.type === "attachment" ? asJson(record.attachment)?.prompt : asJson(record.message)?.content);

function isPrompt(record: Json): boolean {
  const arrival = record.type === "user" || asJson(record.attachment)?.type === "queued_command";
  return arrival && record.isSidechain !== true && classifyInbound(record).cause === "human_typed";
}

function noteTyped(facts: SessionFacts, { record, at, citation }: TranscriptLine): void {
  const text = stripInjected(promptText(record));
  const entrypoint = typeof record.entrypoint === "string" ? record.entrypoint : null;
  if (text && !isUntypedPrompt(classifyInbound(record), false, entrypoint)) facts.ownerMessages.push({ at, citation, from: "human", msgId: null, text });
}

function noteResult(facts: SessionFacts, call: ToolCall, { at, citation }: TranscriptLine, output: string): void {
  const input = asJson(call.input) ?? {};
  const verb = call.name.slice(call.name.lastIndexOf("__") + 2);
  const worktreePath = typeof input.worktree_path === "string" && input.worktree_path ? input.worktree_path : null;
  if (call.name === "Bash" && typeof input.command === "string") noteCommand(facts, input.command, output, { at, citation });
  // A refused claim is an ordinary result that names the holder.
  else if (verb === "chat_claim" && output.startsWith("Claimed")) {
    facts.claims.set(worktreePath, { at, citation, worktreePath, patterns: Array.isArray(input.patterns) ? input.patterns.map(String) : [] });
  } else if (verb === "chat_release") {
    if (worktreePath === null) facts.claims.clear();
    else facts.claims.delete(worktreePath);
  }
}

function noteCommand(facts: SessionFacts, command: string, output: string, item: SnapshotItem): void {
  facts.tasks.push(...parseTaskIntents(command).map(({ taskId }) => ({ ...item, id: taskId })));
  const branch = parseGitIntent(command)?.setBranch;
  if (branch) facts.branches.push({ ...item, id: branch });
  // `gh pr create` prints the new pull request's URL last.
  const pr = /\bpr\s+create\b/.test(command) ? pullRequestIn(output.split("\n").at(-1)!) : null;
  if (pr) facts.opened.push({ ...item, pr, opened: true, head: null });
}
