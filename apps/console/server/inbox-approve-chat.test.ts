import { describe, expect, it } from "vitest";
import type { BrokerEvent } from "@titan-design/chat-protocol/agents";
import type { AgentsSource } from "./agents.js";
import { approveChatReadBackOf, verdictFor, type ApproveChatReadBack } from "./inbox-approve-chat.js";

const MSG = "msg-0042";
const LONG_COMMAND = "x".repeat(4_000);

const promptRow = (meta: Record<string, string>): BrokerEvent => ({ msgId: MSG, kind: "approval_request", from: "agent-1", text: "Bash: example command", at: 1_000, meta: { tool_name: "Bash", ...meta } });

async function readBackOf(meta: Record<string, string>): Promise<ApproveChatReadBack> {
  const unused = () => Promise.reject(new Error("not read by this read-back"));
  const agents: AgentsSource = { broker: { read: unused, history: unused, queue: async () => [promptRow(meta)] }, eventsDbPath: "unused", seatPrefixes: [] };
  const readBack = await approveChatReadBackOf(agents, { kind: "approve-chat", msgId: MSG });
  if (typeof readBack === "string") throw new Error(readBack);
  return readBack;
}

describe("the approve-chat read-back of a permission prompt", () => {
  it("offers Allow and Deny on a background agent's whole 4,000-character command", async () => {
    const preview = JSON.stringify({ command: LONG_COMMAND });

    const readBack = await readBackOf({ source: "hook", input_preview: preview });

    expect(readBack).toMatchObject({ inputPreview: preview, complete: true, choices: ["allow", "deny"] });
  });

  it("offers Deny only for an interactive session's prompt, even when its preview parses, and refuses Allow", async () => {
    const readBack = await readBackOf({ input_preview: JSON.stringify({ command: "echo example" }) });

    expect(readBack).toMatchObject({ complete: false, choices: ["deny"] });
    expect(() => verdictFor(readBack, "allow")).toThrow("a permission tap takes deny, not allow");
    expect(verdictFor(readBack, "deny")).toBe("deny");
  });

  it.each([
    ["cut short", '{"command":"echo exam'],
    ["empty", ""],
  ])("offers Deny only when a background agent's input is %s", async (_name, preview) => {
    const readBack = await readBackOf({ source: "hook", input_preview: preview });

    expect(readBack).toMatchObject({ complete: false, choices: ["deny"] });
  });
});
