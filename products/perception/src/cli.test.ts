import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "./cli.js";
import { fakeFfmpeg, fakeSpeech, tempRoot, testSpec } from "./corpus/fixtures.test-helpers.js";
import { EXIT_VERIFY } from "./corpus/cli.js";
import { readManifest, writeManifest } from "./corpus/manifest.js";
import { corpusRoot } from "./paths.js";

function writeSpecDir(): string {
  const dir = join(tempRoot(), "spec");
  mkdirSync(dir);
  for (const [name, value] of Object.entries(testSpec())) writeFileSync(join(dir, `${name}.json`), JSON.stringify(value));
  return dir;
}

describe("titan-perception corpus", () => {
  it("builds the gen-quiet set into the corpus root and verifies it, then fails verify on a missing root", async () => {
    const root = tempRoot();
    const manifest = join(tempRoot(), "manifest.json");
    const lines: string[] = [];
    const deps = { write: (line: string) => lines.push(line), run: fakeFfmpeg, speechSteps: () => Promise.resolve(fakeSpeech()), env: { PERCEPTION_CORPUS_DIR: root } };

    const built = await runCli(["corpus", "build", "--set", "gen-quiet", "--spec", writeSpecDir(), "--manifest", manifest], deps.write, deps.write, deps);
    const verified = await runCli(["corpus", "verify", "--set", "gen-quiet", "--manifest", manifest], deps.write, deps.write, deps);
    const missing = await runCli(["corpus", "verify", "--set", "gen-quiet", "--manifest", manifest, "--root", tempRoot()], deps.write, deps.write, deps);

    expect([built, verified, missing]).toEqual([0, 0, EXIT_VERIFY]);
    expect(lines).toContain("new gen-quiet/silence");
    expect(lines).toContain("PASS gen-quiet 1/1 clips");
    expect(lines).toContain("FAIL gen-quiet 0/1 clips: 1 missing");
  });

  it("fails verify when the manifest file does not exist", async () => {
    const errors: string[] = [];
    const deps = { write: () => undefined, run: fakeFfmpeg, speechSteps: () => Promise.resolve(fakeSpeech()), env: {} };

    const code = await runCli(["corpus", "verify", "--manifest", join(tempRoot(), "typo.json"), "--root", tempRoot()], () => undefined, (e) => errors.push(e), deps);

    expect(code).toBe(1);
    expect(errors[0]).toMatch(/no manifest at .*typo\.json/);
  });

  it("fails verify for a requested set the manifest has no rows for", async () => {
    const root = tempRoot();
    const manifest = join(tempRoot(), "manifest.json");
    const lines: string[] = [];
    const deps = { write: (line: string) => lines.push(line), run: fakeFfmpeg, speechSteps: () => Promise.resolve(fakeSpeech()), env: { PERCEPTION_CORPUS_DIR: root } };
    await runCli(["corpus", "build", "--set", "gen-quiet", "--spec", writeSpecDir(), "--manifest", manifest], deps.write, deps.write, deps);

    const code = await runCli(["corpus", "verify", "--set", "gen-video", "--manifest", manifest], deps.write, deps.write, deps);

    expect(code).toBe(EXIT_VERIFY);
    expect(lines).toContain("FAIL gen-video 0/0 clips: the manifest has no rows for this set");
  });

  it("verifies an imported set by name when the manifest holds it, and still refuses a name it holds nowhere", async () => {
    const root = tempRoot();
    const manifest = join(tempRoot(), "manifest.json");
    const lines: string[] = [];
    const errors: string[] = [];
    const deps = { write: (line: string) => lines.push(line), run: fakeFfmpeg, speechSteps: () => Promise.resolve(fakeSpeech()), env: { PERCEPTION_CORPUS_DIR: root } };
    await runCli(["corpus", "build", "--set", "gen-quiet", "--spec", writeSpecDir(), "--manifest", manifest], deps.write, deps.write, deps);
    const built = readManifest(manifest);
    writeManifest(manifest, { ...built, clips: built.clips.map((clip) => ({ ...clip, id: "ls-x/0001", set: "ls-x" })) });

    const imported = await runCli(["corpus", "verify", "--set", "ls-x", "--manifest", manifest], deps.write, deps.write, deps);
    const unknown = await runCli(["corpus", "verify", "--set", "ls-typo", "--manifest", manifest], deps.write, (e) => errors.push(e), deps);

    expect([imported, unknown]).toEqual([0, 1]);
    expect(lines).toContain("PASS ls-x 1/1 clips");
    expect(errors[0]).toMatch(/unknown set ls-typo/);
  });

  it("refuses push without a remote from the flag or the environment", async () => {
    const errors: string[] = [];
    const deps = { write: () => undefined, run: fakeFfmpeg, speechSteps: () => Promise.resolve(fakeSpeech()), env: {} };

    const code = await runCli(["corpus", "push", "--manifest", join(tempRoot(), "none.json"), "--root", tempRoot()], () => undefined, (e) => errors.push(e), deps);

    expect(code).toBe(1);
    expect(errors[0]).toMatch(/PERCEPTION_CORPUS_REMOTE/);
  });
});

describe("corpusRoot", () => {
  it("prefers PERCEPTION_CORPUS_DIR, else the per-user cache", () => {
    expect(corpusRoot({ env: { PERCEPTION_CORPUS_DIR: "/srv/corpus" } })).toBe("/srv/corpus");
    expect(corpusRoot({ env: {}, home: "/h", platform: "darwin" })).toBe("/h/Library/Caches/perception/corpus");
  });
});
