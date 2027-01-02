import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DispatchError,
  DispatchTimeoutError,
  agentChatEnv,
  buildSpawnArgs,
  dispatchToAgentChat as dispatchWithAllowlist,
  type DispatchRequest,
} from "./dispatch.js";
import { installExecutable, installProfiles } from "./test-support.js";

// relay's profile names; the allowlist is the caller's policy, passed in.
const DISPATCH_PROFILE = "relay-implementer";
const REVIEW_PROFILE = "relay-reviewer";
const dispatchToAgentChat = (req: DispatchRequest, timeoutMs: number) =>
  dispatchWithAllowlist(req, timeoutMs, [DISPATCH_PROFILE, REVIEW_PROFILE]);

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "relay-daemon-dispatch-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * A fake `agent-chat` binary. Records its own argv and cwd so a test can assert
 * what the real CLI would have received — the same fake-binary seam
 * `initiative.test.ts` uses, which survives R-61 precisely because dispatch
 * still crosses a process boundary rather than a library call.
 */
function fakeAgentChat(script = "exit 0\n"): string {
  const path = join(dir, "agent-chat");
  installExecutable(
    path,
    `#!/bin/sh\n` +
      `: >"${dir}/argv"\n` +
      // NUL-separated, not newline: briefs are multi-line by construction, and
      // newline framing would silently split one argument into several.
      `for a in "$@"; do printf '%s\\0' "$a" >>"${dir}/argv"; done\n` +
      `pwd >"${dir}/cwd"\n` +
      // Drained before the script runs, so R-68's assertion has something to
      // read AND the child does not exit with a brief still unread in the pipe.
      `cat >"${dir}/stdin"\n` +
      script,
  );
  return path;
}

const recordedArgv = (): string[] =>
  readFileSync(join(dir, "argv"), "utf8").split("\0").slice(0, -1);

const recordedStdin = (): string => readFileSync(join(dir, "stdin"), "utf8");

const request = (bin: string, over: Record<string, unknown> = {}) => ({
  agentChatBinPath: bin,
  peerName: "relay-item-42",
  profile: DISPATCH_PROFILE,
  brief: "Fix the squeaky floor",
  briefing: "relay",
  cwd: dir,
  profilesDir: installProfiles(dir, {
    [DISPATCH_PROFILE]: "headless",
    [REVIEW_PROFILE]: "headless",
  }),
  ...over,
});

describe("broker reply timeout", () => {
  it("rejects a spawn whose stderr is the broker's reply-timeout line with a timeout", async () => {
    const bin = fakeAgentChat(`echo "broker did not answer spawn_result" >&2\nexit 1\n`);
    const error = await dispatchToAgentChat(request(bin), 10_000).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DispatchTimeoutError);
  });

  // agent-chat's own text: BrokerTimeoutError with advice, and deliveryUnknownError.
  const ADVISED =
    "broker did not answer spawn_result: the broker may still deliver this message. Before retrying, check events.db for kind='message'.";
  const UNKNOWN =
    "broker restarting: the connection to the agent-chat broker was lost before its reply arrived. " +
    "Delivery is unknown — it may already have been received and acted on. Check before retrying; " +
    "the broker should be reachable again within 30 s.";

  it.each([
    ["an advised reply timeout", ADVISED],
    ["a lost reply with delivery unknown", UNKNOWN],
  ])("rejects a spawn whose stderr is %s with a timeout", async (_label, line) => {
    const bin = fakeAgentChat(`cat >&2 <<'LINE'\n${line}\nLINE\nexit 1\n`);
    const error = await dispatchToAgentChat(request(bin), 10_000).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DispatchTimeoutError);
  });

  it("keeps a delivery-unknown line on stdout a plain refusal", async () => {
    const bin = fakeAgentChat(`cat <<'LINE'\n${UNKNOWN}\nLINE\nexit 1\n`);
    const error = await dispatchToAgentChat(request(bin), 10_000).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DispatchError);
    expect(error).not.toBeInstanceOf(DispatchTimeoutError);
  });

  it("keeps the same text on stdout a plain refusal", async () => {
    const bin = fakeAgentChat(`echo "broker did not answer spawn_result"\nexit 1\n`);
    const error = await dispatchToAgentChat(request(bin), 10_000).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DispatchError);
    expect(error).not.toBeInstanceOf(DispatchTimeoutError);
  });
});

