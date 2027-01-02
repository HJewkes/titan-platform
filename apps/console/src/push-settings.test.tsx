// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import { embedSnapshot, pageDataSource } from "@titan-design/react-app";
import { errorEnvelope, successEnvelope } from "@titan-design/registry";
import { SNAPSHOT_FORMAT, snapshotKey, type Snapshot } from "@titan-design/rpc-client";
import type { ServedCommands } from "./data/rpc.js";
import { renderPage } from "./render-page.test-helpers.js";

type PushStatus = ServedCommands["push.status"]["result"];

afterEach(cleanup);

const AT = Date.parse("2031-01-06T10:00:00.000Z");
const ACTIVE: Exclude<PushStatus, { mode: "off" }> = { mode: "shadow", hasSender: true, phones: 0, sweptAt: AT, gaps: 0, failed: false, sentToday: 3, dailyLimit: 8, recent: [{ at: AT, lane: "gathered", items: 2 }] };

function renderConfig(call: Snapshot["calls"][string]): void {
  const snapshot: Snapshot = { format: SNAPSHOT_FORMAT, createdAt: "2031-01-06T10:00:00.000Z", calls: { [snapshotKey("push.status", {})]: call } };
  const page = new DOMParser().parseFromString(embedSnapshot("<html><head></head><body></body></html>", snapshot), "text/html");
  renderPage(pageDataSource({ doc: page }), "#/config");
}

async function cardFor(status: PushStatus): Promise<HTMLElement> {
  renderConfig(successEnvelope(status));
  return screen.findByTestId("push-settings");
}

describe("the phone notifications card", () => {
  it("says push is off and nothing else about it", async () => {
    const card = await cardFor({ mode: "off" });

    expect(within(card).getByText("Push is off")).toBeTruthy();
    expect(card.textContent).not.toMatch(/phone is|phones|immediate notices/);
  });

  it("shows shadow mode, today's count and the newest notices", async () => {
    const card = await cardFor(ACTIVE);

    expect(within(card).getByText("Push is in shadow: notices are logged and nothing is sent")).toBeTruthy();
    expect(within(card).getByText("3 of 8 immediate notices today")).toBeTruthy();
    expect(within(card).getByTestId("push-notice").textContent).toMatch(/gathered, 2 items$/);
  });

  it("says plainly when on sends nothing", async () => {
    const card = await cardFor({ ...ACTIVE, mode: "on", hasSender: false });

    expect(within(card).getByText("Push is on, but this version cannot send yet, so nothing is sent")).toBeTruthy();
  });

  it("says when unreadable inbox sources hold notices back", async () => {
    const card = await cardFor({ ...ACTIVE, gaps: 2 });

    expect(within(card).getByText("Held back: 2 inbox sources could not be read")).toBeTruthy();
  });

  it("shows the read's error when the daemon does not answer", async () => {
    renderConfig(errorEnvelope("push read failed", 70));

    expect(await screen.findByText(/Could not load push status: .*push read failed/)).toBeTruthy();
  });
});
