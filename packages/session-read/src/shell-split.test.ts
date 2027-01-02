import { describe, expect, it } from "vitest";
import { simpleCommandHead } from "./command-heads.js";
import { splitCommands, splitPipelines, type ShellWord } from "./shell-split.js";

const texts = (pipelines: ShellWord[][][]) => pipelines.map((p) => p.map((words) => words.map((w) => w.text).join(" ")));

describe("splitPipelines", () => {
  it("keeps the stages joined by a pipe together and splits on every other separator", () => {
    expect(texts(splitPipelines("cd /tmp && agent-chat agent ls 2>&1 | grep -E x | head -5; gh pr view 1 || true"))).toEqual([
      ["cd /tmp"],
      ["agent-chat agent ls 2>&1", "grep -E x", "head -5"],
      ["gh pr view 1"],
      ["true"],
    ]);
  });

  it("reads a pipe inside quotes, a substitution or a heredoc body as data", () => {
    expect(texts(splitPipelines("gh api x --jq '.a | .b' | jq -r \"$(echo a | wc -l)\"\ncat <<'EOF'\na | b\nEOF\n"))).toEqual([
      ["gh api x --jq .a | .b", "jq -r $(echo a | wc -l)"],
      ["cat"],
    ]);
  });

  it("drops a comment up to its newline, apostrophes included", () => {
    expect(texts(splitPipelines("# don't stop\npnpm test # then | lint\ngit status;# end"))).toEqual([["pnpm test"], ["git status"]]);
  });

  it("keeps a # inside a word", () => {
    expect(texts(splitPipelines("echo a#b $# ${#x} url#frag ''#c \\#d"))).toEqual([["echo a#b $# ${#x} url#frag #c #d"]]);
  });

  it("still skips a heredoc body opened before or after a comment", () => {
    expect(texts(splitPipelines("# note\ncat <<EOF # why\nbody\nEOF\n# after\nls"))).toEqual([["cat"], ["ls"]]);
  });

  it("flattens to the same simple commands splitCommands returns", () => {
    const raw = "a | b && c; d | e | f &\ng";

    expect(splitPipelines(raw).flat()).toEqual(splitCommands(raw));
  });
});

describe("simpleCommandHead", () => {
  it("names the program and its subcommands without redirect targets", () => {
    const [stage] = splitCommands("timeout 60 active-work task list demo > out.txt 2>&1");

    expect(simpleCommandHead(stage!)).toBe("active-work task list");
  });

  it("passes a quoted env assignment, before or after a wrapper", () => {
    expect(simpleCommandHead(splitCommands('A="x y" pnpm test')[0]!)).toBe("pnpm test");
    expect(simpleCommandHead(splitCommands("env A='x y' timeout 60 B=\"z\" pnpm test")[0]!)).toBe("pnpm test");
  });

  // The scanner marks the whole word quoted, so "A=1" reads the same as A="1".
  it("treats a fully quoted assignment as an assignment", () => {
    expect(simpleCommandHead(splitCommands('"A=1" pnpm test')[0]!)).toBe("pnpm test");
  });

  it("returns null for cd and for a command with no program", () => {
    expect(simpleCommandHead(splitCommands("cd /tmp")[0]!)).toBeNull();
    expect(simpleCommandHead(splitCommands("A=1")[0]!)).toBeNull();
  });
});
