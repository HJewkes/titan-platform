import { describe, expect, it } from "vitest";
import { byRecPolicySchema, byRecRowSchema } from "./by-rec-schema.js";
import { BY_REC_RESOLVER } from "./schema.js";

const policy = (overrides: Record<string, unknown> = {}) => byRecPolicySchema.safeParse({ schema: "titan/auto-by-rec-policy@1", ...overrides });

const ROW = {
  schema: "titan/auto-by-rec@1",
  subject: { source: "deposit", id: "deposit:example", summary: "Pick a label" },
  recommendation: { answer: "a", by: "example-seat", rationale: "shorter", confidence: 0.9 },
  openedAt: "2026-03-01T00:00:00.000Z",
  resolvedAt: "2026-03-02T00:05:00.000Z",
  facts: { door: "two-way", keys: ["ask:example"] },
  mode: "shadow",
  result: "would-resolve",
  resolver: BY_REC_RESOLVER,
};

describe("byRecPolicySchema", () => {
  it("a policy file with no settings is shadow mode with a 24 h wait", () => {
    expect(policy().data).toEqual({ schema: "titan/auto-by-rec-policy@1", mode: "shadow", afterHours: 24, exclude: [] });
  });

  it("a policy file can switch the sweeps off", () => {
    expect(policy({ mode: "off" }).data?.mode).toBe("off");
  });

  it("a policy file with mode live does not parse", () => {
    expect(policy({ mode: "live" }).success).toBe(false);
  });

  it("afterHours below 24 does not parse", () => {
    expect(policy({ afterHours: 23 }).success).toBe(false);
    expect(policy({ afterHours: 24 }).success).toBe(true);
  });

  it("a policy file that tries to allow something does not parse", () => {
    expect(policy({ allow: ["money"] }).success).toBe(false);
  });

  it("a policy file with a well-formed exclusion parses", () => {
    expect(policy({ exclude: [{ field: "class", value: "D1", note: "ask me" }] }).success).toBe(true);
  });

  it.each([
    ["an unknown field", { field: "title", value: "money" }, "invalid_value"],
    ["an unknown key", { field: "class", value: "D1", allow: true }, "unrecognized_keys"],
    ["an empty value", { field: "class", value: "" }, "too_small"],
    ["a blank value", { field: "class", value: "   " }, "too_small"],
  ])("an exclusion with %s does not parse", (_case, entry, code) => {
    expect(policy({ exclude: [entry] }).error?.issues.map((issue) => issue.code)).toContain(code);
  });

  it.each([0, 1])("minConfidence %s parses", (minConfidence) => {
    expect(policy({ minConfidence }).success).toBe(true);
  });

  it("minConfidence below 0 does not parse", () => {
    expect(policy({ minConfidence: -0.01 }).success).toBe(false);
  });

  it("minConfidence above 1 does not parse", () => {
    expect(policy({ minConfidence: 1.01 }).success).toBe(false);
  });

  it("afterHours above 720 does not parse", () => {
    expect(policy({ afterHours: 721 }).success).toBe(false);
    expect(policy({ afterHours: 720 }).success).toBe(true);
  });
});

describe("byRecRowSchema", () => {
  it("round-trips a log row", () => {
    expect(byRecRowSchema.parse(JSON.parse(JSON.stringify(ROW)))).toEqual(ROW);
  });

  it.each([
    ["attributed to the owner", { resolver: { class: "owner", id: "owner" } }],
    ["written in live mode", { mode: "live" }],
    ["claiming it resolved something", { result: "resolved" }],
  ])("refuses a row %s", (_case, overrides) => {
    expect(byRecRowSchema.safeParse({ ...ROW, ...overrides }).success).toBe(false);
  });
});
