import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { byRecDecision } from "./by-rec.js";
import type { ByRecFactsInput } from "./by-rec-facts.js";

const NOW = new Date("2026-03-10T00:00:00.000Z");
const ago = (hours: number, minutes = 0) => new Date(NOW.getTime() - hours * 3_600_000 - minutes * 60_000).toISOString();
const POLICY = { schema: "titan/auto-by-rec-policy@1" };
const DECLARED = { topic: "wording", spend: false, guarded: false } as const;
const RECOMMENDED = { answer: "a", by: "example-seat", rationale: "Shorter.", confidence: 0.8 };
const ELIGIBLE = { eligible: true, answer: "a" };
const AUTHORITY = { table: "example", family: "ANS", ruleId: "ANS-AU", resolvers: ["owner"] };

const FACTS: ByRecFactsInput = {
  source: "deposit", id: "deposit:example", initiative: "example", openedAt: ago(800), silentSince: ago(24),
  closed: false, expired: false, kind: "decide", door: "two-way", irreversible: false, onSilence: null,
  declaration: DECLARED, recommendation: RECOMMENDED, options: ["a", "b"], default: null, decisionClass: null,
  authority: null, holdClasses: [], ownerAtHead: [], ownerFlags: [], keys: ["ask:example/q1"], paths: [], headRef: null,
  category: null, op: null, audience: "owner", humanOnly: false, personal: false, changeRequested: false, blind: false,
  ship: false, planApproval: false, text: ["Which label reads better? Pick one."],
};

const decide = (facts: Record<string, unknown> = {}, policy: Record<string, unknown> = {}, now = NOW) =>
  byRecDecision({ ...FACTS, ...facts }, now, { ...POLICY, ...policy });
const refusal = (reason: string) => ({ eligible: false, reason });

