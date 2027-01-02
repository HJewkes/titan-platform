import { describe, expect, it } from "vitest";
import { EXTRACT_VERSION } from "./audit-events.js";

describe("EXTRACT_VERSION", () => {
  it("is 11 so graphs indexed before comments and quoted env assignments were skipped re-extract their audit facet", () => {
    expect(EXTRACT_VERSION).toBe(11);
  });
});
