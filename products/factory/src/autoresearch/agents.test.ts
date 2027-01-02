import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Digest, Idea, ImplementRequest } from "@titan-design/autoresearch";
import { parseLimits } from "@titan-design/agent-dispatch/limits";
import { priceRequest } from "@titan-design/session-analytics";
import { partialFake } from "@titan-design/test-kit";
import { seedRepo, seedRepoWithOrigin, withHistory } from "@titan-design/test-kit/git";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { arAgentPorts, plannerName, type ArAgentsOptions } from "./agents.js";
import { installAgentChatFake, writeFakeRoster } from "../test-support/agent-chat-fake.js";
import { loadWaitPort } from "./load-wait.js";
import { resumeContract } from "./planner-brief.js";

let dir: string;
let clone: string;
let bases: string[];
const signal = new AbortController().signal;
/** Every test shells out to git and a node fake many times, which a loaded CI runner stretches past the defaults. */
const WAIT = { timeout: 20_000, interval: 10 };
vi.setConfig({ testTimeout: 60_000 });
const OPEN = { version: 1, pools: { agents: { config_dir: "/accounts/agents", ceiling_five_hour: 90, reserve_seven_day: 5 } } };

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd, encoding: "utf8" }).trim();

function assistantLine(requestId: string, text: string, cache: { read: number; w5m: number; w1h: number }): string {
  const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: cache.read, cache_creation_input_tokens: cache.w5m + cache.w1h,
    cache_creation: { ephemeral_5m_input_tokens: cache.w5m, ephemeral_1h_input_tokens: cache.w1h } };
  return JSON.stringify({ type: "assistant", sessionId: "s", cwd: dir, timestamp: "2026-10-21T00:00:00Z", requestId,
    message: { role: "assistant", id: `m-${requestId}`, model: "claude-sonnet-5-5", usage, content: [{ type: "text", text }] } });
}

const final = (requestId: string, body: string, cache = { read: 0, w5m: 0, w1h: 0 }) => assistantLine(requestId, "Done.\n```json\n" + body + "\n```", cache);
const implemented = (requestId = "r-final") => final(requestId, '{"head": "{HEAD}", "lesson": "smaller is better"}');
const behave = (name: string, script: { commit?: boolean; pending?: boolean; hang?: boolean; unregistered?: boolean; turns?: string[] }) => writeFileSync(join(dir, "behave", `${name}.json`), JSON.stringify(script));

