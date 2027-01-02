import { existsSync, globSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readWorkspace, testScope } from "./test-scope.mjs";
import { planCommands } from "./verify-changed.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = "products/titan/src/sessions/panel/page";
const BUNDLE_TEST = `${PAGE}/panel-bundle.test.ts`;
const workspace = readWorkspace(ROOT);
const pageSources = globSync(`${PAGE}/*`, { cwd: ROOT }).filter((path) => !path.includes(".test."));

const vitestStep = (changed) =>
  planCommands({ base: "origin/main", changed, workspace, hasTimeout: true }).find((step) => step.label.startsWith("vitest related"));

describe("a diff of only the sessions panel page sources", () => {
  it("has page sources and the bundle test on disk", () => {
    expect(existsSync(join(ROOT, BUNDLE_TEST))).toBe(true);
    expect(pageSources.length).toBeGreaterThan(0);
  });

  it.each(pageSources)("hands the built bundle's test to vitest related for %s", (source) => {
    expect(vitestStep([source])?.args ?? []).toContain(BUNDLE_TEST);
  });

  it.each(pageSources)("keeps titan's tests in CI's scope for %s", (source) => {
    expect(testScope([source], workspace).dirs).toContain("products/titan/");
  });

  it("leaves the bundle test out of a diff that touches no page source", () => {
    expect(vitestStep(["products/titan/src/index.ts"]).args).not.toContain(BUNDLE_TEST);
  });
});
