import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { listAgentLineage, listAgents, refusal, retire } from "./agents.js";
import { DispatchError, DispatchTimeoutError } from "./dispatch.js";
import { installExecutable } from "./test-support.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agent-dispatch-agents-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A fake `agent-chat` that records its argv NUL-separated, then runs `script`. */
function fakeAgentChat(script: string): string {
  const path = join(dir, "agent-chat");
  installExecutable(
    path,
    `#!/bin/sh\n` +
      `: >"${dir}/argv"\n` +
      `for a in "$@"; do printf '%s\\0' "$a" >>"${dir}/argv"; done\n` +
      script,
  );
  return path;
}

const recordedArgv = (): string[] =>
  readFileSync(join(dir, "argv"), "utf8").split("\0").slice(0, -1);

function printing(json: unknown): string {
  const file = join(dir, "roster.json");
  writeFileSync(file, JSON.stringify(json, null, 2));
  return fakeAgentChat(`cat "${file}"\n`);
}

const row = (over: Record<string, unknown> = {}) => ({
  name: "item-42",
  agentId: "9e3faa6c",
  state: "exited",
  presence: "exited",
  status: "finished",
  profile: "headless-implementer",
  surface: "headless",
  model: "claude-opus-5-5",
  cwd: "/work/tree",
  sessionId: "7ce7e968-2f3b-4d7d-a7bf-2bf95a5c0c65",
  transcriptPath: "/sessions/7ce7e968-2f3b-4d7d-a7bf-2bf95a5c0c65.jsonl",
  transcriptExists: true,
  spawnedBy: "coordinator",
  account: null,
  generation: 1,
  teleportFrom: null,
  ...over,
});

