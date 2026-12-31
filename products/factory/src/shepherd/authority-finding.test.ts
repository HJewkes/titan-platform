import { describe, expect, it } from "vitest";
import { authorityFinding } from "./authority-finding.js";

describe("what an adversary's review says widens", () => {
  it("keeps every paragraph that names the widening, on one line, without the verdict's own lines", () => {
    const review = "No bypass found.\n\n**Authority.** `register` now writes a mark,\nso that path is widened.\n\nProbes: widened input -> denied\n\nAuthority: widened\n\nThe widening is bounded.\n\nVerdict: MERGE";

    expect(authorityFinding(review)).toBe("**Authority.** `register` now writes a mark, so that path is widened. The widening is bounded.");
  });

  it("gives nothing when only the Authority line says widened", () => {
    expect(authorityFinding("Fine.\n\nAuthority: widened\nVerdict: MERGE")).toBeUndefined();
  });

  it("cuts a long finding to fit the gate's question", () => {
    expect(authorityFinding(`This widens ${"x".repeat(5_000)}`)!.length).toBeLessThanOrEqual(900);
  });
});