const calls = (): { args: string[]; head?: string; brief?: string }[] =>
  existsSync(join(dir, "calls.jsonl")) ? readFileSync(join(dir, "calls.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
const spawns = () => calls().filter((call) => call.args[1] === "spawn" || call.args[1] === "resume");
const roster = (): Record<string, unknown>[] => (existsSync(join(dir, "roster.json")) ? JSON.parse(readFileSync(join(dir, "roster.json"), "utf8")) : []);
const setRoster = (rows: Record<string, unknown>[]) => writeFakeRoster(dir, rows);
const row = (name: string, cwd: string, presence = "exited") => ({ name, agentId: name, state: presence, presence, status: "x", profile: "impl", surface: "headless", cwd, sessionId: `s-${name}`, generation: 1, transcriptPath: join(dir, `t-${name}.jsonl`) });

function ports(overrides: Partial<ArAgentsOptions> = {}) {
  const bin = join(dir, "agent-chat");
  return arAgentPorts({
    clone, target: { name: "demo", adapterDir: "adapter" }, configDir: "/accounts/agents", account: "agents", plannerCwd: clone,
    agentChat: { bin, timeoutMs: 10_000, pollMs: 5 },
    profiles: { implementer: "impl", planner: "planner" },
    limits: { pool: "agents", read: () => parseLimits(OPEN) },
    load: { ceiling: 28, pollMs: 1 },
    ...overrides,
  });
}

const idea = (id: string): Idea => partialFake<Idea>({ id, class: "accept-gate", targets: [], mechanism: "m" });
const request = (tree: string, id: string, extra: Partial<ImplementRequest> = {}): ImplementRequest =>
  ({ runId: "run-1", idea: idea(id), tree, base: bases[0]!, brief: "make it faster", round: 1, lane: 1, fork: "explore", ...extra });
const nameFor = (tree: string, round: number, id: string) => basename(tree).replace(new RegExp(`-${id}-[0-9a-f]{12}$`), `-r${round}-${id}`);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ar-agents-"));
  installAgentChatFake(dir, ["impl", "planner"]);
  vi.stubEnv("AGENT_CHAT_HOME", dir);
  clone = join(dir, "clone");
  seedRepo(clone, {});
  bases = withHistory(clone, ["one", "two"].map((text) => ({ files: { "file.txt": text }, message: text })));
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("the load wait", () => {
  it("does not start a stage while the five-minute load equals the ceiling", async () => {
    const readings = [28.0, 27.9];
    const wait = loadWaitPort({ ceiling: 28, pollMs: 1, readLoad5: () => readings.shift() ?? 0 });

    const waited = await wait({ stage: "implement" }, signal);

    expect(waited.load5).toBe(27.9);
    expect(readings).toEqual([]);
  });

  it("keeps the deadline of the step's first start across a restart", async () => {
    const readings = [30, 30, 30, 1];
    const wait = loadWaitPort({ ceiling: 28, pollMs: 1, maxWaitMs: 5_000, readLoad5: () => readings.shift() ?? 0, now: () => Date.parse("2026-01-01T00:00:10Z") });

    await expect(wait({ stage: "implement", firstStartedAt: "2026-01-01T00:00:00Z" }, signal)).rejects.toThrow("[load-timeout] implement held 10000 ms");
    expect(readings).toHaveLength(3);
  });

  it("fails a stage held for exactly maxWaitMs", async () => {
    const readings = [30, 1];
    const wait = loadWaitPort({ ceiling: 28, pollMs: 1, maxWaitMs: 5_000, readLoad5: () => readings.shift() ?? 0, now: () => Date.parse("2026-01-01T00:00:05Z") });

    await expect(wait({ stage: "implement", firstStartedAt: "2026-01-01T00:00:00Z" }, signal)).rejects.toThrow("[load-timeout] implement held 5000 ms");
  });

  it("counts the wait from the step's first start, and from now when that start is unreadable", async () => {
    const wait = loadWaitPort({ ceiling: 28, pollMs: 1, readLoad5: () => 1, now: () => Date.parse("2026-01-01T00:00:10Z") });

    expect(await wait({ stage: "implement", firstStartedAt: "2026-01-01T00:00:04Z" }, signal)).toEqual({ waitedMs: 6_000, load5: 1 });
    expect(await wait({ stage: "implement", firstStartedAt: "not a time" }, signal)).toEqual({ waitedMs: 0, load5: 1 });
  });
});

describe("idea trees", () => {
  it("are cut at the requested base, not the clone's head", async () => {
    const { tree } = await ports().allocTree({ runId: "run-1", ideaId: "i-aaa", base: bases[0]!, lane: 1 }, signal);

    expect(git(tree, "rev-parse", "HEAD")).toBe(bases[0]);
  });

  it("are not released while a live agent's cwd is inside them", async () => {
    const p = ports();
    const { tree } = await p.allocTree({ runId: "run-1", ideaId: "i-aaa", base: bases[0]!, lane: 1 }, signal);
    setRoster([row("ar-other", join(tree, "sub"), "live")]);

    await expect(p.releaseTree({ tree }, signal)).rejects.toThrow("[tree-live]");
    expect(existsSync(tree)).toBe(true);
  });

  it("are released though the implementer left uncommitted files, with the discarded paths counted in a warning", async () => {
    const warnings: string[] = [];
    const p = ports({ warn: (message) => warnings.push(message) });
    const { tree, branch } = await p.allocTree({ runId: "run-1", ideaId: "i-aaa", base: bases[1]!, lane: 1 }, signal);
    writeFileSync(join(tree, "file.txt"), "half an edit");
    writeFileSync(join(tree, "scratch.txt"), "left behind");

    await p.releaseTree({ tree }, signal);

    expect(existsSync(tree)).toBe(false);
    expect(git(clone, "rev-parse", "--verify", branch)).toBe(bases[1]);
    expect(warnings).toEqual([expect.stringMatching(/^\[release\] .* 2 uncommitted/)]);
  });

  it("log why a release failed", async () => {
    const warnings: string[] = [];
    const p = ports({ warn: (message) => warnings.push(message) });
    const { tree } = await p.allocTree({ runId: "run-1", ideaId: "i-aaa", base: bases[0]!, lane: 1 }, signal);
    setRoster([row("ar-other", tree, "live")]);

    await expect(p.releaseTree({ tree }, signal)).rejects.toThrow("[tree-live]");

    expect(warnings).toEqual([expect.stringContaining("[tree-live]")]);
  });

  it("are released with their branch kept", async () => {
    const p = ports();
    const { tree, branch } = await p.allocTree({ runId: "run-1", ideaId: "i-aaa", base: bases[1]!, lane: 1 }, signal);

    await p.releaseTree({ tree }, signal);

    expect(existsSync(tree)).toBe(false);
    expect(git(clone, "rev-parse", "--verify", branch)).toBe(bases[1]);
  });
});

describe("an idea tried again after the ratchet moved past main", () => {
  let heads: string[];
  const alloc = (base: string) => ports().allocTree({ runId: "run-1", ideaId: "i-aaa", base, lane: 1 }, signal);

  beforeEach(() => {
    clone = join(dir, "clone-with-origin");
    seedRepoWithOrigin(clone, join(dir, "origin.git"));
    heads = withHistory(clone, ["one", "two"].map((text) => ({ branch: "ratchet", from: text === "one" ? "main" : undefined, files: { "file.txt": text }, message: text })));
    // The allocator counts work on the checked-out branch as landed, so the clone sits on main, as a target clone does.
    git(clone, "checkout", "--quiet", "main");
  });

  it("starts at the new head when its first spawn was refused", async () => {
    const first = await alloc(heads[0]!);
    await ports().releaseTree({ tree: first.tree }, signal);

    const second = await alloc(heads[1]!);

    expect(git(second.tree, "rev-parse", "HEAD")).toBe(heads[1]);
  });

  it("starts at the new head when it was superseded, and its earlier commit stays on its branch", async () => {
    const first = await alloc(heads[0]!);
    git(first.tree, "commit", "--quiet", "--allow-empty", "-m", "winner");
    const winner = git(first.tree, "rev-parse", "HEAD");
    await ports().releaseTree({ tree: first.tree }, signal);

    const second = await alloc(heads[1]!);

    expect(git(second.tree, "rev-parse", "HEAD")).toBe(heads[1]);
    expect(git(clone, "rev-parse", first.branch)).toBe(winner);
  });
});

describe("implementers", () => {
  it("spawn on the agents account's config dir and report the head they committed", async () => {
    const p = ports();
    const { tree } = await p.allocTree({ runId: "run-1", ideaId: "i-aaa", base: bases[0]!, lane: 1 }, signal);
    behave(nameFor(tree, 1, "i-aaa"), { commit: true, turns: [implemented()] });

    const built = await p.implement(request(tree, "i-aaa"), signal);

    const argv = spawns()[0]!.args;
    expect(argv.slice(0, 4)).toEqual(["agent", "spawn", nameFor(tree, 1, "i-aaa"), "impl"]);
    expect(argv[argv.indexOf("--config-dir") + 1]).toBe("/accounts/agents");
    expect(built).toMatchObject({ head: git(tree, "rev-parse", "HEAD"), mode: "spawn", account: "agents", agent: nameFor(tree, 1, "i-aaa") });
  });

  it("adopt the idea tree rather than getting a fresh worktree from the default branch", async () => {
    const p = ports();
    const { tree } = await p.allocTree({ runId: "run-1", ideaId: "i-aaa", base: bases[0]!, lane: 1 }, signal);
    behave(nameFor(tree, 1, "i-aaa"), { commit: true, turns: [implemented()] });

    await p.implement(request(tree, "i-aaa"), signal);

    const argv = spawns()[0]!.args;
    expect(argv[argv.indexOf("--worktree") + 1]).toBe(tree);
  });

  it("spawn without --worktree, and warn that the tree is not adopted, on an agent-chat whose help lacks the flag", async () => {
    writeFileSync(join(dir, "spawn-help.txt"), "Usage: agent-chat agent spawn <name> <profile>\n  --cwd <dir>\n");
    const warnings: string[] = [];
    const p = ports({ warn: (message) => warnings.push(message) });
    const { tree } = await p.allocTree({ runId: "run-1", ideaId: "i-aaa", base: bases[0]!, lane: 1 }, signal);
    behave(nameFor(tree, 1, "i-aaa"), { commit: true, turns: [implemented()] });

    await p.implement(request(tree, "i-aaa"), signal);

    expect(spawns()[0]!.args).not.toContain("--worktree");
    expect(warnings).toEqual([expect.stringContaining(`[no-adopt]`)]);
    expect(warnings[0]).toContain(tree);
  });

  it("are named from the request's run id, not from the tree they were handed", async () => {
    const p = ports();
    const { tree } = await p.allocTree({ runId: "run-1", ideaId: "i-aaa", base: bases[0]!, lane: 1 }, signal);
    const name = `${plannerName("run-2").replace(/-planner$/, "")}-r1-i-aaa`;
    behave(name, { commit: true, turns: [implemented()] });

    const built = await p.implement(request(tree, "i-aaa", { runId: "run-2" }), signal);

    expect(spawns()[0]!.args[2]).toBe(name);
    expect(built.agent).toBe(name);
  });

  it("sum cache reads and writes over every turn, counting a split response once", async () => {
    const p = ports();
    const { tree } = await p.allocTree({ runId: "run-1", ideaId: "i-aaa", base: bases[0]!, lane: 1 }, signal);
    const first = { read: 100, w5m: 10, w1h: 1 };
    const last = { read: 200, w5m: 20, w1h: 2 };
    behave(nameFor(tree, 1, "i-aaa"), { commit: true, turns: [assistantLine("r1", "reading", first), assistantLine("r1", "still r1", first), final("r2", '{"head": "{HEAD}"}', last)] });

    const built = await p.implement(request(tree, "i-aaa"), signal);

    expect(built.usage).toMatchObject({ cacheReadTokens: 300, cacheWrite5mTokens: 30, cacheWrite1hTokens: 3 });
    const priced = (cache: typeof first) => priceRequest({ inputTokens: 10, outputTokens: 5, cacheReadTokens: cache.read, cacheCreation5mTokens: cache.w5m, cacheCreation1hTokens: cache.w1h }, "claude-sonnet-5-5", "2026-10-21T00:00:00Z").costUsd;
    expect(built.usd).toBeGreaterThan(0);
    expect(built.usd).toBeCloseTo(priced(first) + priced(last), 12);
    expect(built.usage?.usd).toBe(built.usd);
  });

  it("refuse before any spawn when the limits close the pool", async () => {
    const p = ports({ limits: { pool: "agents", read: () => parseLimits({ version: 1, pools: {} }) } });
    const { tree } = await p.allocTree({ runId: "run-1", ideaId: "i-aaa", base: bases[0]!, lane: 1 }, signal);
    behave(nameFor(tree, 1, "i-aaa"), { commit: true, turns: [implemented()] });

    await expect(p.implement(request(tree, "i-aaa"), signal)).rejects.toThrow("[limits] pool agents has no limits");
    expect(spawns()).toEqual([]);
  });

  it("join an agent a restarted host already spawned instead of spawning it again", async () => {
    const p = ports();
    const { tree } = await p.allocTree({ runId: "run-1", ideaId: "i-aaa", base: bases[0]!, lane: 1 }, signal);
    const name = nameFor(tree, 1, "i-aaa");
    setRoster([row(name, tree)]);
    appendFileSync(join(dir, `t-${name}.jsonl`), implemented().replace("{HEAD}", bases[0]!) + "\n");

    const built = await p.implement(request(tree, "i-aaa"), signal);

    expect(spawns()).toEqual([]);
    expect(built.head).toBe(bases[0]);
  });

  it("on an exploit lane resume the winner in its re-created tree at the ratchet head", async () => {
    const p = ports();
    const { tree } = await p.allocTree({ runId: "run-1", ideaId: "i-bbb", base: bases[1]!, lane: 1 }, signal);
    const winnerHome = join(dir, "winner-tree");
    setRoster([row("ar-winner", winnerHome)]);
    behave("ar-winner", { commit: true, turns: [implemented()] });

    const built = await p.implement(request(tree, "i-bbb", { fork: "exploit", resumeFrom: "ar-winner", round: 2 }), signal);

    const [resume] = spawns();
    expect(resume?.args.slice(0, 3)).toEqual(["agent", "resume", "ar-winner"]);
    expect(resume?.head).toBe(bases[1]);
    expect(built).toMatchObject({ mode: "resume", resumedFrom: "ar-winner", agent: "ar-winner", head: git(tree, "rev-parse", "HEAD") });
    expect(existsSync(winnerHome)).toBe(false);
  });

  it("on an exploit lane resume a winner that adopted the idea tree in place, without moving it", async () => {
    const p = ports();
    const { tree } = await p.allocTree({ runId: "run-1", ideaId: "i-bbb", base: bases[1]!, lane: 1 }, signal);
    setRoster([row("ar-winner", tree)]);
    behave("ar-winner", { commit: true, turns: [implemented()] });

    const built = await p.implement(request(tree, "i-bbb", { fork: "exploit", resumeFrom: "ar-winner", round: 2 }), signal);

    expect(spawns()[0]?.head).toBe(bases[1]);
    expect(built).toMatchObject({ mode: "resume", agent: "ar-winner", head: git(tree, "rev-parse", "HEAD") });
    expect(existsSync(tree)).toBe(true);
  });

  it("on a resume count only the new turn's usage, not the winner's earlier turns", async () => {
    const p = ports();
    const { tree } = await p.allocTree({ runId: "run-1", ideaId: "i-bbb", base: bases[1]!, lane: 1 }, signal);
    setRoster([row("ar-winner", join(dir, "winner-tree"))]);
    appendFileSync(join(dir, "t-ar-winner.jsonl"), final("r-old", `{"head": "${bases[0]!}"}`, { read: 500, w5m: 50, w1h: 5 }) + "\n");
    behave("ar-winner", { commit: true, turns: [final("r-new", '{"head": "{HEAD}"}', { read: 7, w5m: 3, w1h: 1 })] });

    const built = await p.implement(request(tree, "i-bbb", { fork: "exploit", resumeFrom: "ar-winner", round: 2 }), signal);

    expect(built.usage).toMatchObject({ cacheReadTokens: 7, cacheWrite5mTokens: 3, cacheWrite1hTokens: 1 });
  });

  it("read the last fenced JSON block of the final message when it has several", async () => {
    const p = ports();
    const { tree } = await p.allocTree({ runId: "run-1", ideaId: "i-aaa", base: bases[0]!, lane: 1 }, signal);
    const text = 'Planned:\n```json\n{"head": "not-this-one"}\n```\nDone.\n```json\n{"head": "{HEAD}"}\n```';
    behave(nameFor(tree, 1, "i-aaa"), { commit: true, turns: [assistantLine("r1", text, { read: 0, w5m: 0, w1h: 0 })] });

    const built = await p.implement(request(tree, "i-aaa"), signal);

    expect(built.head).toBe(git(tree, "rev-parse", "HEAD"));
  });

  it("of later lanes start only after the round's first lane has answered", async () => {
    const p = ports();
    const one = await p.allocTree({ runId: "run-1", ideaId: "i-one", base: bases[0]!, lane: 1 }, signal);
    const two = await p.allocTree({ runId: "run-1", ideaId: "i-two", base: bases[0]!, lane: 2 }, signal);
    const first = nameFor(one.tree, 1, "i-one");
    behave(first, { commit: true, pending: true });
    behave(nameFor(two.tree, 1, "i-two"), { commit: true, turns: [implemented()] });

    const lanes = [p.implement(request(one.tree, "i-one"), signal), p.implement(request(two.tree, "i-two", { lane: 2 }), signal)];
    await vi.waitFor(() => expect(spawns()).toHaveLength(1), WAIT);
    await sleep(60);
    expect(spawns().map((call) => call.args[2])).toEqual([first]);

    appendFileSync(join(dir, `t-${first}.jsonl`), assistantLine("r0", "looking", { read: 0, w5m: 0, w1h: 0 }) + "\n");
    await vi.waitFor(() => expect(spawns()).toHaveLength(2), WAIT);
    // The fake rewrites the whole roster when lane 2's spawn finishes, so lane 1's exit is written only after that.
    await vi.waitFor(() => expect(roster().map((r) => r.name)).toContain(nameFor(two.tree, 1, "i-two")), WAIT);
    appendFileSync(join(dir, `t-${first}.jsonl`), implemented().replace("{HEAD}", git(one.tree, "rev-parse", "HEAD")) + "\n");
    setRoster(roster().map((r) => (r.name === first ? { ...r, presence: "exited" } : r)));

    await expect(Promise.all(lanes)).resolves.toHaveLength(2);
  });
});

const QUOTA = { keptLastRound: [], minPool: 12, queuedBefore: 0 };

describe("a tree whose agent is not confirmed exited", () => {
  const until = (condition: () => boolean) => vi.waitFor(() => expect(condition()).toBe(true), WAIT);
  const breakRoster = () => writeFileSync(join(dir, "roster.json"), "not json");

  async function resumedWinner(home: (tree: string) => string, behaviour: Parameters<typeof behave>[1]) {
    const warnings: string[] = [];
    const p = ports({ warn: (message) => warnings.push(message), agentChat: { bin: join(dir, "agent-chat"), timeoutMs: 1_500, pollMs: 5 } });
    const { tree, branch } = await p.allocTree({ runId: "run-1", ideaId: "i-bbb", base: bases[1]!, lane: 1 }, signal);
    const at = home(tree);
    setRoster([row("ar-winner", at)]);
    behave("ar-winner", behaviour);
    const turn = p.implement(request(tree, "i-bbb", { fork: "exploit", resumeFrom: "ar-winner", round: 2 }), signal);
    return { p, tree, branch, at, turn, warnings };
  }

  it("is not released when a roster read fails while the resumed winner is live at its old home", async () => {
    const { p, tree, branch, at, turn, warnings } = await resumedWinner(() => join(dir, "winner-tree"), { pending: true });
    const failed = expect(turn).rejects.toThrow();
    await until(() => roster()[0]?.presence === "live");
    const live = roster();
    writeFileSync(join(at, "scratch.txt"), "unsaved");
    breakRoster();
    await failed;
    setRoster(live);

    await expect(p.releaseTree({ tree }, signal)).rejects.toThrow("[tree-live]");

    expect(readFileSync(join(at, "scratch.txt"), "utf8")).toBe("unsaved");
    expect(warnings).toContainEqual(expect.stringContaining("[tree-held]"));

    appendFileSync(join(dir, "t-ar-winner.jsonl"), implemented().replace("{HEAD}", bases[1]!) + "\n");
    setRoster([row("ar-winner", at)]);
    await p.releaseTree({ tree }, signal);
    expect([existsSync(at), existsSync(tree)]).toEqual([false, false]);
    expect(git(clone, "rev-parse", "--verify", branch)).toBe(bases[1]);
  });

  it.each([
    ["at its old home", () => join(dir, "winner-tree")],
    ["in the idea tree it adopted", (tree: string) => tree],
  ])("is not released on a stale exited row after the resume timed out, with the winner %s", async (_where, home) => {
    const { p, tree, at, turn } = await resumedWinner(home, { hang: true });
    await expect(turn).rejects.toThrow();
    writeFileSync(join(at, "scratch.txt"), "unsaved");

    await expect(p.releaseTree({ tree }, signal)).rejects.toThrow("[tree-held]");

    expect(readFileSync(join(at, "scratch.txt"), "utf8")).toBe("unsaved");
  });

  it("is not released after a spawn timed out before the agent reached the roster", async () => {
    const p = ports({ warn: () => {}, agentChat: { bin: join(dir, "agent-chat"), timeoutMs: 1_500, pollMs: 5 } });
    const { tree } = await p.allocTree({ runId: "run-1", ideaId: "i-aaa", base: bases[0]!, lane: 1 }, signal);
    behave(nameFor(tree, 1, "i-aaa"), { hang: true });
    await expect(p.implement(request(tree, "i-aaa"), signal)).rejects.toThrow();

    await expect(p.releaseTree({ tree }, signal)).rejects.toThrow("[tree-held]");

    expect(existsSync(tree)).toBe(true);
  });

  const CLOSED = { pool: "agents", read: () => parseLimits({ version: 1, pools: {} }) };

  it("is not released after a spawn that launched but never registered, though its row reads exited", async () => {
    const p = ports({ warn: () => {} });
    const { tree } = await p.allocTree({ runId: "run-1", ideaId: "i-aaa", base: bases[0]!, lane: 1 }, signal);
    const name = nameFor(tree, 1, "i-aaa");
    behave(name, { unregistered: true });
    await expect(p.implement(request(tree, "i-aaa"), signal)).rejects.toThrow("never registered");
    writeFileSync(join(tree, "scratch.txt"), "unsaved");

    await expect(p.releaseTree({ tree }, signal)).rejects.toThrow("[tree-held]");

    expect(roster()).toMatchObject([{ name, presence: "exited" }]);
    expect(readFileSync(join(tree, "scratch.txt"), "utf8")).toBe("unsaved");
  });

  it("stays held when a restarted host's second resume is refused by the limits, after the first went unanswered", async () => {
    const { tree, at, turn } = await resumedWinner(() => join(dir, "winner-tree"), { hang: true });
    await expect(turn).rejects.toThrow();
    writeFileSync(join(at, "scratch.txt"), "unsaved");
    const restarted = ports({ warn: () => {}, limits: CLOSED });

    await expect(restarted.implement(request(tree, "i-bbb", { fork: "exploit", resumeFrom: "ar-winner", round: 2 }), signal)).rejects.toThrow("[limits]");
    await expect(restarted.releaseTree({ tree }, signal)).rejects.toThrow("[tree-held]");

    expect(git(clone, "worktree", "list", "--porcelain")).toMatch(/^locked .*autoresearch-hold/m);
    expect(readFileSync(join(at, "scratch.txt"), "utf8")).toBe("unsaved");
  });

  it("stays held when a restarted host's second spawn is refused by the limits and no row names the agent", async () => {
    const first = ports({ warn: () => {}, agentChat: { bin: join(dir, "agent-chat"), timeoutMs: 1_500, pollMs: 5 } });
    const { tree } = await first.allocTree({ runId: "run-1", ideaId: "i-aaa", base: bases[0]!, lane: 1 }, signal);
    behave(nameFor(tree, 1, "i-aaa"), { hang: true });
    await expect(first.implement(request(tree, "i-aaa"), signal)).rejects.toThrow();
    const restarted = ports({ warn: () => {}, limits: CLOSED });

    await expect(restarted.implement(request(tree, "i-aaa"), signal)).rejects.toThrow("[limits]");
    await expect(restarted.releaseTree({ tree }, signal)).rejects.toThrow("[tree-held]");

    expect(existsSync(tree)).toBe(true);
  });

  it("is not released on the transcript of an ended turn when the next resume never registered", async () => {
    const { tree, at, turn } = await resumedWinner(() => join(dir, "winner-tree"), { hang: true });
    await expect(turn).rejects.toThrow();
    appendFileSync(join(dir, "t-ar-winner.jsonl"), implemented().replace("{HEAD}", bases[1]!) + "\n");
    behave("ar-winner", { unregistered: true });
    const restarted = ports({ warn: () => {} });

    await expect(restarted.implement(request(tree, "i-bbb", { fork: "exploit", resumeFrom: "ar-winner", round: 2 }), signal)).rejects.toThrow("never registered");
    await expect(restarted.releaseTree({ tree }, signal)).rejects.toThrow("[tree-held]");

    expect(existsSync(at)).toBe(true);
  });

  it("goes back to the idea's path and is released when the limits refused the resume before it was sent", async () => {
    const p = ports({ limits: CLOSED });
    const { tree } = await p.allocTree({ runId: "run-1", ideaId: "i-bbb", base: bases[1]!, lane: 1 }, signal);
    setRoster([row("ar-winner", join(dir, "winner-tree"))]);
    await expect(p.implement(request(tree, "i-bbb", { fork: "exploit", resumeFrom: "ar-winner", round: 2 }), signal)).rejects.toThrow("[limits]");
    expect(existsSync(tree)).toBe(true);

    await p.releaseTree({ tree }, signal);

    expect(existsSync(tree)).toBe(false);
  });
});

describe("the planner", () => {
  it("is spawned in round 1 and resumed in round 2", async () => {
    const p = ports();
    const name = plannerName("run-1");
    behave(name, { turns: [final("p1", '{"add": []}')] });
    const input = { runId: "run-1", digest: partialFake<Digest>(), violations: [], quota: QUOTA };

    expect(await p.plan({ ...input, round: 1, mode: "spawn" }, signal)).toMatchObject({ ops: { add: [] }, agent: name, mode: "spawn" });
    behave(name, { turns: [final("p2", '{"add": [], "close": []}')] });
    expect(await p.plan({ ...input, round: 2, mode: "resume" }, signal)).toMatchObject({ ops: { add: [], close: [] }, agent: name, mode: "resume" });

    expect(spawns().map((call) => call.args.slice(0, 3))).toEqual([["agent", "spawn", name], ["agent", "resume", name]]);
  });

  it("is spawned with the program path and the ops contract, and resumed with the contract line", async () => {
    const p = ports();
    const name = plannerName("run-1");
    behave(name, { turns: [final("p1", '{"add": []}')] });
    const input = { runId: "run-1", digest: partialFake<Digest>(), violations: [], quota: QUOTA };

    await p.plan({ ...input, round: 1, mode: "spawn" }, signal);
    await p.plan({ ...input, round: 2, mode: "resume" }, signal);

    const [spawned, resumed] = spawns();
    expect(spawned!.brief).toContain(join(clone, "adapter", "program.md"));
    expect(spawned!.brief).toContain("End contract:");
    expect(resumed!.args[resumed!.args.indexOf("--message") + 1]).toContain(resumeContract);
  });

  it("asks, like the implementer, for the ```json fence the answer parser reads", async () => {
    const p = ports();
    const { tree } = await p.allocTree({ runId: "run-1", ideaId: "i-aaa", base: bases[0]!, lane: 1 }, signal);
    behave(nameFor(tree, 1, "i-aaa"), { commit: true, turns: [implemented()] });
    behave(plannerName("run-1"), { turns: [final("p1", '{"add": []}')] });
    const input = { runId: "run-1", digest: partialFake<Digest>(), violations: [], quota: QUOTA };

    await p.implement(request(tree, "i-aaa"), signal);
    await p.plan({ ...input, round: 1, mode: "spawn" }, signal);
    await p.plan({ ...input, round: 2, mode: "resume" }, signal);

    const [implementer, spawned, resumed] = spawns();
    for (const brief of [implementer!.brief, spawned!.brief, resumed!.args[resumed!.args.indexOf("--message") + 1]]) expect(brief).toContain("one ```json fenced block");
  });

  it("parses a final answer longer than the transcript reader's span cap", async () => {
    const p = ports();
    const name = plannerName("run-1");
    const analysis = "x".repeat(17_000);
    behave(name, { turns: [final("p1", JSON.stringify({ add: [], analysis: [analysis] }))] });

    const planned = await p.plan({ runId: "run-1", digest: partialFake<Digest>(), violations: [], quota: QUOTA, round: 1, mode: "spawn" }, signal);

    expect(planned.ops).toEqual({ add: [], analysis: [analysis] });
  });

  it("reads the json answer when a ts block comes before it", async () => {
    const p = ports();
    const name = plannerName("run-1");
    const text = "Sketch:\n```ts\nconst x = 1;\n```\nAnswer:\n```json\n{\"add\": []}\n```";
    behave(name, { turns: [assistantLine("p1", text, { read: 0, w5m: 0, w1h: 0 })] });

    const planned = await p.plan({ runId: "run-1", digest: partialFake<Digest>(), violations: [], quota: QUOTA, round: 1, mode: "spawn" }, signal);

    expect(planned.ops).toEqual({ add: [] });
  });

  it("reports a final message with no JSON as malformed rather than failing the step", async () => {
    const p = ports();
    const name = plannerName("run-1");
    behave(name, { turns: [assistantLine("p1", "Here are the ideas, no block.", { read: 0, w5m: 0, w1h: 0 })] });

    const planned = await p.plan({ runId: "run-1", digest: partialFake<Digest>(), violations: [], quota: QUOTA, round: 1, mode: "spawn" }, signal);

    expect(planned).toMatchObject({ ops: {}, malformed: expect.stringContaining("[final-message] the agent's last message has no ```json fenced block"), agent: name });
  });

  it("gets a second round-1 turn naming the quota its first answer missed", async () => {
    const p = ports();
    const name = plannerName("run-1");
    behave(name, { turns: [final("p1", '{"add": []}')] });
    const input = { runId: "run-1", digest: partialFake<Digest>(), quota: QUOTA, round: 1 };

    await p.plan({ ...input, violations: [], mode: "spawn" }, signal);
    behave(name, { turns: [final("p2", '{"add": []}')] });
    await p.plan({ ...input, violations: ["candidate pool 6 is under 12"], mode: "resume" }, signal);

    const retry = spawns()[1]!;
    expect(retry.args.slice(0, 3)).toEqual(["agent", "resume", name]);
    expect(retry.args[retry.args.indexOf("--message") + 1]).toContain("candidate pool 6 is under 12");
  });

  it("reports its session and the cache reads of its turn beside the ops", async () => {
    const p = ports();
    const name = plannerName("run-1");
    behave(name, { turns: [final("p1", '{"add": []}', { read: 120, w5m: 12, w1h: 0 })] });

    const planned = await p.plan({ runId: "run-1", digest: partialFake<Digest>(), violations: [], quota: QUOTA, round: 1, mode: "spawn" }, signal);

    expect(planned).toMatchObject({ sessionId: `s-${name}`, usage: { cacheReadTokens: 120, cacheWrite5mTokens: 12 } });
    expect(planned.usage!.usd).toBeGreaterThan(0);
  });
});
