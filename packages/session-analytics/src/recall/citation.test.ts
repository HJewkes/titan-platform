import { describe, expect, it } from "vitest";
import { formatCitation, parseCitation, type RecallCitation } from "../recall-entry.js";

describe("recall citations", () => {
  it.each<[string, RecallCitation]>([
    ["t:0a1b2c3d:L42", { kind: "transcript", session8: "0a1b2c3d", line: 42 }],
    ["e:816277", { kind: "event", eventId: 816277 }],
  ])("reads and writes %s", (text, citation) => {
    expect(parseCitation(text)).toEqual(citation);
    expect(formatCitation(citation)).toBe(text);
  });

  it.each(["", "t:0a1b2c3d", "t:0a1b2c3:L1", "t:0a1b2c3d4:L1", "t:0a1b2c3d:L0", "t:0a1b2c3d:42", "e:0", "e:-1", "e:1.5", "e:99999999999999999999", "t:0a1b2c3d:L99999999999999999999", "see e:12", "e:12\n"])("refuses %j", (text) => {
    expect(parseCitation(text)).toBeNull();
  });

  it("will not write a citation it could not read back", () => {
    expect(() => formatCitation({ kind: "transcript", session8: "0a1b2c3d-4e5f", line: 3 })).toThrow(RangeError);
    expect(() => formatCitation({ kind: "event", eventId: 0 })).toThrow(RangeError);
  });
});
