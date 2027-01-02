import { describe, expect, it } from "vitest";
import { BY_REC_ALLOW } from "./by-rec-allow.js";
import { byRecFactsSchema } from "./by-rec-facts.js";

describe("BY_REC_ALLOW", () => {
  it("every fact has an allow rule", () => {
    expect(Object.keys(BY_REC_ALLOW).sort()).toEqual(Object.keys(byRecFactsSchema.shape).sort());
  });
});