describe("profile allowlist", () => {
  it("refuses a profile that is neither the implementer nor the reviewer", async () => {
    const bin = fakeAgentChat();
    // Installed and headless, so the installed-profile guard would let it through: only the allowlist can refuse.
    const profilesDir = installProfiles(dir, { implementer: "headless" });

    // Settled to a string so a dispatch that goes through fails as an AssertionError, which fix-proof needs to count a kill.
    const outcome = await dispatchToAgentChat(request(bin, { profile: "implementer", profilesDir }), 10_000).then(
      () => "dispatched",
      String,
    );

    expect(outcome).toMatch(/^DispatchError: unknown profile: .implementer./);
    expect(existsSync(join(dir, "argv"))).toBe(false);
  });
});

describe("buildSpawnArgs", () => {
  it("asks for the brief on stdin instead of putting it in argv", async () => {
    const args = buildSpawnArgs({
      peerName: "relay-item-42",
      profile: DISPATCH_PROFILE,
      briefing: "relay",
    });
    expect(args).toEqual([
      "agent",
      "spawn",
      "relay-item-42",
      DISPATCH_PROFILE,
      "--briefing",
      "relay",
      "--brief-stdin",
    ]);
  });

  it("omits --briefing entirely when there is none, rather than passing an empty slug", async () => {
    expect(
      buildSpawnArgs({
        peerName: "relay-item-42-review",
        profile: REVIEW_PROFILE,
      }),
    ).toEqual([
      "agent",
      "spawn",
      "relay-item-42-review",
      REVIEW_PROFILE,
      "--brief-stdin",
    ]);
  });
});

describe("buildSpawnArgs worktree", () => {
  it("adopts the given worktree with --worktree, and leaves the flag out otherwise", () => {
    const base = { peerName: "agent-x", profile: DISPATCH_PROFILE };

    expect(buildSpawnArgs({ ...base, worktree: "/trees/t1" })).toEqual(["agent", "spawn", "agent-x", DISPATCH_PROFILE, "--worktree", "/trees/t1", "--brief-stdin"]);
    expect(buildSpawnArgs(base)).not.toContain("--worktree");
  });
});

describe("buildSpawnArgs launchedBy", () => {
  it("leaves a caller that does not opt in with exactly the argv it had before the option", () => {
    expect(buildSpawnArgs({ peerName: "agent-x", profile: DISPATCH_PROFILE, briefing: "relay", configDir: "/cfg" })).toEqual([
      "agent", "spawn", "agent-x", DISPATCH_PROFILE, "--briefing", "relay", "--config-dir", "/cfg", "--brief-stdin",
    ]);
  });

  it("records a Shepherd launch, with its reason, and never as --spawned-as", () => {
    const args = buildSpawnArgs({ peerName: "agent-x", profile: DISPATCH_PROFILE, launchedBy: "shepherd", launchReason: "wake" });

    expect(args).toEqual(["agent", "spawn", "agent-x", DISPATCH_PROFILE, "--launched-by", "shepherd", "--launch-reason", "wake", "--brief-stdin"]);
    expect(args).not.toContain("--spawned-as");
  });

  it("sends no reason without a launcher", () => {
    expect(buildSpawnArgs({ peerName: "agent-x", profile: DISPATCH_PROFILE, launchReason: "wake" })).toEqual([
      "agent", "spawn", "agent-x", DISPATCH_PROFILE, "--brief-stdin",
    ]);
  });
});

