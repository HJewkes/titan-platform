import { describe, expect, it } from "vitest";
import { escapeMentions, restoreMentions } from "./mention-escape.js";

const AT = "\uFF20";

describe("escapeMentions", () => {
  it.each([
    ["an absolute path", "see @/tmp/a.txt", `see ${AT}/tmp/a.txt`],
    ["a bare relative file at the start of the prompt", "@notes.txt", `${AT}notes.txt`],
    ["a mention at the start of a later line", "first\n@./notes.txt", `first\n${AT}./notes.txt`],
    ["a quoted path", 'see @"/tmp/a b.txt"', `see ${AT}"/tmp/a b.txt"`],
    ["a mention after punctuation", "(@/tmp/a.txt", `(${AT}/tmp/a.txt`],
    ["two at signs in a row", "@@/tmp/a.txt", `${AT}${AT}/tmp/a.txt`],
  ])("escapes %s without changing the length", (_scenario, prompt, expected) => {
    expect(escapeMentions(prompt)).toBe(expected);
    expect(expected).toHaveLength(prompt.length);
  });

  it.each(["write to a@b.com", "meet @ noon", "ends with @"])("leaves %j unchanged", text => {
    expect(escapeMentions(text)).toBe(text);
  });
});

describe("restoreMentions", () => {
  it("restores every string of a nested reply, keys included", () => {
    const reply = { files: [`${AT}scope/a`], byName: { [`${AT}scope/b`]: 2 }, none: null };

    expect(restoreMentions(reply, "use @scope/a")).toEqual({ files: ["@scope/a"], byName: { "@scope/b": 2 }, none: null });
  });

  it.each([
    ["already held a full-width at sign", `compare ${AT}x with @y`],
    ["held no mention", "write to a@b.com"],
  ])("leaves the reply alone when the prompt %s", (_scenario, prompt) => {
    expect(restoreMentions(`${AT}x`, prompt)).toBe(`${AT}x`);
  });
});
