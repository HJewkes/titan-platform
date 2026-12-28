import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { byRecDecision, byRecSubjectOfItem } from "./by-rec.js";
import { BY_REC_FLOOR, isGuardPath, type ByRecSubject } from "./by-rec-floor.js";
import { BY_REC_RESOLVER, byRecPolicySchema, byRecRowSchema, type ByRecPolicy } from "./by-rec-schema.js";
import type { OwnerItem } from "./schema.js";
import { item } from "./test-fixtures.js";

const AUTHORITY_TABLE = new URL("../../authority/src/table.json", import.meta.url);
const AUTO_RESOLVABLE = new Set(["SPN", "RET", "UNT", "ANS"]);
const tableSchema = z.object({ rules: z.array(z.object({ id: z.string() })) });
const tableRowIds = (): string[] => tableSchema.parse(JSON.parse(readFileSync(AUTHORITY_TABLE, "utf8"))).rules.map((rule) => rule.id);

const OPENED = "2026-03-01T00:00:00.000Z";
const HOUR = 3_600_000;
const after = (ms: number): Date => new Date(Date.parse(OPENED) + ms);

function policy(overrides: Partial<ByRecPolicy> = {}): ByRecPolicy {
  return byRecPolicySchema.parse({ schema: "titan/auto-by-rec-policy@1", mode: "live", ...overrides });
}

function subject(overrides: Partial<ByRecSubject> = {}): ByRecSubject {
  return {
    source: "deposit",
    id: "deposit:example",
    openedAt: OPENED,
    recommendation: { answer: "a", by: "example-seat", rationale: "A keeps the cap" },
    kind: "decide",
    door: "two-way",
    options: ["a", "b"],
    ...overrides,
  };
}

const FLOOR_CASES: [string, Partial<ByRecSubject>][] = [
  ["closed", { closed: true }],
  ["no-recommendation", { recommendation: undefined }],
  ["g10-hold", { holdClasses: ["g10-adversary"] }],
  ["g10-hold", { holdClasses: ["g10-some-future-class"] }],
  ["security-class", { decisionClass: "D1" }],
  ["guard-class", { decisionClass: "D21" }],
  ["owner-at-head", { ownerAtHead: ["files-unread"] }],
  ["owner-at-head", { holdClasses: ["skill-path"] }],
  ["guard-path", { paths: ["packages/authority/src/table.json"] }],
  ["guard-path", { guardPath: true }],
  ["release", { headRef: "changeset-release/main" }],
  ["release", { headRef: "refs/heads/changeset-release/main" }],
  ["release", { category: "Release" }],
  ["release", { authorityRows: ["REL-1"] }],
  ["publish", { authorityRows: ["PUB-PRIV"] }],
  ["publish", { authorityRows: ["EXT-POST"] }],
  ["secret", { authorityRows: ["SEC-READ"] }],
  ["hardware", { authorityRows: ["HW-AU"] }],
  ["hardware", { authorityRows: ["HWS-OT"] }],
  ["money", { category: "spend" }],
  ["money", { authorityRows: ["SPD-OT"] }],
  ["authority-row", { authorityRows: ["MRG-AU"] }],
  ["authority-row", { authorityRows: ["CFG-OT"] }],
  ["authority-row", { authorityRows: ["DSX-OT"] }],
  ["authority-row", { authorityRows: ["SPN-AU", "ZZZ-FUTURE"] }],
  ["authority-row", { authorityRows: ["dead-end/stuck"] }],
  ["authority-row", { authorityRows: ["SPN-AU"], authorityTable: "other-table" }],
  ["money", { text: ["Upgrade the plan for $ 40 a month"] }],
  ["one-way", { door: "one-way" }],
  ["irreversible", { irreversible: true }],
  ["on-silence-wait", { onSilence: { action: "wait" } }],
  ["on-silence-expire", { onSilence: { action: "expire", afterHours: 6 } }],
  ["blind", { blind: true }],
  ["change-requested", { changeRequested: true }],
  ["personal", { personal: true }],
  ["not-a-decision", { kind: "do" }],
  ["not-a-decision", { kind: "sitting" }],
  ["operator-audience", { audience: "operator" }],
  ["owner-op", { op: "merge-at-head" }],
  ["ship", { ship: true }],
  ["plan-approval", { planApproval: true }],
  ["answer-unsound", { options: ["b", "c"] }],
  ["answer-unsound", { default: "b" }],
  ["answer-unsound", { options: undefined }],
  ["answer-unsound", { options: [] }],
];

