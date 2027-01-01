import { describe, expect, it } from "vitest";
import { verifyMarks } from "./writing-judge-verify.js";

const KNOWN = new Set(["jargon"]);

/** Each kept mark as its id and the text of the piece it spans. */
function verify(piece: string, marks: readonly { id: string; quote: string }[]) {
  const { kept, dropped } = verifyMarks(piece, marks, KNOWN);
  return { spans: kept.map(({ id, start, end }) => [id, piece.slice(start, end)]), dropped };
}

describe("writing judge quote tolerance", () => {
  // Each variant character is on one side only, so the quote matches only if the difference is tolerated.
  it.each([
    ["curly double quotes in the piece", "They call it “dead reckoning” at sea.", 'call it "dead reckoning" at', "call it “dead reckoning” at"],
    ["curly single quotes in the piece", "They call it ‘dead reckoning’ at sea.", "call it 'dead reckoning' at", "call it ‘dead reckoning’ at"],
    ["an en dash in the piece", "Check the north–south line first.", "the north-south line", "the north–south line"],
    ["an em dash in the quote", "Check the north-south line first.", "the north—south line", "the north-south line"],
    ["a non-breaking space in the piece", "The tide runs 4\u00a0knots here.", "runs 4 knots here", "runs 4\u00a0knots here"],
    ["a trailing ellipsis on the quote", "The keel holds the boat upright.", "keel holds the boat…", "keel holds the boat"],
  ])("keeps a quote despite %s, spanning exactly the quoted text", (_, piece, quote, span) => {
    expect(verify(piece, [{ id: "jargon", quote }])).toEqual({ spans: [["jargon", span]], dropped: 0 });
  });

  it("drops and counts a one-word quote", () => {
    expect(verify("The keel holds the boat upright.", [{ id: "jargon", quote: "keel" }])).toEqual({ spans: [], dropped: 1 });
  });

  it("drops and counts a mark whose id is not on the checklist", () => {
    const marks = [
      { id: "jargon", quote: "The keel" },
      { id: "unlisted", quote: "boat upright" },
    ];
    expect(verify("The keel holds the boat upright.", marks)).toEqual({ spans: [["jargon", "The keel"]], dropped: 1 });
  });
});
