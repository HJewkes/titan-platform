import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runPlateCuesCli } from "./plate-cues-cli.js";

const board = {
  video_type: "sample-type",
  title: "A synthetic board",
  beats: [{ id: "beat-01", type: "hook", duration_s: 4, spoken: "Builds fail on a cold cache.", slots: { line: "Builds fail cold" }, cues: ["fail"] }],
};
const words = { beats: [{ id: "beat-01", durationS: 4.5, words: [{ word: "Builds", start: 0.1 }, { word: "fail", start: 0.4 }] }] };

const dirs: string[] = [];
function fixture(): { dir: string; beats: string; audio: string; out: string } {
  const dir = mkdtempSync(join(tmpdir(), "plate-cues-cli-"));
  dirs.push(dir);
  writeFileSync(join(dir, "beats.json"), JSON.stringify(board));
  writeFileSync(join(dir, "words.json"), JSON.stringify(words));
  return { dir, beats: join(dir, "beats.json"), audio: dir, out: join(dir, "cues.json") };
}
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const run = async (argv: string[], durationS?: (file: string) => Promise<number>) => {
  const err: string[] = [];
  const code = await runPlateCuesCli(argv, { out: () => undefined, err: (text) => err.push(text), ...(durationS ? { durationS } : {}) });
  return { code, err: err.join("") };
};

describe("runPlateCuesCli", () => {
  it("exits 0 and writes the cues file", async () => {
    const f = fixture();

    const { code } = await run(["plate-cues", f.beats, "--audio", f.audio, "--out", f.out]);

    expect(code).toBe(0);
    expect(JSON.parse(readFileSync(f.out, "utf8")).beats[0].cues.fail).toBeCloseTo(0.4, 9);
  });

  it("exits 0 for a log on its cues and 1 for drift", async () => {
    const f = fixture();
    const log = join(f.dir, "log.json");
    writeFileSync(log, JSON.stringify([{ beat: "beat-01", cue: "fail", atS: 0.4 }]));
    const ok = await run(["plate-cues", f.beats, "--audio", f.audio, "--out", f.out, "--check", log]);
    writeFileSync(log, JSON.stringify([{ beat: "beat-01", cue: "fail", atS: 0.9 }]));

    const drift = await run(["plate-cues", f.beats, "--audio", f.audio, "--out", f.out, "--check", log]);

    expect(ok.code).toBe(0);
    expect(drift.code).toBe(1);
    expect(drift.err).toContain("beat-01");
  });

  it("exits 1 when the audio bundle is missing", async () => {
    const f = fixture();

    const { code } = await run(["plate-cues", f.beats, "--out", f.out]);

    expect(code).toBe(1);
  });

  it("exits 1 naming the beat when a --plate-beats plate is shorter than its beat, and 0 when it is long enough", async () => {
    // Arrange
    const f = fixture();
    const map = join(f.dir, "plates.json");
    writeFileSync(map, JSON.stringify({ "beat-01": "short.mp4" }));
    const lengths: Record<string, number> = { [join(f.dir, "short.mp4")]: 2 };
    const probe = async (file: string) => lengths[file] ?? Number.NaN;
    const argv = ["plate-cues", f.beats, "--audio", f.audio, "--out", f.out, "--plate-beats", map];

    // Act
    const short = await run(argv, probe);
    lengths[join(f.dir, "short.mp4")] = 4.5;
    const enough = await run(argv, probe);

    // Assert
    expect(short.code).toBe(1);
    expect(short.err).toContain("beat-01: plate ends at 2 s, before the beat ends at 4.5 s");
    expect(enough.code).toBe(0);
  });

  it("probes a --plate video and holds it to the video's end", async () => {
    // Arrange
    const f = fixture();
    const probed: string[] = [];
    const probe = async (file: string) => {
      probed.push(file);
      return 1;
    };

    // Act
    const { code, err } = await run(["plate-cues", f.beats, "--audio", f.audio, "--out", f.out, "--plate", join(f.dir, "whole.mp4")], probe);

    // Assert
    expect(probed).toEqual([join(f.dir, "whole.mp4")]);
    expect(code).toBe(1);
    expect(err).toContain("beat-01: plate ends at 1 s, before the beat ends at 4.5 s");
  });

  it("exits 2 on usage errors", async () => {
    const f = fixture();

    const { code } = await run(["plate-cues", f.beats, "--audio", f.audio]);

    expect(code).toBe(2);
  });
});