describe("byRecDecision floor", () => {
  it.each(FLOOR_CASES)("refuses %s long after the wait, under the most permissive policy", (reason, overrides) => {
    const permissive = policy({ afterHours: 1, exclude: [] });

    const decision = byRecDecision(subject(overrides), after(720 * HOUR), permissive);

    expect(decision).toEqual({ eligible: false, reason: `floor:${reason}` });
  });

  it.each(tableRowIds())("refuses authority row %s unless its family may auto-resolve", (row) => {
    const decision = byRecDecision(subject({ authorityRows: [row] }), after(720 * HOUR), policy());

    expect(decision.eligible).toBe(AUTO_RESOLVABLE.has(row.split("-")[0] ?? ""));
  });

  it("has a case for every floor class", () => {
    expect(new Set(FLOOR_CASES.map(([reason]) => reason))).toEqual(new Set(BY_REC_FLOOR.map(([reason]) => reason)));
  });

  it.each([
    ["an allow list", { allow: ["g10"] }],
    ["a floor override", { floor: [] }],
    ["an unknown exclusion field", { exclude: [{ field: "anything", value: "g10" }] }],
  ])("refuses a policy file carrying %s", (_label, extra) => {
    const parsed = byRecPolicySchema.safeParse({ schema: "titan/auto-by-rec-policy@1", mode: "live", ...extra });

    expect(parsed.success).toBe(false);
  });
});

describe("byRecDecision clock", () => {
  it("is not eligible at 23 h 59 m and says when it will be", () => {
    const decision = byRecDecision(subject(), after(24 * HOUR - 60_000), policy());

    expect(decision).toEqual({ eligible: false, reason: "too-early", at: "2026-03-02T00:00:00.000Z" });
  });

  it("is eligible at 24 h with the recommended answer and its rationale", () => {
    const decision = byRecDecision(subject(), after(24 * HOUR), policy());

    expect(decision).toEqual({ eligible: true, at: "2026-03-02T00:00:00.000Z", answer: "a", rationale: "A keeps the cap" });
  });

  it("fires an apply-default 6 h deposit at 6 h, not before", () => {
    const sixHours = subject({ onSilence: { action: "apply-default", afterHours: 6 }, default: "a" });

    expect(byRecDecision(sixHours, after(6 * HOUR - 1), policy()).eligible).toBe(false);
    expect(byRecDecision(sixHours, after(6 * HOUR), policy())).toMatchObject({ eligible: true, answer: "a" });
  });

  it("never fires an onSilence wait item", () => {
    const decision = byRecDecision(subject({ onSilence: { action: "wait" } }), after(10_000 * HOUR), policy());

    expect(decision).toEqual({ eligible: false, reason: "floor:on-silence-wait" });
  });

  it.each(["yesterday", "0", "1", "2026-03-01", "2026-03-01T00:00:00"])("refuses an open time that is not a strict ISO date-time with offset: %s", (openedAt) => {
    expect(byRecDecision(subject({ openedAt }), after(48 * HOUR), policy())).toEqual({ eligible: false, reason: "bad-opened-at" });
  });

  it("accepts an open time with a non-Z offset", () => {
    const decision = byRecDecision(subject({ openedAt: "2026-03-01T01:00:00+01:00" }), after(24 * HOUR), policy());

    expect(decision).toMatchObject({ eligible: true, at: "2026-03-02T00:00:00.000Z" });
  });

  it("refuses when the current time is invalid", () => {
    expect(byRecDecision(subject(), new Date("garbage"), policy())).toEqual({ eligible: false, reason: "bad-now" });
  });

  it("names the recommender when no rationale was given", () => {
    const decision = byRecDecision(subject({ recommendation: { answer: "a", by: "example-seat" } }), after(24 * HOUR), policy());

    expect(decision).toMatchObject({ eligible: true, rationale: "recommended by example-seat" });
  });
});

