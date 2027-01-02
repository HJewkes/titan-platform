import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import oauthUsage from "../fixtures/oauth-usage.json" with { type: "json" };
import { NOW, fakeCredentials } from "../fixtures/fake-tokens.js";
import { makeTempHome, removeTempHome, writeFileWithMode } from "../fixtures/temp-home.js";
import { CREDENTIALS_FILE } from "../node/login.js";
import { USAGE_URL, pollUsage } from "../node/poll.js";
import { refreshIfNeeded, type RefreshOptions } from "../node/refresh.js";
import { usageFilePath } from "../node/usage-file.js";
import { runCli } from "./cli.js";

const uid = process.getuid?.() ?? 0;
const signedOut = fakeCredentials({ accessToken: "", refreshToken: "", expiresAt: 0, loginEnded: "time_limit" });

let home: string;
let stdout: string[];
let stderr: string[];
let calls: string[];

beforeEach(() => {
  home = makeTempHome();
  stdout = [];
  stderr = [];
  calls = [];
});

afterEach(() => removeTempHome(home));

const configDir = (label: string): string => path.join(home, ".claude-profiles", label);

function login(label: string, credentials: unknown): void {
  writeFileWithMode(path.join(configDir(label), CREDENTIALS_FILE), JSON.stringify(credentials), 0o600);
}

async function fetch(url: string): Promise<Response> {
  calls.push(url);
  return new Response(JSON.stringify(oauthUsage), { status: 200 });
}

function poll(env: Record<string, string> = {}): Promise<number> {
  return runCli(["poll", "--write", "--refresh"], {
    env,
    home,
    fetch,
    now: () => NOW,
    uid,
    platform: "linux",
    out: (line) => stdout.push(line),
    err: (line) => stderr.push(line),
  });
}

describe("a signed-out profile", () => {
  it.each([
    ["no account labels", {}],
    ["the signed-out profile listed as an account", { ANTHROPIC_ACCOUNT_LABELS: "agents,personal" }],
  ])("is skipped by poll while the others are written, with %s", async (_case, env) => {
    login("agents", fakeCredentials());
    login("personal", signedOut);

    const code = await poll(env);

    expect({ code, stderr }).toEqual({ code: 0, stderr: [] });
    expect(stdout).toEqual(["agents: five_hour 23%, seven_day 41.5%, seven_day_opus 0% (written)", "personal: logged out, skipped"]);
    expect(fs.existsSync(usageFilePath(configDir("agents")))).toBe(true);
    expect(fs.existsSync(usageFilePath(configDir("personal")))).toBe(false);
    expect(calls).toEqual([USAGE_URL]);
  });

  it("is reported by pollUsage as logged out, without a request", async () => {
    login("personal", signedOut);

    const result = await pollUsage({ label: "personal", configDir: configDir("personal") }, { fetch, now: NOW, uid });

    expect(result).toEqual({ ok: false, failure: "logged-out" });
    expect(calls).toEqual([]);
  });

  it("is skipped by refreshIfNeeded, which files no deposit", async () => {
    login("personal", signedOut);
    const deposits: unknown[] = [];
    const options: RefreshOptions = { fetch, marginMs: 0, now: NOW, uid, onFailure: (deposit) => void deposits.push(deposit) };

    const result = await refreshIfNeeded({ label: "personal", configDir: configDir("personal") }, options);

    expect(result).toEqual({ status: "skipped", reason: "logged-out" });
    expect(deposits).toEqual([]);
    expect(calls).toEqual([]);
  });
});
