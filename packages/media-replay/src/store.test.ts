import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clipPath, sha256File, verifyClip } from "./store.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "media-replay-store-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const BLOB = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 31) % 256));
const SHA = createHash("sha256").update(BLOB).digest("hex");

async function putBlob(bytes: Buffer): Promise<string> {
  const path = clipPath(root, SHA, "wav");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
  return path;
}

describe("clipPath", () => {
  it("shards blobs by the first two hex characters of the hash", () => {
    expect(clipPath("/corpus", SHA, "wav")).toBe(join("/corpus", "blobs", "sha256", SHA.slice(0, 2), `${SHA}.wav`));
  });

  it("rejects a hash or extension that could escape the store", () => {
    expect(() => clipPath(root, "../etc", "wav")).toThrow(/sha256/);
    expect(() => clipPath(root, SHA, "../wav")).toThrow(/extension/);
  });
});

describe("verifyClip", () => {
  it("passes a blob whose size and hash match", async () => {
    const path = await putBlob(BLOB);

    expect(await verifyClip(root, { sha256: SHA, bytes: BLOB.length, ext: "wav" })).toEqual({ ok: true, path });
    expect(await sha256File(path)).toBe(SHA);
  });

  it("fails a blob of the right size with one flipped byte", async () => {
    const corrupt = Buffer.from(BLOB);
    corrupt[2000] = corrupt[2000]! ^ 0xff;
    await putBlob(corrupt);

    const result = await verifyClip(root, { sha256: SHA, bytes: BLOB.length, ext: "wav" });

    expect(result).toMatchObject({ ok: false, reason: "hash" });
  });

  it("fails on size before hashing a truncated blob", async () => {
    await putBlob(BLOB.subarray(0, 100));

    const result = await verifyClip(root, { sha256: SHA, bytes: BLOB.length, ext: "wav" });

    expect(result).toMatchObject({ ok: false, reason: "size" });
  });

  it("reports a missing blob rather than throwing", async () => {
    const result = await verifyClip(root, { sha256: SHA, bytes: BLOB.length, ext: "wav" });

    expect(result).toMatchObject({ ok: false, reason: "missing" });
  });
});
