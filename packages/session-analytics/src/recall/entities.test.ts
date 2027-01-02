import { describe, expect, it } from "vitest";
import { aboutKeys, entitiesIn } from "./entities.js";

const names = (text: string, about: string) => aboutKeys(about).some((key) => entitiesIn(text).includes(key));

describe("entities", () => {
  it.each([
    ["Merged #123.", "#123"],
    ["Merged acme/demo#123, next", "#123"],
    ["See https://github.com/acme/demo/pull/123 now", "acme/demo#123"],
    ["Merged Acme/Demo#123", "https://github.com/acme/demo/pull/123"],
    ["gh pr view 123 --repo acme/demo", "PR 123"],
    ["PR: 123.", "123"],
    ["active-work task done demo DM-12", "dm-12"],
    ["on feat/DM-12-index", "DM-12"],
    ["Ask tp-worker's owner.", "tp-worker"],
    ["ping @tp-worker", "tp-worker"],
    ["reply to m-9f3c, please", "m-9f3c"],
    ["Head: ABCDEF1234", "abcdef1234"],
    ["Edited `src/a.ts:12`.", "src/a.ts"],
    ["Edited ./src/a.ts", "./src/a.ts"],
  ])("%j names %s", (text, about) => {
    expect(names(text, about)).toBe(true);
  });

  it.each([
    ["Merged #1234 and #12", "#123"],
    ["Merged other/demo#123", "acme/demo#123"],
    ["it&#123;s and #123abc", "#123"],
    ["took 123 minutes", "#123"],
    ["DM-123", "DM-12"],
    ["tp-worker-2 and my-tp-worker", "tp-worker"],
    ["abcdef12345", "abcdef1234"],
    ["src/a.tsx and lib/src/a.ts", "src/a.ts"],
  ])("%j does not name %s", (text, about) => {
    expect(names(text, about)).toBe(false);
  });
});
