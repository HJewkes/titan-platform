import { describe, expect, it } from "vitest";
import { EXTRACT_VERSION } from "./audit-events.js";

describe("EXTRACT_VERSION", () => {
  it("is 10 so graphs indexed before MultiEdit and NotebookEdit counted as writes re-extract their audit facet", () => {
    expect(EXTRACT_VERSION).toBe(10);
  });
});
