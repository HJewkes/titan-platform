import { Beat, MotionProvider, seekClock } from "@titan-design/react-ui/motion";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BEAT_SLOTS } from "./beat-slots.js";
import { VerdictCardBeat } from "./composition/beats/list-kinds.js";
import { revealFrom } from "./composition/beats/stage/reveal.js";
import { drawnTexts, type DrawnText } from "./drawn-texts.js";
import type { FilledBeat } from "./template-fill/fill.js";

const REASONS = [{ id: "reasons-1", text: "Both depot lanes keep their order" }];

const slotsOf = (verdict: string, call?: string) => BEAT_SLOTS["verdict-card"].parse({ verdict, reasons: REASONS, ...(call === undefined ? {} : { call }) });

function predicted(verdict: string, call?: string): DrawnText[] | undefined {
  const filled: FilledBeat = { id: "b1", spec: "verdict-card", ref: "verdict-card", slots: slotsOf(verdict, call), generated: {}, overridden: [], reveals: [], emphases: [], chips: [], hints: {} };
  return drawnTexts({ filled, chapter: "" });
}

/** The view's heading and chip texts, each with its parent tag and class as qa's probe reads them. */
function drawnByView(verdict: string, call?: string): DrawnText[] {
  const view = createElement(VerdictCardBeat, { slots: slotsOf(verdict, call), reveal: revealFrom([]), hints: {} });
  const beat = createElement(Beat, { startS: 0, durationS: 6, children: view });
  const html = renderToStaticMarkup(createElement(MotionProvider, { clock: seekClock(1), children: beat }));
  const beforeRows = html.slice(0, html.indexOf("<ul"));
  return [...beforeRows.matchAll(/<([a-z0-9]+)[^>]*?\sclass="([^"]*)"[^>]*>([^<]+)</g)].map(([, tag = "", cls = "", text = ""]) => ({ text, tag, cls }));
}

const rows: DrawnText[] = [{ text: "Both depot lanes keep their order", tag: "span", cls: "ex-list-text" }];

describe("the drawn texts of a verdict card", () => {
  it.each([
    ["Ship it: lanes hold", "Ship it"],
    ["SHIP IT: lanes hold", "Ship it"],
    ["Fix first: lanes hold", "Fix first"],
    ["Lanes hold", "Maybe"],
  ])("predicts the heading and chip the view draws for '%s' called '%s'", (verdict, call) => {
    // Arrange
    const view = drawnByView(verdict, call);

    // Act
    const texts = predicted(verdict, call);

    // Assert
    expect(view.map((shown) => shown.text)).toEqual([expect.stringMatching(/lanes hold/i), call]);
    expect(texts).toEqual([...view, ...rows]);
  });

  it("keeps the whole verdict as the heading and adds no chip when the card has no call", () => {
    // Arrange
    const view = drawnByView("Ship it: lanes hold");

    // Act
    const texts = predicted("Ship it: lanes hold");

    // Assert
    expect(view).toEqual([{ text: "Ship it: lanes hold", tag: "h2", cls: "ex-headline" }]);
    expect(texts).toEqual([...view, ...rows]);
  });
});