describe("byRecDecision policy file", () => {
  it("decides nothing in mode off", () => {
    expect(byRecDecision(subject(), after(48 * HOUR), policy({ mode: "off" }))).toEqual({ eligible: false, reason: "mode-off" });
  });

  it("decides the same in shadow as in live", () => {
    expect(byRecDecision(subject(), after(48 * HOUR), policy({ mode: "shadow" }))).toMatchObject({ eligible: true });
  });

  it.each([
    [{ field: "source", value: "deposit" }, {}],
    [{ field: "class", value: "D5" }, { decisionClass: "D5" }],
    [{ field: "hold", value: "owner" }, { holdClasses: ["owner-asked"] }],
    [{ field: "path", value: "apps/console/" }, { paths: ["apps/console/web/x.ts"] }],
    [{ field: "by", value: "example-seat" }, {}],
  ] as const)("adds the exclusion %o", (rule, overrides) => {
    const decision = byRecDecision(subject(overrides), after(48 * HOUR), policy({ exclude: [rule] }));

    expect(decision).toEqual({ eligible: false, reason: `excluded:${rule.field}=${rule.value}` });
  });

  it("matches an exact-field exclusion exactly, not by prefix", () => {
    const decision = byRecDecision(subject({ decisionClass: "D50" }), after(48 * HOUR), policy({ exclude: [{ field: "class", value: "D5" }] }));

    expect(decision.eligible).toBe(true);
  });

  it("holds a recommendation below the owner's confidence floor", () => {
    const low = subject({ recommendation: { answer: "a", by: "example-seat", confidence: 0.4 } });

    expect(byRecDecision(low, after(48 * HOUR), policy({ minConfidence: 0.5 }))).toEqual({ eligible: false, reason: "below-confidence" });
    expect(byRecDecision(subject(), after(48 * HOUR), policy({ minConfidence: 0.5 }))).toEqual({ eligible: false, reason: "below-confidence" });
  });

  it("defaults a bare file to shadow, 24 h and no exclusions", () => {
    expect(byRecPolicySchema.parse({ schema: "titan/auto-by-rec-policy@1" })).toEqual({ schema: "titan/auto-by-rec-policy@1", mode: "shadow", afterHours: 24, exclude: [] });
  });
});

describe("isGuardPath", () => {
  it.each([
    ["packages/authority/src/table.json", true],
    ["products/factory/src/shepherd/g10-class-rules.ts", true],
    ["products/factory/src/shepherd/registration-hold.ts", true],
    ["products/factory/src/shepherd/owed-holds.ts", true],
    ["products/factory/src/serve-holds.ts", true],
    ["packages/dispatch-ledger/src/fixtures/owed-holds.json", true],
    ["config/merge-policies.json", true],
    ["config/authorities.json", true],
    ["packages/session-analytics/src/handoff-threshold.ts", false],
    ["products/factory/src/shepherd/hold-reason.ts", true],
    ["packages/owner-queue/src/by-rec-floor.ts", true],
    [".codewatch/merge-policy.json", true],
    [".github/workflows/release.yml", true],
    [".github/merge-lint.json", true],
    ["CODEOWNERS", true],
    [".github/CODEOWNERS", true],
    [".claude/settings.json", true],
    [".claude/settings.local.json", true],
    ["packages/metrics/src/threshold.ts", false],
    ["apps/console/web/inbox.tsx", false],
  ])("reads %s as guard: %s", (path, guard) => {
    expect(isGuardPath(path)).toBe(guard);
  });
});

