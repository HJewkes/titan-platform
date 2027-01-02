import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execGh, loggedGhRun, nameGhCaller, startGhRun, withGhCaller, type GhCallLine } from "./exec.js";
import { fakeFetch, type FakeAnswer } from "./fetch-fake.test-helpers.js";
import { octokitClient } from "./octokit-client.js";
import { octokitRest } from "./octokit-rest.js";

const RATE = { "x-ratelimit-remaining": "4990", "x-ratelimit-resource": "core", "x-ratelimit-used": "10", "x-ratelimit-reset": "1800000000" };
let root: string;
let clients = 0;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gh-call-log-"));
  vi.stubEnv("XDG_STATE_HOME", join(root, "state"));
  vi.stubEnv("AGENT_CHAT_NAME", "");
  // A plain gh first, so a run inside an agent, whose PATH starts with the shim, still logs.
  installGh("{}");
  nameGhCaller("tool");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function lines(): GhCallLine[] {
  const dir = join(root, "state", "gh-calls");
  if (!existsSync(dir)) return [];
  const parse = (line: string): GhCallLine => JSON.parse(line);
  return readdirSync(dir).flatMap((name) => readFileSync(join(dir, name), "utf8").trim().split("\n").map(parse));
}

function restWith(answer: (index: number) => FakeAnswer) {
  const fake = fakeFetch((_call, index) => answer(index));
  return octokitRest(octokitClient({ fetch: fake.fetch, token: async () => "ghp_synthetic_log_token_00000000000", throttleId: `log-${++clients}` }));
}

/** Puts a `gh` that prints `stdout` first on PATH, in `name` under the test's own directory. */
function installGh(stdout: string, name = "bin"): void {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const staging = join(root, "gh.staging");
  writeFileSync(staging, `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(stdout)});\n`);
  chmodSync(staging, 0o755);
  execFileSync("cp", ["-p", staging, join(dir, "gh")]);
  vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
}

describe("the gh-calls log of an Octokit client", () => {
  it("writes one line per request with the caller, route and rate headers, and never the token", async () => {
    const rest = restWith(() => ({ status: 200, body: { number: 7 }, headers: RATE }));

    await withGhCaller("deploy pacer", () => rest.get("repos/octo/demo/pulls/7", { page: "2" }));

    expect(lines()).toMatchObject([{ v: 1, caller: "deploy pacer", api: "rest", method: "GET", route: "repos/{o}/{r}/pulls/{n}", status: 200, remaining: 4990, resource: "core", used: 10, reset: 1800000000 }]);
    expect(JSON.stringify(lines())).not.toContain("ghp_");
  });

  it("writes a line for each page, and marks a 304 as costing no quota", async () => {
    const next = { ...RATE, etag: '"a"', link: '<https://api.github.com/repos/octo/demo/pulls?page=2>; rel="next"' };
    const rest = restWith((index) => (index === 0 ? { status: 200, body: [1], headers: next } : index === 1 ? { status: 200, body: [2], headers: { etag: '"b"' } } : { status: 304 }));

    await rest.pages<number[], number>("repos/octo/demo/pulls", {}, (page) => page);
    await rest.pages<number[], number>("repos/octo/demo/pulls", {}, (page) => page);

    expect(lines().map(({ status, requests }) => [status, requests])).toEqual([[200, undefined], [200, undefined], [304, 0], [304, 0]]);
  });

  it("keeps each caller's name when they share one client", async () => {
    const rest = restWith(() => ({ status: 200, body: {}, headers: RATE }));

    await Promise.all(["one", "two", "three"].map((name, n) => withGhCaller(name, () => rest.get(`repos/octo/demo/pulls/${n}`))));

    expect(lines().map(({ caller }) => caller).sort()).toEqual(["one", "three", "two"]);
  });

  it("answers the call when the log cannot be written", async () => {
    writeFileSync(join(root, "state"), "a file where the state directory should be");
    const rest = restWith(() => ({ status: 200, body: { number: 7 } }));

    expect(await rest.get("repos/octo/demo/pulls/7")).toEqual({ number: 7 });
  });
});

describe("the gh-calls log of a gh process", () => {
  it("logs execGh with the status and headers that `-i` prints, under the process's name", async () => {
    installGh("HTTP/2.0 200 OK\r\nX-Ratelimit-Remaining: 12\r\nX-Ratelimit-Resource: core\r\n\r\n{}");

    await execGh(["api", "-i", "-H", "Accept: x", "repos/octo/demo/pulls/7/files?per_page=100"]);

    expect(lines()).toMatchObject([{ caller: "tool", method: "GET", route: "repos/{o}/{r}/pulls/{n}/files", status: 200, remaining: 12, resource: "core" }]);
  });

  it("counts the pages of a paginated read when the headers show them, and says unknown when they do not", () => {
    const page = "HTTP/2.0 200 OK\r\nEtag: a\r\n\r\n[]\n";

    startGhRun(["api", "-i", "--paginate", "repos/octo/demo/pulls"])({ code: 0, stdout: page.repeat(3) });
    startGhRun(["api", "--paginate", "repos/octo/demo/pulls"])({ code: 0, stdout: "[]" });
    startGhRun(["run", "list"])({ code: 0 });

    expect(lines().map(({ route, requests }) => [route, requests])).toEqual([["repos/{o}/{r}/pulls", 3], ["repos/{o}/{r}/pulls", null], ["run list", null]]);
  });

  it("leaves the line to the gh shim when the shim is first on PATH", async () => {
    installGh("{}", join("gh-shim", "abc"));

    await execGh(["api", "repos/octo/demo"]);

    expect(lines()).toEqual([]);
  });

  it("logs a failed spawn with the HTTP status in its stderr and rethrows the same error", async () => {
    const refused = Object.assign(new Error("failed"), { stderr: "gh: Forbidden (HTTP 403)" });

    expect(await loggedGhRun(["api", "repos/octo/demo"], () => Promise.reject(refused)).catch((error: unknown) => error)).toBe(refused);
    expect(lines().map(({ status }) => status)).toEqual([403]);
  });

  it("writes nothing for a command that never reaches GitHub", () => {
    startGhRun(["auth", "token"])({ code: 0 });

    expect(lines()).toEqual([]);
  });

  it("prunes day files past the seventh on a day's first write", () => {
    const dir = join(root, "state", "gh-calls");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "2020-01-01.jsonl"), "{}\n");

    startGhRun(["api", "user"])({ code: 0 });

    expect(readdirSync(dir)).not.toContain("2020-01-01.jsonl");
  });
});
