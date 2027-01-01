// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { InboxReadBack, type InboxReady } from "./InboxReadBack.js";

const NOW = "2031-03-05T12:00:00.000Z";

function renderPrompt(inputPreview: string, complete: boolean): void {
  const readBack = {
    msgId: "msg-1",
    kind: "permission" as const,
    tool: "Bash",
    inputPreview,
    description: "Run the example command",
    asker: "agent-1",
    complete,
    choices: complete ? (["allow", "deny"] as ["allow", "deny"]) : (["deny"] as ["deny"]),
    effect: "Answer agent-1's permission prompt for Bash",
  };
  const prepared: InboxReady = { status: "ready", itemId: "perm-1", action: { kind: "approve-chat", msgId: "msg-1" }, readBack, readAt: NOW, confirm: "c".repeat(64), expiresAt: NOW };
  render(<InboxReadBack prepared={prepared} />);
}

const input = (): HTMLElement => screen.getByTestId("inbox-readback-input");
const length = (): string | null => screen.getByTestId("inbox-readback-length").textContent;

afterEach(() => {
  cleanup();
});

describe("a permission prompt's input in the read-back", () => {
  it("wraps a 4,000-character one-line command and shows it whole with its length", () => {
    const command = "x".repeat(4_000);

    renderPrompt(JSON.stringify({ command }), true);

    expect(input().textContent).toBe(command);
    expect(input().className).toContain("whitespace-pre-wrap");
    expect(input().className).toContain("break-words");
    expect(length()).toBe("Whole command, 4,000 characters");
  });

  it("shows a command's line breaks as line breaks, with its other fields beside it", () => {
    const command = "cd example &&\n  run example";

    renderPrompt(JSON.stringify({ command, run_in_background: true }), true);

    expect(input().textContent).toBe(command);
    expect(screen.queryByTestId("inbox-readback-other-input")?.textContent).toBe('{\n  "run_in_background": true\n}');
  });

  it("shows another tool's input indented and whole", () => {
    const fields = { file_path: "example.txt", content: "one" };

    renderPrompt(JSON.stringify(fields), true);

    expect(input().textContent).toBe(JSON.stringify(fields, null, 2));
    expect(length()).toMatch(/^Whole input, \d+ characters$/);
  });

  it("says a preview that may be shortened is answered at its session, without calling it whole", () => {
    renderPrompt('{"command":"echo exam', false);

    expect(input().textContent).toBe('{"command":"echo exam');
    expect(length()).toBe("21 characters shown, possibly shortened. To allow it, answer in that session.");
  });
});
