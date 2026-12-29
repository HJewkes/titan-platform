import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { BUMPS_DIR, readBumpRows, withRecordedBumps, type BumpRow } from "./bumps.js";
import { checkClosures } from "./closure.js";
import { isFactEntry } from "./entry.js";
import { seedFactSteps } from "./steps/seed-facts.js";

const PR_A = 101;
const PR_B = 102;
const declared = seedFactSteps.find((entry) => entry.name === "ci-wait")!.version.bump;

function bumpOf(step: string, rows: readonly BumpRow[]): number {
  const entry = withRecordedBumps(seedFactSteps, rows).find((candidate) => candidate.name === step);
  if (!entry || !isFactEntry(entry)) throw new Error(`no fact entry ${step}`);
  return entry.version.bump;
}

/** The verdict on a change that moves ci-wait, from a tree holding `base` rows to one holding `head`; the lock never changes. */
function failuresOf(base: readonly BumpRow[], head: readonly BumpRow[]): string[] {
  const lock = { "ci-wait": { body: "src/ci-wait.ts", schemaHash: "schema-1", declaredBump: declared } };
  return checkClosures({ base: lock, committed: lock, computed: lock, added: [], landed: [], bumps: { base, head } }, [{ step: "ci-wait", delta: "a".repeat(64) }]).failures;
}

describe("per-PR version bumps", () => {
  const rowA = { step: "ci-wait", pr: PR_A };
  const rowB = { step: "ci-wait", pr: PR_B };

  it("two PRs bumping one step both pass after either lands, with no re-bump", () => {
    for (const [first, second] of [[rowA, rowB], [rowB, rowA]] as const) {
      expect(failuresOf([], [first])).toEqual([]);
      expect(failuresOf([first], [first, second])).toEqual([]);
      expect(bumpOf("ci-wait", [first, second])).toBe(declared + 2);
    }
  });

  it("a landed row does not cover a later PR's closure change", () => {
    expect(failuresOf([rowA, rowB], [rowA, rowB])).toEqual([expect.stringContaining("ci-wait")]);
  });

  it("one PR's rows count once however often they name the step", () => {
    expect(bumpOf("ci-wait", [rowA, rowA])).toBe(declared + 1);
  });

  it("a row moves only the step it names", () => {
    const merge = seedFactSteps.find((entry) => entry.name === "merge")!.version.bump;

    expect(bumpOf("merge", [rowA])).toBe(merge);
  });
});

describe("reading bump rows", () => {
  const root = mkdtempSync(join(tmpdir(), "bumps-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("a checkout with no bumps directory has no rows", () => {
    expect(readBumpRows(root)).toEqual([]);
  });

  it("reads every <pr>.json and skips other names", () => {
    mkdirSync(join(root, BUMPS_DIR), { recursive: true });
    writeFileSync(join(root, BUMPS_DIR, `${PR_A}.json`), JSON.stringify([{ step: "ci-wait", pr: PR_A }]));
    writeFileSync(join(root, BUMPS_DIR, "README.md"), "not rows");

    expect(readBumpRows(root)).toEqual([{ step: "ci-wait", pr: PR_A }]);
  });

  it("a malformed row throws rather than counting as no bump", () => {
    writeFileSync(join(root, BUMPS_DIR, `${PR_B}.json`), JSON.stringify([{ step: "ci-wait" }]));

    expect(() => readBumpRows(root)).toThrow();
  });
});