describe("listAgents", () => {
  it("maps the broker's own reply timeout on stderr to a timeout", async () => {
    const bin = fakeAgentChat(`echo "broker did not answer agents_result" >&2\nexit 1\n`);
    const error = await listAgents(bin, 10_000).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DispatchTimeoutError);
    expect(error).toMatchObject({ message: expect.stringContaining("agents_result") });
  });

  it("maps an advised resume timeout to a timeout for a resume refusal", () => {
    // agent-chat's timeoutAdvice text for a resume frame; `resumeAgent` rejects through this `refusal`.
    const stderr =
      "broker did not answer resume_result: the broker may still resume item-42. Before retrying, check agent_list prefix:item-42 for a live row.\n";

    expect(refusal("agent resume", { status: 1, stdout: "", stderr })).toBeInstanceOf(DispatchTimeoutError);
  });

  it("keeps the reply-timeout text on stdout a plain refusal", async () => {
    const bin = fakeAgentChat(`echo "broker did not answer agents_result"\nexit 1\n`);
    const error = await listAgents(bin, 10_000).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DispatchError);
    expect(error).not.toBeInstanceOf(DispatchTimeoutError);
  });

  it.each([
    "the broker did not answer park; it may predate CC-282",
    "broker did not answer agents_result within 30s",
  ])("keeps an unanchored copy (%s) a plain refusal", async (line) => {
    const bin = fakeAgentChat(`echo "${line}" >&2\nexit 1\n`);
    const error = await listAgents(bin, 10_000).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DispatchError);
    expect(error).not.toBeInstanceOf(DispatchTimeoutError);
  });

  it("asks for the JSON roster and returns every row agent-chat printed", async () => {
    const rows = [row(), row({ name: "item-7", status: "running", presence: "live" })];
    const bin = printing(rows);

    expect(await listAgents(bin, 10_000)).toEqual(rows);
    expect(recordedArgv()).toEqual(["agent", "ls", "--json"]);
  });

  it.each([
    ["surface", 1],
    ["surface", undefined],
    ["generation", "1"],
    ["generation", 1.5],
    ["generation", undefined],
    ["sessionId", null],
  ])("skips a row whose %s is %j, a field every consumer relies on", async (field, value) => {
    const bin = printing([row(), row({ name: "bad-row", [field]: value })]);
    expect((await listAgents(bin, 10_000)).map((agent) => agent.name)).toEqual(["item-42"]);
  });

  it.each([
    ["model", 7],
    ["transcriptPath", 7],
    ["transcriptExists", "yes"],
    ["spawnedBy", false],
    ["account", 1],
    ["teleportFrom", {}],
    ["predecessor", 7],
    ["retired", "yes"],
  ])("keeps a row whose optional %s is %j but drops that field", async (field, value) => {
    const bin = printing([row({ [field]: value })]);

    const [kept] = await listAgents(bin, 10_000);

    expect(kept).toEqual(row({ [field]: undefined }));
    expect(kept).not.toHaveProperty(field);
  });

  it.each([
    ["the agent it took over from", "item-41"],
    ["that it took over from no one", null],
  ])("passes through a predecessor naming %s", async (_scene, predecessor) => {
    const bin = printing([row({ predecessor })]);

    const [kept] = await listAgents(bin, 10_000);

    expect(kept).toHaveProperty("predecessor", predecessor);
  });

  it("leaves the predecessor absent for a row that carries none, rather than claiming no takeover", async () => {
    const bin = printing([row()]);

    const [kept] = await listAgents(bin, 10_000);

    expect(kept).not.toHaveProperty("predecessor");
  });

  it("passes through the marker on a retired generation's row", async () => {
    const bin = printing([row({ state: "retired", retired: true })]);

    const [kept] = await listAgents(bin, 10_000, { includeRetired: true });

    expect(kept).toHaveProperty("retired", true);
    expect(recordedArgv()).toEqual(["agent", "ls", "--json", "--include-retired"]);
  });

  it("skips a row missing a field it relies on, rather than guessing its status", async () => {
    const bin = printing([row(), { name: "half-a-row", agentId: "x" }, null]);
    expect((await listAgents(bin, 10_000)).map((agent) => agent.name)).toEqual(["item-42"]);
  });

  it("refuses output that is not a JSON array, such as an agent-chat without --json", async () => {
    const bin = fakeAgentChat(`echo "item-42  finished  implementer  9e3faa6c"\n`);
    await expect(listAgents(bin, 10_000)).rejects.toThrow(/invalid JSON/);
    await expect(listAgents(printing({ agents: [] }), 10_000)).rejects.toThrow(/not print an array/);
  });

  it("reports an unknown --json option from stderr, not as a bare exit code", async () => {
    const bin = fakeAgentChat(`echo "error: unknown option '--json'" >&2\nexit 1\n`);
    await expect(listAgents(bin, 10_000)).rejects.toThrow(/unknown option '--json'/);
  });

  it("marks a hung CLI as a timeout, apart from a CLI that refused", async () => {
    await expect(listAgents(fakeAgentChat("sleep 3\n"), 200)).rejects.toThrow(DispatchTimeoutError);
    const refused = await listAgents(fakeAgentChat("exit 1\n"), 10_000).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(DispatchError);
    expect(refused).not.toBeInstanceOf(DispatchTimeoutError);
  });

  it("keeps the event loop free while a slow roster read is in flight", async () => {
    const bin = fakeAgentChat(`sleep 1\ncat "${join(dir, "roster.json")}"\n`);
    writeFileSync(join(dir, "roster.json"), JSON.stringify([row()]));
    const order: string[] = [];
    const ticker = setTimeout(() => order.push("tick"), 50);

    const read = listAgents(bin, 10_000).then(() => order.push("roster"));
    await read;
    clearTimeout(ticker);

    expect(order).toEqual(["tick", "roster"]);
  });
});

describe("listAgentLineage", () => {
  /** An agent-chat built before `--include-retired`: commander refuses the flag, and the plain roster still answers. */
  function predatingIncludeRetired(rows: unknown[]): string {
    const file = join(dir, "roster.json");
    writeFileSync(file, JSON.stringify(rows));
    return fakeAgentChat(
      `for a in "$@"; do [ "$a" = --include-retired ] && { echo "error: unknown option '--include-retired'" >&2; exit 1; }; done\ncat "${file}"\n`,
    );
  }

  it("asks for retired generations too and calls the lineage complete", async () => {
    const rows = [row({ state: "retired", retired: true }), row({ name: "item-7" })];
    const bin = printing(rows);

    expect(await listAgentLineage(bin, 10_000)).toEqual({ rows, complete: true });
    expect(recordedArgv()).toEqual(["agent", "ls", "--json", "--include-retired"]);
  });

  it("falls back to the plain roster, marked incomplete, on an agent-chat that predates the flag", async () => {
    const bin = predatingIncludeRetired([row()]);

    expect(await listAgentLineage(bin, 10_000)).toEqual({ rows: [row()], complete: false });
    expect(recordedArgv()).toEqual(["agent", "ls", "--json"]);
  });

  it("keeps any other refusal a refusal rather than an incomplete lineage", async () => {
    const bin = fakeAgentChat(`echo "error: unknown option '--json'" >&2\nexit 1\n`);

    await expect(listAgentLineage(bin, 10_000)).rejects.toThrow(/unknown option '--json'/);
  });
});

