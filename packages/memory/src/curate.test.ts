import { openDatabase, runMigrations, type Db } from "@titan-design/store-sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { curate } from "./curate.js";
import { memoryMigration } from "./schema.js";
import { PlaybookStore } from "./store.js";

const T0 = new Date("2026-09-08T12:00:00Z");
const T = "merge a pull request into the main branch after review when required checks are green on the latest commit";
const PROVENANCE = { sessionRef: "session:s1", byteOffset: 4096 };

describe("curate", () => {
  let db: Db;
  let store: PlaybookStore;

  beforeEach(() => {
    db = openDatabase(":memory:");
    runMigrations(db, [memoryMigration(1)]);
    store = new PlaybookStore(db, { now: () => T0 });
  });

  afterEach(() => db.close());

  it("adds a new bullet and stamps provenance from the curator, not the delta", () => {
    const report = curate(store, [{ type: "add", content: "Run pnpm lint before pushing", category: "workflow", tags: ["ci"] }], { provenance: PROVENANCE, now: () => T0 });
    expect(report.added).toHaveLength(1);
    expect(store.get(report.added[0]!)).toMatchObject({ content: "Run pnpm lint before pushing", category: "workflow", tags: ["ci"], sourceSessions: [PROVENANCE] });
  });

  it("records a note ref as the provenance of a bullet it adds", () => {
    const provenance = { noteRef: "note:demo-notes/first-note.md" };
    const report = curate(store, [{ type: "add", content: "Prefer small pull requests" }], { provenance });
    expect(store.get(report.added[0]!)?.sourceSessions).toEqual([provenance]);
  });

  it("refuses a malformed note ref", () => {
    expect(() => curate(store, [{ type: "add", content: "Prefer small pull requests" }], { provenance: { noteRef: "note:bad" } })).toThrow();
    expect(store.list()).toEqual([]);
  });

  it("collapses duplicate adds within a batch", () => {
    const report = curate(store, [
      { type: "add", content: "Use pnpm" },
      { type: "add", content: "use  PNPM" },
    ]);
    expect(report.added).toHaveLength(1);
    expect(report.skipped).toEqual([{ delta: expect.objectContaining({ type: "add", content: "use  PNPM" }), reason: "duplicate delta" }]);
  });

  it("folds an exact or near-duplicate add into one helpful vote on the existing bullet", () => {
    const existing = store.add({ content: "Always run the full test suite before opening a pull request" });
    const report = curate(store, [
      { type: "add", content: "always run the full test suite before opening a pull request" },
      { type: "add", content: "Always run the full test suite before opening a pull request please" },
    ], { provenance: PROVENANCE });
    expect(report.added).toEqual([]);
    expect(report.reinforced).toEqual([existing.id]);
    expect(report.skipped).toHaveLength(1);
    expect(store.feedbackFor(existing.id).map((e) => e.sessionRef)).toEqual(["session:s1"]);
  });

  it("refuses to re-learn a blocked pattern", () => {
    store.block("force push to main to fix history", "human veto");
    const report = curate(store, [{ type: "add", content: "Force push to main to fix history" }]);
    expect(report.blocked).toEqual(["Force push to main to fix history"]);
    expect(store.list()).toEqual([]);
  });

  it("records feedback and skips unknown bullets", () => {
    const bullet = store.add({ content: "x" });
    const report = curate(store, [
      { type: "helpful", bulletId: bullet.id, reason: "saved a retry" },
      { type: "harmful", bulletId: bullet.id },
      { type: "helpful", bulletId: "ghost" },
    ]);
    expect(report.reinforced).toEqual([bullet.id]);
    expect(report.penalized).toEqual([bullet.id]);
    expect(report.skipped).toEqual([{ delta: { type: "helpful", bulletId: "ghost" }, reason: "unknown bullet" }]);
  });

  it("replaces by adding a successor and retiring the original with a supersedes edge", () => {
    const old = store.add({ content: "Use npm ci", tags: ["node"], scope: "global", sourceSessions: [{ sessionRef: "session:s0" }] });
    const report = curate(store, [{ type: "replace", bulletId: old.id, content: "Use pnpm install --frozen-lockfile" }], { provenance: PROVENANCE });
    const next = store.get(report.added[0]!);
    expect(next).toMatchObject({ content: "Use pnpm install --frozen-lockfile", tags: ["node"], scope: "global", sourceSessions: [{ sessionRef: "session:s0" }, PROVENANCE] });
    expect(store.get(old.id)).toMatchObject({ state: "retired", replacedBy: next?.id });
    expect(report.deprecated).toEqual([old.id]);
  });

  it("merges several bullets into one successor", () => {
    const a = store.add({ id: "b-a", content: "lint first", tags: ["lint"] });
    const b = store.add({ id: "b-b", content: "typecheck first", tags: ["tsc"] });
    const report = curate(store, [{ type: "merge", bulletIds: [a.id, b.id], content: "lint and typecheck first" }]);
    const merged = store.get(report.added[0]!);
    expect(merged?.tags).toEqual(["lint", "tsc"]);
    expect(store.supersededBy(merged!.id)).toEqual([a.id, b.id]);
    expect(report.deprecated).toEqual([a.id, b.id]);
  });

  it("deprecates with a reason", () => {
    const bullet = store.add({ content: "x" });
    curate(store, [{ type: "deprecate", bulletId: bullet.id, reason: "no longer true" }]);
    expect(store.get(bullet.id)).toMatchObject({ state: "retired", deprecationReason: "no longer true" });
  });

  it("folds never T and avoid T", () => {
    const existing = store.add({ content: `Avoid ${T}` });
    const report = curate(store, [{ type: "add", content: `Never ${T}` }]);
    expect(report).toMatchObject({ added: [], reinforced: [existing.id] });
  });

  it.each([
    ["never T without owner approval", "never T with owner approval", `Never ${T} without owner approval`, `Never ${T} with owner approval`],
    ["never T", "never T not", `Never ${T}`, `Never ${T} not`],
    ["never T", "never T unless asked", `Never ${T}`, `Never ${T} unless asked`],
    ["don’t T with a curly apostrophe", "T", `Don’t ${T}`, `Do ${T}`],
  ])("does not fold %s into %s", (_rule, _existing, rule, existingRule) => {
    const existing = store.add({ content: existingRule });
    const report = curate(store, [{ type: "add", content: rule }]);
    expect(report.added).toHaveLength(1);
    expect(store.feedbackFor(existing.id)).toEqual([]);
  });

  it.each([
    ["with and without in a short rule", "Never deploy with a lockfile", "Never deploy without a lockfile"],
    ["with and without in a long rule", `Never ${T} with owner approval`, `Never ${T} without owner approval`],
    ["an added with clause in a long rule", `Never ${T}`, `Never ${T} with admin`],
    ["an added unless clause in a short rule", "Deploy on Fridays", "Deploy on Fridays unless a freeze is on"],
    ["a leading unless clause", "Deploy on Fridays", "Unless a freeze is on, deploy on Fridays"],
    ["before and after in a short rule", "Tag the release before the merge", "Tag the release after the merge"],
    ["before and after in a long rule", `Tag the release before you ${T}`, `Tag the release after you ${T}`],
  ])("adds and reports as a conflict rules that differ only by %s", (_pair, existingRule, rule) => {
    const existing = store.add({ content: existingRule });
    const report = curate(store, [{ type: "add", content: rule }]);
    expect(report).toMatchObject({ reinforced: [], added: [expect.any(String)] });
    expect(report.conflicts).toEqual([{ bulletId: report.added[0], otherId: existing.id, reason: "differs only by a with, without, unless, before or after qualifier" }]);
  });

  it.each([
    ["their subject differs too", "Run the linter before a push", "Run the formatter after a commit"],
    ["a short rule gains a with clause", "Run the tests", "Run the tests with coverage"],
  ])("reports no conflict when %s", (_case, existingRule, rule) => {
    store.add({ content: existingRule });
    expect(curate(store, [{ type: "add", content: rule }]).conflicts).toEqual([]);
  });

  it("reinforces the bullet with equal text over an earlier near-match", () => {
    store.add({ id: "b-near", content: `Always ${T} today` });
    store.add({ id: "b-same", content: `Always ${T}` });
    expect(curate(store, [{ type: "add", content: `Always ${T}` }]).reinforced).toEqual(["b-same"]);
  });

  it("warns about similar wording with opposite polarity without blocking", () => {
    const existing = store.add({ content: "Commit generated files to the repo" });
    const report = curate(store, [{ type: "add", content: "Never commit generated files to the repo" }]);
    expect(report.added).toHaveLength(1);
    expect(report.conflicts).toEqual([{ bulletId: report.added[0], otherId: existing.id, reason: "similar wording with opposite polarity" }]);
  });

  it("inverts a rule that keeps hurting into an AVOID anti-pattern", () => {
    const rule = store.add({ content: "Retry flaky tests until green", tags: ["ci"] });
    for (let i = 0; i < 3; i++) store.recordFeedback(rule.id, "harmful");
    store.recordFeedback(rule.id, "helpful");
    const report = curate(store, [], { provenance: PROVENANCE, now: () => T0 });
    expect(report.inverted).toHaveLength(1);
    const avoid = store.get(report.inverted[0]!.to);
    expect(avoid).toMatchObject({ content: "AVOID: Retry flaky tests until green", isNegative: true, type: "anti-pattern", kind: "anti_pattern", tags: ["ci"], state: "active" });
    expect(store.get(rule.id)).toMatchObject({ state: "retired", replacedBy: avoid?.id });
  });

  it("leaves a pinned rule alone however harmful the feedback", () => {
    const rule = store.add({ content: "x", pinned: true });
    for (let i = 0; i < 5; i++) store.recordFeedback(rule.id, "harmful");
    const report = curate(store, [], { now: () => T0 });
    expect(report.inverted).toEqual([]);
    expect(report.maturityChanges).toEqual([]);
    expect(store.get(rule.id)?.state).toBe("active");
  });

  it("counts one vote per bullet per batch, then runs the maturity pass", () => {
    const bullet = store.add({ content: "x" });
    for (let i = 0; i < 9; i++) store.recordFeedback(bullet.id, "helpful");
    const deltas = Array.from({ length: 5 }, () => ({ type: "helpful" as const, bulletId: bullet.id }));
    const report = curate(store, deltas, { now: () => T0 });
    expect(report.reinforced).toEqual([bullet.id]);
    expect(report.skipped).toHaveLength(4);
    expect(report.maturityChanges).toEqual([{ bulletId: bullet.id, from: "candidate", to: "proven" }]);
  });

  describe("one vote per bullet per batch", () => {
    const feedbackCount = (id: string, type: string) => store.feedbackFor(id).filter((f) => f.type === type).length;

    it("counts two helpful deltas with different reasons once", () => {
      const bullet = store.add({ content: "Pin dependency versions" });
      const report = curate(store, [
        { type: "helpful", bulletId: bullet.id, reason: "a" },
        { type: "helpful", bulletId: bullet.id, reason: "b" },
      ], { now: () => T0 });
      expect(feedbackCount(bullet.id, "helpful")).toBe(1);
      expect(report.reinforced).toEqual([bullet.id]);
      expect(report.skipped).toHaveLength(1);
      expect(report.skipped[0]!.reason).toMatch(/already voted helpful/);
    });

    it.each(["add first", "helpful first"])("counts a folding add plus an explicit helpful once (%s)", (order) => {
      const bullet = store.add({ content: "Pin dependency versions" });
      const add = { type: "add" as const, content: "Pin dependency versions" };
      const helpful = { type: "helpful" as const, bulletId: bullet.id };
      const report = curate(store, order === "add first" ? [add, helpful] : [helpful, add], { now: () => T0 });
      expect(feedbackCount(bullet.id, "helpful")).toBe(1);
      expect(report.skipped).toHaveLength(1);
    });

    it("still applies one helpful and one harmful on the same bullet", () => {
      const bullet = store.add({ content: "Pin dependency versions" });
      const report = curate(store, [
        { type: "helpful", bulletId: bullet.id },
        { type: "harmful", bulletId: bullet.id },
      ], { now: () => T0 });
      expect(feedbackCount(bullet.id, "helpful")).toBe(1);
      expect(feedbackCount(bullet.id, "harmful")).toBe(1);
      expect(report.skipped).toEqual([]);
    });
  });
});
