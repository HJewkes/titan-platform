import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { serveTree } from "./serve-tree.js";

/** Sends `rawPath` on the wire as written; a URL-parsing client could rewrite the escapes. */
function statusOf(origin: string, rawPath: string): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const request = get(origin, { path: rawPath, signal: AbortSignal.timeout(2000) }, (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    request.on("error", reject);
  });
}

describe("serveTree", () => {
  let dir: string;
  let tree: Awaited<ReturnType<typeof serveTree>>;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "serve-tree-"));
    await writeFile(path.join(dir, "page.html"), "<p>synthetic</p>");
    tree = await serveTree(dir);
  });

  afterEach(async () => {
    await tree.close();
    await rm(dir, { recursive: true, force: true });
  });

  it.each(["/100%", "/..%2f..%2fetc/passwd"])("answers %s with 404 and keeps serving", async (bad) => {
    expect(await statusOf(tree.origin, bad)).toBe(404);
    expect(await statusOf(tree.origin, "/page.html")).toBe(200);
  });
});