describe("byRecDecision", () => {
  it("a question whose every fact is allowed is eligible for its recommended answer", () => {
    expect(decide()).toEqual(ELIGIBLE);
  });

  it.each(Object.keys(FACTS))("a question missing one fact refuses: %s", (fact) => {
    expect(decide({ [fact]: undefined })).toEqual(refusal(`malformed:${fact}`));
  });

  it.each([undefined, null, "facts", [], { ...FACTS, futureFact: false }])("facts that are no known record refuse: %#", (raw) => {
    expect(byRecDecision(raw, NOW, POLICY)).toEqual(refusal("malformed:facts"));
  });

  it.each([["a missing declaration", null], ["declared spend", { ...DECLARED, spend: true }], ["a declared guard", { ...DECLARED, guarded: true }]])("%s refuses", (_, declaration) => {
    expect(decide({ declaration })).toEqual(refusal("not-allowed:declaration"));
  });

  it.each(["security", "authority", "publish", "money", "ops", "other"])("each excluded topic refuses: %s", (topic) => {
    expect(decide({ declaration: { ...DECLARED, topic } })).toEqual(refusal("not-allowed:declaration"));
  });

  it.each([`pr:example/repo#1@${"a".repeat(40)}`, "session:example", "alarm:example", "Ask:example", "ask:", "example"])("a pr key refuses, as does any key of no allowed kind: %s", (key) => {
    expect(decide({ keys: ["ask:example", key] })).toEqual(refusal("not-allowed:keys"));
  });

  it.each(["conflict", "reasked", "related-answer"])("conflict, reasked and related-answer flags each refuse: %s", (flag) => {
    expect(decide({ ownerFlags: [flag] })).toEqual(refusal("not-allowed:ownerFlags"));
  });

  it.each([
    ".github/workflows/", "mergePolicy.ts", ".codewatch/check.json", "packages\\authority\\x", ".claude.json", ".env",
    "https://example.test", "*.{ts,tsx}", "mergePolicy\u200b.ts", "packages\uff0fauthority",
  ])("any path-shaped token refuses: %s", (token) => {
    expect(decide({ text: ["Fine.", `Change ${token} now`] })).toEqual(refusal("not-allowed:text"));
  });

  it.each(["40-dollar", "$.50", "40 US dollars", "€40", "40 USD", "40USD", "a few Euros", "\uff04 each", "dol\u00adlars", "the budget"])("any currency mention refuses: %s", (money) => {
    expect(decide({ text: [`It is ${money} more`] })).toEqual(refusal("not-allowed:text"));
  });

  it("money or a path in the rationale or an option refuses", () => {
    expect(decide({ recommendation: { ...RECOMMENDED, rationale: "Saves 40 USD" } })).toEqual(refusal("not-allowed:recommendation"));
    expect(decide({ options: ["a", "edit b.ts"] })).toEqual(refusal("not-allowed:options"));
  });

  it("slang for money passes the text check, which is its known limit", () => {
    expect(decide({ text: ["It is forty quid more"] })).toEqual(ELIGIBLE);
  });

  it.each([
    ["Let the example operator restart the message relay itself", "ops", "declaration"],
    ["Let a seat merge the release pull request under a standing plan", "authority", "declaration"],
    ["Should example-gate.json also need a second sign-off?", "planning", "text"],
  ])("the three real deposits in the finish plan's finding 5 refuse: %s", (text, topic, fact) => {
    expect(decide({ text: [text], declaration: null })).toEqual(refusal("not-allowed:declaration"));
    expect(decide({ text: [text], declaration: { ...DECLARED, topic } })).toEqual(refusal(`not-allowed:${fact}`));
  });

  it("23 h 59 m waits and 24 h is eligible", () => {
    expect(decide({ silentSince: ago(23, 59) })).toEqual(refusal("too-early"));
    expect(decide({ silentSince: ago(24) })).toEqual(ELIGIBLE);
  });

  it("an apply-default of 6 h waits 24 h, and one of 48 h waits 48 h", () => {
    const after = (afterHours: number, waited: number) => decide({ default: "a", onSilence: { action: "apply-default", afterHours }, silentSince: ago(waited) });

    expect([after(6, 23), after(48, 47)]).toEqual([refusal("too-early"), refusal("too-early")]);
    expect([after(6, 24), after(48, 48)]).toEqual([ELIGIBLE, ELIGIBLE]);
  });

  it("apply-default with no default refuses", () => {
    expect(decide({ onSilence: { action: "apply-default", afterHours: 24 } })).toEqual(refusal("not-allowed:onSilence"));
  });

  it("a question opened later, a future silence and an invalid clock each refuse", () => {
    expect(decide({ openedAt: ago(1) })).toEqual(refusal("too-early"));
    expect(decide({ silentSince: ago(-48) })).toEqual(refusal("too-early"));
    expect(decide({}, {}, new Date(Number.NaN))).toEqual(refusal("bad-now"));
  });

  it.each([undefined, null, {}, { ...POLICY, mode: "live" }, { ...POLICY, afterHours: 6 }, { ...POLICY, allow: [] }])("a missing or malformed policy refuses: %j", (policy) => {
    expect(byRecDecision(FACTS, NOW, policy)).toEqual(refusal("malformed:policy"));
  });

  it("the policy can turn it off, lengthen the wait or set a confidence floor", () => {
    expect(decide({}, { mode: "off" })).toEqual(refusal("mode-off"));
    expect(decide({}, { afterHours: 25 })).toEqual(refusal("too-early"));
    expect(decide({}, { minConfidence: 0.8 })).toEqual(ELIGIBLE);
    expect(decide({}, { minConfidence: 0.81 })).toEqual(refusal("below-confidence"));
    expect(decide({ recommendation: { ...RECOMMENDED, confidence: null } }, { minConfidence: 0 })).toEqual(refusal("below-confidence"));
  });

  it.each<[string, string, Record<string, unknown>]>([
    ["source", "deposit", {}],
    ["id", "deposit:EXAMPLE", {}],
    ["by", "Example-Seat", {}],
    ["class", "D1", { decisionClass: "D01" }],
    ["hold", "g10", { holdClasses: ["G10-review"] }],
    ["category", "release", { category: "Release" }],
    ["path", "docs", { paths: ["docs/a.md"] }],
    ["authority", "ans-", { authority: AUTHORITY }],
  ])("the owner's %s exclusion refuses", (field, value, facts) => {
    expect(decide(facts, { exclude: [{ field, value }] })).toEqual(refusal(`excluded:${field}`));
  });

  it("an exclusion that matches nothing changes nothing, and id takes no prefix", () => {
    expect(decide({}, { exclude: [{ field: "id", value: "deposit:" }, { field: "path", value: "docs" }] })).toEqual(ELIGIBLE);
  });
});

