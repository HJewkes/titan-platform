import { describe, expect, it } from "vitest";
import { normalizeTimeBound } from "./time-bound.js";

describe("normalizeTimeBound", () => {
  it("converts an offset timestamp to UTC", () => {
    expect(normalizeTimeBound("2026-09-01T00:00:00-06:00", "--since")).toBe("2026-09-01T06:00:00.000Z");
  });

  it("reads a zoneless timestamp as UTC, not as machine-local time", () => {
    expect(normalizeTimeBound("2026-09-01T12:00", "--since")).toBe("2026-09-01T12:00:00.000Z");
    expect(normalizeTimeBound("2026-09-01 12:00:00", "--since")).toBe("2026-09-01T12:00:00.000Z");
  });

  it("reads a date as UTC midnight", () => {
    expect(normalizeTimeBound("2026-09-01", "--until")).toBe("2026-09-01T00:00:00.000Z");
  });

  it.each(["not-a-date", "", "September 1 2026", "2026-13-45"])("rejects %j naming the flag", (value) => {
    expect(() => normalizeTimeBound(value, "--until")).toThrow("--until: not a valid date or ISO timestamp");
  });
});