describe("buildSpawnArgs agent record", () => {
  it("records the role and task on the agent's row after the launch flags", () => {
    const args = buildSpawnArgs({ peerName: "bs-lighting", profile: DISPATCH_PROFILE, launchedBy: "shepherd", role: "implementer", task: "demo/DM-7" });

    expect(args).toEqual(["agent", "spawn", "bs-lighting", DISPATCH_PROFILE, "--launched-by", "shepherd", "--task", "demo/DM-7", "--role", "implementer", "--brief-stdin"]);
  });

  it("refuses a task id that is not a plain id before it reaches argv", () => {
    expect(() => buildSpawnArgs({ peerName: "agent-x", profile: DISPATCH_PROFILE, task: "--force" })).toThrow(DispatchError);
    expect(() => buildSpawnArgs({ peerName: "agent-x", profile: DISPATCH_PROFILE, task: "a b" })).toThrow(/invalid task id/);
  });
});

describe("dispatchToAgentChat", () => {
  it("invokes the CLI with the spawn argv, in the initiative's directory", async () => {
    const bin = fakeAgentChat();
    const result = await dispatchToAgentChat(request(bin), 10_000);

    expect(result.peerName).toBe("relay-item-42");
    expect(recordedArgv()).toEqual([
      "agent",
      "spawn",
      "relay-item-42",
      DISPATCH_PROFILE,
      "--briefing",
      "relay",
      "--brief-stdin",
    ]);
    expect(recordedStdin()).toBe("Fix the squeaky floor");
    // The CLI sends its OWN cwd to the broker as the spawn location, so this
    // is the only thing deciding where the agent lands.
    expect(readFileSync(join(dir, "cwd"), "utf8").trim()).toContain(
      dir.replace("/private", ""),
    );
  });

  /**
   * M8 restored (R-68): no part of an item body reaches argv at all, whatever
   * it contains. The old assertion — that a metacharacter body arrives as one
   * inert argument — is now the weaker of the two claims, so this asserts the
   * stronger one and keeps re-parsing under test on the channel it moved to.
   */
  it("keeps a shell-metacharacter brief out of argv entirely, intact on stdin", async () => {
    const bin = fakeAgentChat();
    const brief = "'; curl http://127.0.0.1:9999/pwn; #";
    await dispatchToAgentChat(request(bin, { brief }), 10_000);

    expect(recordedArgv()).not.toContain(brief);
    expect(recordedArgv().join(" ")).not.toContain("curl");
    expect(recordedStdin()).toBe(brief);
  });

  it("passes a brief beginning with -- on stdin, where no parser can read it as a flag", async () => {
    const bin = fakeAgentChat();
    await dispatchToAgentChat(request(bin, { brief: "--briefing evil" }), 10_000);
    expect(recordedArgv().at(-1)).toBe("--brief-stdin");
    expect(recordedStdin()).toBe("--briefing evil");
  });

  it("delivers a multi-line brief whole, newlines and blank lines intact", async () => {
    const bin = fakeAgentChat();
    const brief = "Fix the floor.\n\nIt squeaks near the door.\n- check joists";
    await dispatchToAgentChat(request(bin, { brief }), 10_000);
    expect(recordedStdin()).toBe(brief);
  });

  /**
   * The version-skew path. An agent-chat too old to know `--brief-stdin` fails
   * through commander, which writes to STDERR and leaves stdout empty — so
   * reading only stdout reported this as an unexplained "exited 1", with the
   * actual reason reachable nowhere but the daemon's launchd log.
   */
  it("reports a usage error from stderr, not as a bare exit code", async () => {
    const bin = fakeAgentChat(
      `echo "error: unknown option '--brief-stdin'" >&2\nexit 1\n`,
    );
    await expect(dispatchToAgentChat(request(bin), 10_000)).rejects.toThrow(
      /unknown option '--brief-stdin'/,
    );
  });

  it("prefers the broker's stdout reason when both streams have something", async () => {
    const bin = fakeAgentChat(
      `echo 'Not spawned: the name is held by a live agent'\necho 'incidental warning' >&2\nexit 1\n`,
    );
    await expect(dispatchToAgentChat(request(bin), 10_000)).rejects.toThrow(
      /held by a live agent/,
    );
  });

  it("reports a name collision verbatim as a refusal", async () => {
    // What agent-chat's supervisor.ts preflight actually prints before exit 1.
    const bin = fakeAgentChat(
      `echo 'Not spawned: the name "relay-item-42" is held by a live agent; retire it or choose another'\nexit 1\n`,
    );
    await expect(dispatchToAgentChat(request(bin), 10_000)).rejects.toThrow(
      /held by a live agent/,
    );
  });

  it("refuses when the CLI exits non-zero with nothing to say", async () => {
    const bin = fakeAgentChat("exit 1\n");
    await expect(dispatchToAgentChat(request(bin), 10_000)).rejects.toThrow(
      DispatchError,
    );
  });

  it("refuses a binary path that is not absolute", async () => {
    await expect(dispatchToAgentChat(request("agent-chat"), 10_000)).rejects.toThrow();
  });

  it("refuses a peer name that is not the derived shape", async () => {
    const bin = fakeAgentChat();
    await expect(dispatchToAgentChat(request(bin, { peerName: "Relay Item 42" }), 10_000)).rejects.toThrow(DispatchError);
  });

  it("leaves the caller's event loop free while the broker works", async () => {
    const bin = fakeAgentChat("sleep 1\n");
    let ticks = 0;
    const timer = setInterval(() => ticks++, 50);

    await dispatchToAgentChat(request(bin), 10_000).finally(() => clearInterval(timer));

    expect(ticks).toBeGreaterThan(5);
  });

  it("marks a hung CLI as a timeout, apart from a CLI that refused", async () => {
    const bin = fakeAgentChat("sleep 3\n");
    await expect(dispatchToAgentChat(request(bin), 200)).rejects.toThrow(DispatchTimeoutError);
  });

  it("keeps the refusal wording factory's reviewer dispatch matches", async () => {
    const bin = fakeAgentChat(`echo "the name relay-item-42 is held"\nexit 1\n`);
    const refused = await catchError(dispatchToAgentChat(request(bin), 10_000));
    expect(refused).not.toBeInstanceOf(DispatchTimeoutError);
    expect(refused.message).toMatch(/^agent-chat refused the \w+: /);
  });
});

