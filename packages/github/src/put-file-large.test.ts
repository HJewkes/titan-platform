import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { rateBudget } from "./budget.js";
import type { GhExec } from "./exec.js";
import { ghCliWire } from "./gh-cli.js";
import { githubPort, type GitHubPort } from "./port.js";
import { GitHubConflictError } from "./put-file.js";

const REPO = "octo/demo";
const PATH = "pnpm-lock.yaml";
const LARGE = "é: synthetic\n".repeat(100_000);
const blobId = (text: string) => createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest("hex");

/** A `gh api` whose branch holds `current` over 1 MB, so the contents answer inlines nothing; records each PUT body. */
function stubGh(current: string): { port: GitHubPort; puts: { sha?: string; content: string }[] } {
  const puts: { sha?: string; content: string }[] = [];
  const entry = { type: "file", path: PATH, sha: blobId(current), size: Buffer.byteLength(current), encoding: "none", content: "" };
  const exec: GhExec = async (args, input) => {
    if (args.includes("PUT")) puts.push(JSON.parse(input ?? "{}"));
    const answer = args.includes("PUT") ? { content: { sha: "f".repeat(40) } } : entry;
    return { code: 0, stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(answer)}`, stderr: "" };
  };
  return { port: githubPort(ghCliWire(exec, { budget: rateBudget() })), puts };
}

const request = (content: string, expectedBlobSha: string | null) => ({ path: PATH, branch: "topic", message: "m", content, expectedBlobSha });

describe("putFile over a file the contents API does not inline", () => {
  it("sends the PUT when the current blob is the expected one", async () => {
    const { port, puts } = stubGh(LARGE);

    const written = await port.putFile(REPO, request(`${LARGE}more\n`, blobId(LARGE)));

    expect(written).toEqual({ done: true, blobSha: "f".repeat(40) });
    expect(puts.map((put) => put.sha)).toEqual([blobId(LARGE)]);
    expect(Buffer.from(puts[0]!.content, "base64").toString("utf8") === `${LARGE}more\n`).toBe(true);
  });

  it("skips identical content without a PUT", async () => {
    const { port, puts } = stubGh(LARGE);

    const written = await port.putFile(REPO, request(LARGE, blobId(LARGE)));

    expect(written).toEqual({ done: false, blobSha: blobId(LARGE), skipped: "unchanged" });
    expect(puts).toEqual([]);
  });

  it.each([
    ["moved", "a".repeat(40)],
    ["expected absent", null],
  ])("refuses a blob that %s, without a PUT", async (_case, expected) => {
    const { port, puts } = stubGh(LARGE);

    await expect(port.putFile(REPO, request("new\n", expected))).rejects.toBeInstanceOf(GitHubConflictError);
    expect(puts).toEqual([]);
  });
});
