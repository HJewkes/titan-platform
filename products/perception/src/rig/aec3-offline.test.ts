import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeWav, encodeWav } from "@titan-design/speech-tts";
import { describe, expect, it } from "vitest";
import { runCli } from "../cli.js";
import { tempRoot } from "../corpus/fixtures.test-helpers.js";
import type { Aec3Engine } from "./aec3.js";
import { TAKE_AEC3, TAKE_MIC, TAKE_REFERENCE } from "./aec3-offline.js";

// A canceller that knows the room exactly: the mic minus the last reference period it analysed.
function subtractingFactory(): () => Promise<Aec3Engine> {
  let last = new Float32Array(0);
  return () =>
    Promise.resolve({
      analyze: ([data]) => (last = data!.slice()),
      processSize: ([data]) => data!.length,
      process: ([out], [data]) => out!.set(data!.map((v, i) => v - (last[i] ?? 0))),
      free: () => undefined,
    });
}

const tone = (length: number, step: number): Float32Array => Float32Array.from({ length }, (_, i) => 0.25 * Math.sin(i * step));

function writeTake(sampleRate: number, mic: Float32Array, reference: Float32Array): string {
  const dir = tempRoot();
  writeFileSync(join(dir, TAKE_MIC), encodeWav({ samples: mic, sampleRate }));
  writeFileSync(join(dir, TAKE_REFERENCE), encodeWav({ samples: reference, sampleRate }));
  return dir;
}

async function rig(argv: string[]): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const write = (line: string): number => lines.push(line);
  const code = await runCli(["rig", ...argv], write, write, undefined, undefined, undefined, { write, aec3Factory: subtractingFactory() });
  return { code, lines };
}

describe("titan-perception rig aec3-offline", () => {
  it("pairs each mic period with the reference period of the same instant and writes the cleaned take beside them", async () => {
    const reference = tone(4_800, 0.05);
    const near = tone(4_800, 0.3).map((v) => v / 4);
    const dir = writeTake(48_000, reference.map((v, i) => v + near[i]!), reference);

    const { code, lines } = await rig(["aec3-offline", "--take", dir]);

    const cleaned = decodeWav(readFileSync(join(dir, TAKE_AEC3)));
    expect(code).toBe(0);
    expect(cleaned.sampleRate).toBe(48_000);
    expect(Math.max(...cleaned.samples.map((v, i) => Math.abs(v - near[i]!)))).toBeLessThan(1e-3);
    expect(lines[0]).toMatch(/: 10 frames, .* 0 underflows$/);
  });

  it("refuses a take recorded at a rate AEC3 is not run at", async () => {
    const dir = writeTake(16_000, tone(1_600, 0.1), tone(1_600, 0.1));

    const { code, lines } = await rig(["aec3-offline", "--take", dir]);

    expect(code).toBe(1);
    expect(lines).toContain(`${TAKE_MIC}: AEC3 runs at 48000 Hz, not 16000`);
  });
});
