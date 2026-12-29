import { expect, it } from "vitest";
import { changedLinks } from "./closure-links.js";

type Dependencies = Record<string, string>;
const lockfile = (importers: Record<string, Dependencies>): string =>
  JSON.stringify({ importers: Object.fromEntries(Object.entries(importers).map(([dir, deps]) => [dir, { dependencies: Object.fromEntries(Object.entries(deps).map(([name, version]) => [name, { specifier: "*", version }])) }])) });
const LINKED = lockfile({ ".": {}, "products/app": { fake: "link:../../packages/fake" } });

it("a dependency that leaves the workspace, or joins it, is a changed link", () => {
  const published = lockfile({ ".": {}, "products/app": { fake: "1.0.0" } });

  expect(changedLinks(LINKED, published)).toEqual([{ importer: "products/app", dependency: "fake", before: "link:packages/fake", after: "1.0.0" }]);
  expect(changedLinks(published, LINKED)).toEqual([{ importer: "products/app", dependency: "fake", before: "1.0.0", after: "link:packages/fake" }]);
});

it("a dependency dropped by its importer is judged at the root's copy", () => {
  const rootPublished = lockfile({ ".": { fake: "1.0.0" }, "products/app": {} });
  const rootLinked = lockfile({ ".": { fake: "link:packages/fake" }, "products/app": {} });

  expect(changedLinks(LINKED, rootPublished)).toEqual([expect.objectContaining({ importer: "products/app", after: "1.0.0" })]);
  expect(changedLinks(LINKED, rootLinked)).toEqual([]);
});

it("a published version change and a dependency new on one side are no changed link", () => {
  const base = lockfile({ ".": {}, "products/app": { zod: "1.0.0" } });

  expect(changedLinks(base, lockfile({ ".": {}, "products/app": { zod: "2.0.0", fake: "link:../../packages/fake" } }))).toEqual([]);
});

it("a tree with no lockfile links nothing", () => {
  expect(changedLinks(undefined, LINKED)).toEqual([]);
});
