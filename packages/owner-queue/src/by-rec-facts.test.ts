import { describe, expect, it } from "vitest";
import { byRecFactsSchema, type ByRecFactsInput } from "./by-rec-facts.js";

const OPENED = "2026-03-01T00:00:00.000Z";
const FACTS: ByRecFactsInput = {
  source: "deposit",
  id: "deposit:example",
  initiative: "example",
  openedAt: OPENED,
  silentSince: null,
  closed: false,
  expired: false,
  kind: "decide",
  door: "two-way",
  irreversible: false,
  onSilence: null,
  declaration: { topic: "wording", spend: false, guarded: false },
  recommendation: { answer: "a", by: "example-seat", rationale: null, confidence: null },
  options: ["a", "b"],
  default: null,
  decisionClass: null,
  authority: null,
  holdClasses: [],
  ownerAtHead: [],
  ownerFlags: [],
  keys: [],
  paths: [],
  headRef: null,
  category: null,
  op: null,
  audience: "owner",
  humanOnly: false,
  personal: false,
  changeRequested: false,
  blind: false,
  ship: false,
  planApproval: false,
  text: [],
};

const read = (overrides: Record<string, unknown>) => byRecFactsSchema.parse({ ...FACTS, ...overrides });

/** Facts with a stated "none" of `null`. Every other fact must refuse it; each new fact belongs in one of the two lists. */
const NULLABLE = ["silentSince", "onSilence", "declaration", "default", "decisionClass", "authority", "headRef", "category", "op"];
const NON_NULLABLE = [
  "source", "id", "initiative", "openedAt", "closed", "expired", "kind", "door", "irreversible", "recommendation",
  "options", "holdClasses", "ownerAtHead", "ownerFlags", "keys", "paths", "audience", "humanOnly", "personal",
  "changeRequested", "blind", "ship", "planApproval", "text",
];

/** The facts a parse refuses, by name; empty when it admits them all. */
function malformed(raw: unknown): string[] {
  const issues = byRecFactsSchema.safeParse(raw).error?.issues ?? [];
  return [...new Set(issues.flatMap((issue) => (issue.code === "unrecognized_keys" && issue.path.length === 0 ? issue.keys : [String(issue.path[0])])))];
}

const authority = (overrides: Record<string, unknown> = {}) => ({ table: "authority", family: "SPN", ruleId: "SPN-AU", resolvers: ["owner"], ...overrides });
const recommendation = (overrides: Record<string, unknown>) => ({ ...FACTS.recommendation, ...overrides });

describe("byRecFactsSchema", () => {
  it("admits facts that state every none explicitly", () => {
    expect(byRecFactsSchema.parse(FACTS)).toEqual({ ...FACTS, openedAt: Date.parse(OPENED) });
  });

  it("covers every fact in the schema", () => {
    expect(Object.keys(FACTS).sort()).toEqual(Object.keys(byRecFactsSchema.shape).sort());
  });

  it.each(Object.keys(byRecFactsSchema.shape))("deleting any one fact is malformed: %s", (fact) => {
    const rest = Object.fromEntries(Object.entries(FACTS).filter(([name]) => name !== fact));

    expect(malformed(rest)).toEqual([fact]);
  });

  it.each(Object.keys(byRecFactsSchema.shape))("an undefined or wrongly typed fact is malformed: %s", (fact) => {
    for (const value of [undefined, Number.NaN, 7, {}, [null]]) expect(malformed({ ...FACTS, [fact]: value })).toEqual([fact]);
  });

  it("sorts every fact in the schema into nullable or non-nullable", () => {
    expect([...NULLABLE, ...NON_NULLABLE].sort()).toEqual(Object.keys(byRecFactsSchema.shape).sort());
  });

  it.each(NON_NULLABLE)("a null fact with no null form is malformed: %s", (fact) => {
    expect(malformed({ ...FACTS, [fact]: null })).toEqual([fact]);
  });

  it.each(NULLABLE)("a null fact that states none is admitted: %s", (fact) => {
    expect(malformed({ ...FACTS, [fact]: null })).toEqual([]);
  });

  it("an unknown fact is malformed", () => {
    expect(malformed({ ...FACTS, futureFact: false })).toEqual(["futureFact"]);
  });

  it.each([null, undefined, "facts", []])("a subject that is not a record is malformed: %j", (raw) => {
    expect(byRecFactsSchema.safeParse(raw).success).toBe(false);
  });

  it.each([["D01", "D1"], ["D021", "D21"], [" d1 ", "D1"], ["D5", "D5"]])("%j reads as %s", (raw, row) => {
    expect(read({ decisionClass: raw }).decisionClass).toBe(row);
  });

  it("a NaN confidence is malformed", () => {
    expect(malformed({ ...FACTS, recommendation: recommendation({ confidence: Number.NaN }) })).toEqual(["recommendation"]);
  });

  it.each([
    ["paths", ["head/./src//a.ts"], ["head/src/a.ts"]],
    ["headRef", "refs/heads/feat/example", "feat/example"],
    ["holdClasses", [" G10-review"], ["g10-review"]],
    ["ownerAtHead", ["Files-Unread "], ["files-unread"]],
    ["category", " Release ", "release"],
    ["kind", "Decide", "decide"],
    ["options", [" a", "b "], ["a", "b"]],
    ["authority", authority({ family: "spn", ruleId: " spn-au" }), authority()],
    ["silentSince", "2026-03-01T02:00:00+02:00", Date.parse(OPENED)],
  ])("reads %s in one spelling", (fact, raw, canonical) => {
    expect(read({ [fact]: raw })).toHaveProperty(fact, canonical);
  });

  it.each<[string, unknown]>([
    ["paths", ["../x"]],
    ["paths", ["src/../../x"]],
    ["paths", ["/etc/x"]],
    ["paths", ["a\\b"]],
    ["paths", ["./"]],
    ["openedAt", "0"],
    ["openedAt", "yesterday"],
    ["openedAt", "2026-03-01"],
    ["silentSince", "2026-03-01T00:00:00"],
    ["initiative", " "],
    ["decisionClass", "X1"],
    ["decisionClass", ""],
    ["authority", authority({ family: "" })],
    ["authority", authority({ family: "RET" })],
    ["authority", authority({ note: "extra" })],
    ["options", []],
    ["options", ["a", "a "]],
    ["recommendation", recommendation({ confidence: 1.01 })],
    ["recommendation", { answer: "a", by: "example-seat" }],
    ["declaration", { topic: "wording", spend: false }],
    ["declaration", { topic: "gossip", spend: false, guarded: false }],
    ["ownerFlags", ["unheard-of"]],
    ["headRef", "refs/heads/"],
    ["onSilence", { action: "apply-default" }],
  ])("a malformed %s is refused: %j", (fact, value) => {
    expect(malformed({ ...FACTS, [fact]: value })).toEqual([fact]);
  });
});
