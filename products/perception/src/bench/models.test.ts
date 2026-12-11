import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { fetchModel, type Extraction, type FetchModelDeps } from "./models.js";
import type { ModelRow } from "./rules.js";

const GIB = 2 ** 30;
const BYTES = new TextEncoder().encode("synthetic model weights");
const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

function fileRow(fields: Partial<ModelRow> = {}): ModelRow {
  return {
    id: "fake-model",
    url: "https://example.org/fake-model.onnx",
    urlChecked: "fixture",
    sha256: sha(BYTES),
    bytes: BYTES.length,
    licence: "MIT",
    licenceSource: "fixture",
    hosts: ["server"],
    file: "fake-model.onnx",
    ...fields,
  };
}

const serve = (bytes: Uint8Array<ArrayBuffer>) => vi.fn<FetchModelDeps["fetch"]>(() => Promise.resolve(new Response(bytes)));

/** Collects the archive bytes and unpacks them as one file inside the archive's top directory. */
function fakeExtract(top: string): FetchModelDeps["extract"] {
  return (_format, into): Extraction => {
    const chunks: Buffer[] = [];
    let finish!: () => void;
    const done = new Promise<void>((resolve) => (finish = resolve));
    const input = new Writable({
      write: (chunk: Buffer, _enc, next) => (chunks.push(chunk), next()),
      final: (next) => {
        mkdirSync(join(into, top), { recursive: true });
        writeFileSync(join(into, top, "model.onnx"), Buffer.concat(chunks));
        finish();
        next();
      },
    });
    return { input, done };
  };
}

function deps(fetch: FetchModelDeps["fetch"], freeBytes = 100 * GIB): FetchModelDeps {
  return { dir: mkdtempSync(join(tmpdir(), "models-")), fetch, freeBytes: () => Promise.resolve(freeBytes), extract: fakeExtract("unused") };
}

describe("bench models fetch", () => {
  it("refuses before any network call when the download would leave 5 GiB free under a 6 GiB floor", async () => {
    const fetch = serve(BYTES);
    const d = deps(fetch, 5 * GIB + BYTES.length);

    await expect(fetchModel(fileRow(), 6, d)).rejects.toThrow(/refusing to fetch fake-model: 5\.0 GiB would be left free/);

    expect(fetch).not.toHaveBeenCalled();
  });

  it("deletes the download when its sha256 is not the pinned one", async () => {
    const d = deps(serve(new TextEncoder().encode("tampered weights")));

    await expect(fetchModel(fileRow(), 6, d)).rejects.toThrow(/is not the pinned/);

    expect(readdirSync(d.dir)).toEqual([]);
  });

  it("writes a download whose sha256 matches under the row's file name", async () => {
    const d = deps(serve(BYTES));

    const outcome = await fetchModel(fileRow(), 6, d);

    expect(outcome).toEqual({ status: "fetched", path: join(d.dir, "fake-model.onnx") });
    expect(readFileSync(outcome.path)).toEqual(Buffer.from(BYTES));
  });

  it("verifies a present file against the pin and skips the download", async () => {
    const fetch = serve(BYTES);
    const d = deps(fetch, 0);
    writeFileSync(join(d.dir, "fake-model.onnx"), BYTES);

    const outcome = await fetchModel(fileRow(), 6, d);

    expect(outcome.status).toBe("verified");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses to keep a present file whose sha256 differs from the pin", async () => {
    const d = deps(serve(BYTES));
    writeFileSync(join(d.dir, "fake-model.onnx"), "other bytes");

    await expect(fetchModel(fileRow(), 6, d)).rejects.toThrow(/delete it to re-fetch/);
  });

  it("unpacks an archive as it streams, keeps no tarball, and checks the archive hash", async () => {
    const archive = { format: "tar.bz2" as const, dir: "fake-archive", unpackedBytes: 100 };
    const row = fileRow({ file: undefined, archive });
    const d = { ...deps(serve(BYTES)), extract: fakeExtract("fake-archive") };

    const outcome = await fetchModel(row, 6, d);
    const again = await fetchModel(row, 6, d);

    expect(readdirSync(d.dir)).toEqual(["fake-archive"]);
    expect(readFileSync(join(outcome.path, "model.onnx"))).toEqual(Buffer.from(BYTES));
    expect(again.status).toBe("verified");
  });

  it("removes everything an archive unpacked when its hash is not the pin", async () => {
    const row = fileRow({ file: undefined, archive: { format: "tar.bz2", dir: "fake-archive", unpackedBytes: 100 }, sha256: "0".repeat(64) });
    const d = { ...deps(serve(BYTES)), extract: fakeExtract("fake-archive") };

    await expect(fetchModel(row, 6, d)).rejects.toThrow(/is not the pinned/);

    expect(existsSync(join(d.dir, "fake-archive"))).toBe(false);
    expect(readdirSync(d.dir)).toEqual([]);
  });
});
