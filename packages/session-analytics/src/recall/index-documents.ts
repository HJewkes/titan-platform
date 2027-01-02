import { isUntypedPrompt, stripInjected } from "@titan-design/session-graph";
import { classifyInbound, commandHeads, decodeClaudeToolLines, normalizedSearchText, toolFamily } from "@titan-design/session-read";
import { asJson, isPrompt, parseRecord, promptText, type Json } from "./snapshot-transcript.js";
import type { EventRow } from "./snapshot-types.js";

/** What one source line says, in the one form it is both indexed and quoted in. */
export interface RecallDocument {
  field: "assistant" | "prompt" | "summary" | "message";
  /** Null for the agent whose transcript it is. */
  speaker: string | null;
  text: string;
  /** Names and message ids the source states in a field of its own. */
  names: string[];
  at: string | null;
}

const BUS_KINDS = new Set(["message", "broadcast", "question", "answer", "decided"]);
const AGENT_CHAT_TOOLS = new Set(["chat_send", "chat_broadcast", "chat_ask", "chat_notify", "chat_decide", "chat_endorse", "agent_spawn", "agent_teleport"]);
const SPAWN_AND_MESSAGE_TOOLS = new Set(["Agent", "Task", "SendMessage"]);
const TASK_OR_GIT_COMMAND = /^(?:git|gh|active-work|aw|agent-chat)(?: |$)/;
const NAME_FIELDS = ["to", "to_tag", "name", "predecessor", "in_reply_to"];

/** Null for a line that holds nothing recall covers, such as a tool result, an injected turn or a subagent's line. */
export function transcriptDocument(raw: string): (RecallDocument & { isPrompt: boolean }) | null {
  const record = parseRecord(raw);
  if (!record || record.isSidechain === true) return null;
  const at = typeof record.timestamp === "string" && !Number.isNaN(Date.parse(record.timestamp)) ? record.timestamp : null;
  if (record.type === "assistant") {
    const inputs = [...decodeClaudeToolLines([raw])].flatMap((line) => {
      const input = line.kind === "tool_call" ? asJson(line.input) : null;
      return input && line.kind === "tool_call" && isCovered(line.name, input) ? [input] : [];
    });
    const text = [promptText(record), ...inputs.map(normalizedSearchText)].filter(Boolean).join("\n");
    return said({ field: "assistant", speaker: null, text, names: inputs.flatMap(namesIn), at }, false);
  }
  const inbound = classifyInbound(record);
  if (record.type === "user" && inbound.cause === "compaction") return said({ field: "summary", speaker: "compaction", text: promptText(record), names: [], at }, false);
  if (!isPrompt(record)) return null;
  const entrypoint = typeof record.entrypoint === "string" ? record.entrypoint : null;
  const text = isUntypedPrompt(inbound, false, entrypoint) ? "" : stripInjected(promptText(record));
  return { field: "prompt", speaker: "human", text, names: [], at, isPrompt: true };
}

/** Null for a row that is no message, or one with no text. */
export function eventDocument(row: EventRow): RecallDocument | null {
  if (!BUS_KINDS.has(row.kind) || !row.body?.trim()) return null;
  const names = [row.actor, row.target, row.msgId, row.ref].filter((name) => name !== null);
  return { field: "message", speaker: row.actor, text: row.body, names, at: row.at };
}

const said = (document: RecallDocument, isPromptLine: boolean) => (document.text.trim() ? { ...document, isPrompt: isPromptLine } : null);

function isCovered(name: string, input: Json): boolean {
  if (name === "Bash") return typeof input.command === "string" && commandHeads(input.command).some((head) => TASK_OR_GIT_COMMAND.test(head));
  const { family, mcpServer } = toolFamily(name);
  if (family === "mcp_agentchat") return AGENT_CHAT_TOOLS.has(name.slice(name.lastIndexOf("__") + 2));
  // `active__task__add` names its noun before its verb.
  const isAboutTasks = () => name.split("__").slice(2).some((part) => part.includes("task"));
  return SPAWN_AND_MESSAGE_TOOLS.has(name) || (mcpServer !== null && mcpServer.includes("active-work") && isAboutTasks());
}

const namesIn = (input: Json): string[] => NAME_FIELDS.flatMap((field) => input[field]).filter((name): name is string => typeof name === "string" && name !== "");
