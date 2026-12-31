import { describe, expect, it } from "vitest";
import { stopReason, type MachineReadings } from "./index.js";

const CLEAR: MachineReadings = { load5: 1, pressureLevel: 1, freeMemoryPct: 50 };
const LIMITS = { load5: 28, pressureLevel: 2, freeMemoryPct: 20 };

describe("stopReason", () => {
  it("names a load5 past the limit", () => {
    expect(stopReason({ ...CLEAR, load5: 29 }, LIMITS)).toBe("load5 29 (limit 28)");
  });

  it("is clear at a load5 equal to the limit", () => {
    expect(stopReason({ ...CLEAR, load5: 28 }, LIMITS)).toBeUndefined();
  });

  it("stops at the warn pressure level even under a low load", () => {
    expect(stopReason({ ...CLEAR, pressureLevel: 2 }, LIMITS)).toBe("memory pressure level 2 (limit 2)");
  });

  it("stops when free memory is under the floor", () => {
    expect(stopReason({ ...CLEAR, freeMemoryPct: 19 }, LIMITS)).toBe("free memory 19% (limit 20%)");
  });

  it("never stops on an unread pressure or free memory reading", () => {
    expect(stopReason({ load5: 1 }, LIMITS)).toBeUndefined();
  });

  it("applies the limits it is given", () => {
    expect(stopReason({ ...CLEAR, load5: 11 }, { load5: 10, pressureLevel: 2, freeMemoryPct: 20 })).toBe("load5 11 (limit 10)");
  });
});
