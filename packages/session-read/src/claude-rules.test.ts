import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claudeConfigDirs, claudeSidechainId, isClaudeSidechainPath } from "./claude-source.js";
import { metadataEntries, nativeExtensionsForRecord } from "./claude-values.js";

const home = path.join(os.tmpdir(), "titan-claude-rules-absent");

beforeEach(() => {
  vi.spyOn(os, "homedir").mockReturnValue(home);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("claude sidechain paths", () => {
  it("reads the agent id from an agent-<id>.jsonl filename", () => {
    expect(claudeSidechainId("/p/s/subagents/agent-a1.jsonl")).toBe("a1");
  });

  it("finds no id in an ordinary transcript or a non-jsonl file", () => {
    expect(claudeSidechainId("/p/session.jsonl")).toBeNull();
    expect(claudeSidechainId("/p/agent-a1.meta.json")).toBeNull();
  });

  it("matches only the sidechain of the named agent", () => {
    expect(isClaudeSidechainPath("/p/agent-a1.jsonl", "a1")).toBe(true);
    expect(isClaudeSidechainPath("/p/agent-a1.jsonl", "a2")).toBe(false);
    expect(isClaudeSidechainPath("/p/a1.jsonl", "a1")).toBe(false);
  });
});

describe("claudeConfigDirs", () => {
  it("session lookup reads the singular variable and ignores the plural one", () => {
    const env = { CLAUDE_CONFIG_DIR: "/one", CLAUDE_CONFIG_DIRS: "/two" };

    expect(claudeConfigDirs(env, "session")).toEqual(["/one"]);
  });

  it("session lookup defaults to ~/.claude", () => {
    expect(claudeConfigDirs({ CLAUDE_CONFIG_DIRS: "/two" }, "session")).toEqual([path.join(home, ".claude")]);
  });

  it("transcript lookup reads the plural variable and ignores the singular one", () => {
    const env = { CLAUDE_CONFIG_DIR: "/one", CLAUDE_CONFIG_DIRS: "/two" };

    expect(claudeConfigDirs(env, "transcripts")).toEqual([{ configDir: "/two", label: "two" }]);
  });

  it("transcript lookup lists the default account when nothing exists", () => {
    expect(claudeConfigDirs({ CLAUDE_CONFIG_DIR: "/one" }, "transcripts")).toEqual([
      { configDir: path.join(home, ".claude"), label: "default" },
    ]);
  });
});

describe("claude native fields", () => {
  const fields = ["planContent", "permissionMode", "toolDenialKind", "isSidechain", "slug", "gitBranch", "error"];
  const record = Object.fromEntries(fields.map((name) => [name, name]));

  it("lists metadata native entries in a fixed order", () => {
    const names = metadataEntries(record, null)
      .filter((entry) => entry.meaning === "native")
      .map((entry) => entry.name);

    expect(names).toEqual(["gitBranch", "slug", "permissionMode", "isSidechain", "toolDenialKind", "planContent", "error"]);
  });

  it("lists native extensions in a fixed order, without metadata-only fields", () => {
    const names = nativeExtensionsForRecord(record, null).map((entry) => entry.name);

    expect(names).toEqual(["slug", "isSidechain", "toolDenialKind", "permissionMode", "planContent"]);
  });
});