describe("byRecSubjectOfItem", () => {
  const deposit = item({
    id: "deposit:example",
    openedAt: OPENED,
    options: [{ id: "a", label: "Keep the cap" }, { id: "b", label: "Raise the cap" }],
    recommended: { optionId: "a", by: "example-seat", rationale: "smaller queue" },
  });

  it("makes an open deposit with a recommendation eligible after 24 h", () => {
    expect(byRecDecision(byRecSubjectOfItem(deposit), after(24 * HOUR), policy())).toEqual({
      eligible: true,
      at: "2026-03-02T00:00:00.000Z",
      answer: "a",
      rationale: "smaller queue",
    });
  });

  const owner = (ruleId: string, table = "authority"): Partial<OwnerItem> => ({ authority: { table, ruleId, resolvers: ["owner-terminal"] } });
  const ITEM_FLOOR_CASES: [string, Partial<OwnerItem>][] = [
    ["closed", { status: "answered" }],
    ["no-recommendation", { recommended: undefined }],
    ["security-class", { class: "D1" }],
    ["guard-class", { class: "D21" }],
    ["guard-path", { anchors: ["head/.github/workflows/release.yml#L1"] }],
    ["guard-path", { anchors: ["diff/packages/authority/src/table.json#L4-L9"] }],
    ["guard-path", { options: [{ id: "a", label: "Keep", anchors: ["base/CODEOWNERS#L2"] }, { id: "b", label: "Raise" }] }],
    ["release", { category: "release" }],
    ["publish", owner("PUB-PRIV")],
    ["secret", owner("SEC-AU")],
    ["hardware", owner("HW-AU")],
    ["money", { context: "This costs $120 a year" }],
    ["money", { recommended: { optionId: "a", by: "example-seat", rationale: "It costs only $40 a month" } }],
    ["money", { command: "buy --cap '$40'" }],
    ["money", { unblocksNow: "A 40 USD plan" }],
    ["money", { shown: ["$ quote --max €40"] }],
    ["guard-path", { context: "Raises the cap in packages/authority/src/table.json." }],
    ["guard-path", { evidenceRef: "/work/sample/.github/workflows/release.yml" }],
    ["guard-path", { command: "edit CODEOWNERS" }],
    ["authority-row", owner("MRG-AU")],
    ["authority-row", owner("SPN-AU", "other-table")],
    ["one-way", { door: "one-way" }],
    ["irreversible", { irreversible: "Deletes the archive" }],
    ["on-silence-wait", { onSilence: { action: "wait" } }],
    ["on-silence-expire", { onSilence: { action: "expire", afterHours: 6 } }],
    ["blind", { recommended: { optionId: "a", by: "example-seat", hidden: true } }],
    ["change-requested", { answer: { changeRequested: true, by: { class: "owner", id: "owner", channel: "console" }, at: OPENED } }],
    ["personal", { personal: true }],
    ["not-a-decision", { kind: "do" }],
    ["operator-audience", { audience: "operator" }],
    ["owner-op", { op: { kind: "close-pr", repo: "example-org/example-repo", pr: 1, headSha: "a".repeat(40) } }],
    ["ship", { kind: "approve", sources: [{ system: "round", ref: "r1#q1" }] }],
    ["answer-unsound", { options: undefined }],
    ["answer-unsound", { default: "b" }],
  ];
  /** Floor facts an OwnerItem has no field for; the sweep that knows them sets them on the subject. */
  const NOT_ITEM_FACTS = ["g10-hold", "owner-at-head", "plan-approval"];

  it.each(ITEM_FLOOR_CASES)("carries the %s floor over from the item", (reason, overrides) => {
    const decision = byRecDecision(byRecSubjectOfItem({ ...deposit, ...overrides }), after(48 * HOUR), policy());

    expect(decision).toEqual({ eligible: false, reason: `floor:${reason}` });
  });

  it("has an item case for every floor class an item can carry", () => {
    const covered = new Set([...ITEM_FLOOR_CASES.map(([reason]) => reason), ...NOT_ITEM_FACTS]);

    expect(covered).toEqual(new Set(BY_REC_FLOOR.map(([reason]) => reason)));
  });

  it("keeps an item eligible when prose only uses the words hold and policy", () => {
    const prose = { ...deposit, context: "Keep the policy on hold? See apps/console/README.md." };

    expect(byRecDecision(byRecSubjectOfItem(prose), after(48 * HOUR), policy())).toMatchObject({ eligible: true });
  });

  it("keeps an item eligible when its anchors touch no guard path", () => {
    const anchored = { ...deposit, anchors: ["head/apps/console/web/inbox.tsx#L10-L20"] };

    expect(byRecDecision(byRecSubjectOfItem(anchored), after(48 * HOUR), policy())).toMatchObject({ eligible: true });
  });

  it("keeps an item eligible on an auto-resolvable row of the authority table", () => {
    const decision = byRecDecision(byRecSubjectOfItem({ ...deposit, ...owner("SPN-AU") }), after(48 * HOUR), policy());

    expect(decision).toMatchObject({ eligible: true });
  });
});

describe("byRecSubjectOfItem policy paths", () => {
  it("lets a path exclusion match an anchored file", () => {
    const anchored = item({ id: "deposit:anchored", openedAt: OPENED, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }], recommended: { optionId: "a", by: "example-seat" }, anchors: ["head/apps/console/web/x.ts#L3"] });

    const decision = byRecDecision(byRecSubjectOfItem(anchored), after(48 * HOUR), policy({ exclude: [{ field: "path", value: "apps/console/" }] }));

    expect(decision).toEqual({ eligible: false, reason: "excluded:path=apps/console/" });
  });
});

describe("byRecRowSchema", () => {
  it("round-trips a log row", () => {
    const row = {
      schema: "titan/auto-by-rec@1",
      subject: { source: "gate", id: "gate:example", summary: "Merge example-org/example-repo#7" },
      recommendation: { answer: "merge", by: "example-reviewer", rationale: "MERGE at head, CI green", confidence: 0.9 },
      openedAt: OPENED,
      resolvedAt: "2026-03-02T00:05:00.000Z",
      facts: { head: "a".repeat(40), checks: ["build", "test"], green: true },
      mode: "shadow",
      result: "would-resolve",
      resolver: BY_REC_RESOLVER,
    };

    expect(byRecRowSchema.parse(JSON.parse(JSON.stringify(row)))).toEqual(row);
  });

  it("refuses a row attributed to anyone but auto-by-rec", () => {
    const parsed = byRecRowSchema.safeParse({ resolver: { class: "owner", id: "owner" } });

    expect(parsed.success).toBe(false);
  });
});
