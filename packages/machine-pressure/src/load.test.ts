import { describe, expect, it } from "vitest";
import { readLoad5 } from "./index.js";

describe("readLoad5", () => {
  it("reads the five-minute load average", () => {
    expect(readLoad5(() => [13.5, 12.25, 11])).toBe(12.25);
  });

  it("reads 0 when the source gives no five-minute average", () => {
    expect(readLoad5(() => [])).toBe(0);
  });
});