/** mulberry32: a seeded generator, so a failure names a reproducible case. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const JUNK = [undefined, null, Number.NaN, Infinity, "", " ", "UNKNOWN", 0, -1, true, {}, [], ["x"], [null]];
const APPLY = { action: "apply-default", afterHours: 6 };

/** The oracle: every raw value that may pass, written out by hand so it shares nothing with the allow table. */
const ALLOWED: Record<string, readonly unknown[]> = {
  source: ["round", "deposit"], id: ["UNKNOWN", "round:x"], initiative: ["UNKNOWN", "other"], openedAt: [ago(800), ago(30)],
  silentSince: [ago(24), ago(300)], closed: [false], expired: [false], kind: ["decide", "approve", " Decide"], door: ["two-way"],
  irreversible: [false], onSilence: [null, APPLY],
  declaration: ["design", "wording", "content", "planning"].map((topic) => ({ ...DECLARED, topic })),
  recommendation: [RECOMMENDED, { ...RECOMMENDED, answer: "b", rationale: null, confidence: null }],
  options: [["a", "b"], ["b"], ["x"]], default: [null, "a", "b"], decisionClass: [null], authority: [null], holdClasses: [[]],
  ownerAtHead: [[]], ownerFlags: [[]], keys: [[], ["ask:x", "topic:x"], ["component:x", "token:x"]], paths: [[]], headRef: [null],
  category: [null], op: [null], audience: ["owner"], humanOnly: [false], personal: [false], changeRequested: [false],
  blind: [false], ship: [false], planApproval: [false], text: [[], ["x"], ["Done. Next?"]],
};

/** Well-formed values that must refuse, beside the junk every fact is given. */
const FORBIDDEN: Record<string, readonly unknown[]> = {
  source: ["gate"], openedAt: [ago(2), "0"], silentSince: [ago(2), ago(-2)], kind: ["review", "do"], door: ["one-way"],
  onSilence: [{ action: "wait" }, { action: "expire", afterHours: 6 }], declaration: [{ ...DECLARED, topic: "ops" }, { ...DECLARED, spend: true }, { topic: "design" }],
  recommendation: [{ ...RECOMMENDED, answer: "c" }, { ...RECOMMENDED, confidence: Number.NaN }], options: [["a", "a"]], default: ["c"],
  decisionClass: ["D1", "D05"], authority: [AUTHORITY], holdClasses: [["g10-review"]], ownerAtHead: [["files-unread"]], ownerFlags: [["reasked"]],
  keys: [["pr:example/repo#1"], ["ask:x", "session:x"]], paths: [["docs/a.md"], ["../x"]], headRef: ["main"], category: ["design"], op: ["merge"],
  audience: ["operator"], text: [["40 USD"], ["x", "a/b"], ["see notes.md"]],
};

function oracle(facts: Record<string, unknown>): boolean {
  const listed = Object.entries(facts).every(([fact, value]) => ALLOWED[fact]?.some((allowed) => isDeepStrictEqual(allowed, value)));
  if (!listed) return false;
  const answer = isDeepStrictEqual(facts["recommendation"], RECOMMENDED) ? "a" : "b";
  const defaultAgrees = facts["default"] === null ? facts["onSilence"] === null : facts["default"] === answer;
  return defaultAgrees && Array.isArray(facts["options"]) && facts["options"].includes(answer);
}

describe("byRecDecision against an independent oracle", () => {
  it("is eligible exactly when every fact is on the hand-written list, over 5,000 seeded cases", () => {
    const next = random(6770);
    const pick = <T,>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!;
    const baseline = Object.fromEntries(Object.entries(ALLOWED).map(([fact, values]) => [fact, values[0]]));
    let eligible = 0;
    for (let index = 0; index < 5_000; index += 1) {
      const changed = Array.from({ length: 1 + Math.floor(next() * 3) }, () => {
        const fact = pick(Object.keys(FACTS));
        return [fact, pick(next() < 0.6 ? ALLOWED[fact]! : [...JUNK, ...(FORBIDDEN[fact] ?? [])])] as const;
      });
      const facts = { ...baseline, ...Object.fromEntries(changed) };
      const verdict = byRecDecision(facts, NOW, POLICY).eligible;
      expect({ index, changed, verdict }).toEqual({ index, changed, verdict: oracle(facts) });
      eligible += Number(verdict);
    }
    expect(eligible).toBeGreaterThan(500);
    expect(eligible).toBeLessThan(4_500);
  });
});