describe("retire", () => {
  it("retires by name and returns the broker's caveats verbatim", async () => {
    const bin = fakeAgentChat(
      `echo "Retired item-42."\necho "the process had already exited"\n`,
    );

    const result = await retire(bin, "item-42", 10_000);

    expect(result).toEqual({ name: "item-42", caveats: ["the process had already exited"] });
    expect(recordedArgv()).toEqual(["agent", "retire", "item-42"]);
  });

  it("passes --force only when asked", async () => {
    const bin = fakeAgentChat(`echo "Retired item-42."\n`);
    await retire(bin, "item-42", 10_000, { force: true });
    expect(recordedArgv()).toEqual(["agent", "retire", "item-42", "--force"]);
  });

  it("leaves the caller's event loop free while the broker works", async () => {
    const bin = fakeAgentChat(`sleep 1\necho "Retired item-42."\n`);
    let ticks = 0;
    const timer = setInterval(() => ticks++, 50);

    await retire(bin, "item-42", 10_000).finally(() => clearInterval(timer));

    expect(ticks).toBeGreaterThan(5);
  });

  it("marks a hung CLI as a timeout, apart from a CLI that refused", async () => {
    await expect(retire(fakeAgentChat("sleep 3\n"), "item-42", 200)).rejects.toThrow(DispatchTimeoutError);
    const refused = await retire(fakeAgentChat("exit 1\n"), "item-42", 10_000).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(DispatchError);
    expect(refused).not.toBeInstanceOf(DispatchTimeoutError);
  });

  it("rejects with the broker's refusal verbatim", async () => {
    const bin = fakeAgentChat(
      `echo "Not retired: the worktree holds uncommitted work; pass --force"\nexit 1\n`,
    );
    await expect(retire(bin, "item-42", 10_000)).rejects.toThrow(/holds uncommitted work/);
  });

  it("refuses a name that could read as a flag before running anything", async () => {
    const bin = fakeAgentChat("exit 0\n");
    await expect(retire(bin, "--force", 10_000)).rejects.toThrow(DispatchError);
    expect(() => readFileSync(join(dir, "argv"))).toThrow();
  });

  it("refuses a binary path that is not absolute", async () => {
    await expect(retire("agent-chat", "item-42", 10_000)).rejects.toThrow(DispatchError);
  });

  // Kills: passing the parent env through, or dropping the caller from the child env.
  it("names the caller to the broker through AGENT_CHAT_NAME alone, not the parent env", async () => {
    process.env.TP_RETIRE_PARENT_ONLY = "leak";
    const bin = fakeAgentChat(`env >"${dir}/env"\necho "Retired item-42."\n`);

    await retire(bin, "item-42", 10_000, { caller: "titan-console" }).finally(() => delete process.env.TP_RETIRE_PARENT_ONLY);

    const env = readFileSync(join(dir, "env"), "utf8").split("\n");
    expect(env).toContain("AGENT_CHAT_NAME=titan-console");
    expect(env.some((line) => line.startsWith("TP_RETIRE_PARENT_ONLY="))).toBe(false);
  });

  // Kills: leaking the parent's AGENT_CHAT_NAME into a retire that named no caller.
  it("sends no AGENT_CHAT_NAME when no caller is named", async () => {
    const saved = process.env.AGENT_CHAT_NAME;
    process.env.AGENT_CHAT_NAME = "some-parent";
    const bin = fakeAgentChat(`env >"${dir}/env"\necho "Retired item-42."\n`);

    await retire(bin, "item-42", 10_000).finally(() => {
      if (saved === undefined) delete process.env.AGENT_CHAT_NAME;
      else process.env.AGENT_CHAT_NAME = saved;
    });

    expect(readFileSync(join(dir, "env"), "utf8")).not.toContain("AGENT_CHAT_NAME=");
  });

  // Kills: skipping the caller check, so a crafted caller reaches the child env.
  it("refuses a caller that is not a peer name before running anything", async () => {
    const bin = fakeAgentChat("exit 0\n");
    await expect(retire(bin, "item-42", 10_000, { caller: "-x y" })).rejects.toThrow(/invalid caller/);
    expect(() => readFileSync(join(dir, "argv"))).toThrow();
  });
});