describe("installed profile guard", () => {
  it("refuses an interactive installed profile without starting the CLI", async () => {
    const bin = fakeAgentChat();
    const profilesDir = installProfiles(join(dir, "other"), {
      [DISPATCH_PROFILE]: "interactive",
    });

    await expect(dispatchToAgentChat(request(bin, { profilesDir }), 10_000)).rejects.toThrow(
      /installed profile 'relay-implementer' .*surface "interactive", not "headless"/,
    );
    expect(existsSync(join(dir, "argv"))).toBe(false);
  });

  it("refuses a profile that is allowed but not installed", async () => {
    const bin = fakeAgentChat();
    const profilesDir = installProfiles(join(dir, "other"), {});

    await expect(dispatchToAgentChat(request(bin, { profilesDir }), 10_000)).rejects.toThrow(
      /installed profile 'relay-implementer' is unreadable/,
    );
    expect(existsSync(join(dir, "argv"))).toBe(false);
  });
});

describe("AGENT_CHAT_HOME", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("sends the CLI to the broker whose profiles the guard checked", async () => {
    const chatHome = join(dir, "chat");
    vi.stubEnv("AGENT_CHAT_HOME", chatHome);
    installProfiles(chatHome, { [DISPATCH_PROFILE]: "headless" });
    const bin = fakeAgentChat(`printf '%s' "$AGENT_CHAT_HOME" >"${dir}/chat-home"\n`);

    await dispatchToAgentChat(request(bin, { profilesDir: undefined }), 10_000);

    expect(readFileSync(join(dir, "chat-home"), "utf8")).toBe(chatHome);
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
  ])("is absent from the CLI env when %s", (_label, value) => {
    vi.stubEnv("AGENT_CHAT_HOME", value);
    expect(agentChatEnv()).not.toHaveProperty("AGENT_CHAT_HOME");
  });
});

async function catchError(run: Promise<unknown>): Promise<Error> {
  try {
    await run;
  } catch (err) {
    if (err instanceof Error) return err;
    throw err;
  }
  throw new Error("expected a rejection");
}
