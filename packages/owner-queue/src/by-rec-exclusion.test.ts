import { describe, expect, it } from "vitest";
import { byRecPolicySchema } from "./by-rec-schema.js";

const policy = (field: string, value: string) =>
  byRecPolicySchema.safeParse({ schema: "titan/auto-by-rec-policy@1", exclude: [{ field, value }] });

describe("byRecPolicySchema exclusion values", () => {
  it.each([
    ["source", " gate ", "gate"],
    ["id", " deposit:Example ", "deposit:Example"],
    ["class", "D01", "D1"],
    ["class", "d21", "D21"],
    ["hold", "G10", "g10"],
    ["category", " Money ", "money"],
    ["by", " Example-Seat ", "Example-Seat"],
    ["path", "./.github/", ".github"],
    ["authority", "rel-", "REL-"],
  ])("spells a %s exclusion of %j as the facts do: %j", (field, value, canonical) => {
    expect(policy(field, value).data?.exclude).toEqual([{ field, value: canonical }]);
  });

  it.each([
    ["source", "chat"],
    ["source", "Gate"],
    ["class", "g10"],
    ["path", "/etc/example"],
    ["path", "../example"],
    ["path", "docs\\example"],
    ["path", "./"],
  ])("refuses a %s exclusion of %j, which no fact can match", (field, value) => {
    const [issue] = policy(field, value).error?.issues ?? [];

    expect(issue?.path).toEqual(["exclude", 0, "value"]);
    expect(issue?.message).toContain(`this ${field} exclusion can never match`);
  });

  it("keeps the note on a canonicalised exclusion", () => {
    const parsed = byRecPolicySchema.parse({
      schema: "titan/auto-by-rec-policy@1",
      exclude: [{ field: "class", value: "D01", note: "example note" }],
    });

    expect(parsed.exclude).toEqual([{ field: "class", value: "D1", note: "example note" }]);
  });
});
