import { describe, expect, it } from "vitest";
import { concatWithGaps, mixAtSnr, speechBounds, toFloat, toInt16 } from "./dsp.js";

const RATE = 16_000;

function sine(samples: number, amplitude: number, hz = 440): Float32Array {
  return Float32Array.from({ length: samples }, (_, i) => amplitude * Math.sin((2 * Math.PI * hz * i) / RATE));
}

/** Deterministic white noise in [-1, 1] from a small LCG, so the test needs no fixture. */
function whiteNoise(samples: number, seed = 1): Float32Array {
  let state = seed;
  return Float32Array.from({ length: samples }, () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 0x8000_0000 - 1;
  });
}

function padded(core: Float32Array, lead: number, tail: number): Float32Array {
  const out = new Float32Array(lead + core.length + tail);
  out.set(core, lead);
  return out;
}

function power(samples: Float32Array, start: number, end: number): number {
  let sum = 0;
  for (let i = start; i < end; i++) sum += samples[i]! * samples[i]!;
  return sum / (end - start);
}

describe("mixAtSnr", () => {
  it("hits +5 dB over the speech span even when the clip is mostly silent padding", () => {
    const speech = padded(sine(RATE, 0.3), RATE, 2 * RATE);
    const span = { start: RATE, end: 2 * RATE };

    const { audio, scale } = mixAtSnr(speech, whiteNoise(4 * RATE), 5);

    const noiseOnly = audio.map((v, i) => v - scale * speech[i]!);
    const scaledSpeech = speech.map((v) => v * scale);
    const measured = 10 * Math.log10(power(scaledSpeech, span.start, span.end) / power(noiseOnly, span.start, span.end));
    expect(measured).toBeGreaterThan(4.9);
    expect(measured).toBeLessThan(5.1);
  });

  it("scales a mix that would clip and records the scale without moving the SNR", () => {
    const speech = sine(RATE, 0.95);

    const { audio, scale, noiseGain } = mixAtSnr(speech, whiteNoise(RATE), 0);

    expect(scale).toBeLessThan(1);
    expect(Math.max(...audio.map(Math.abs))).toBeCloseTo(0.99, 5);
    const noiseOnly = audio.map((v, i) => v - scale * speech[i]!);
    const expectedNoise = whiteNoise(RATE).map((v) => v * noiseGain * scale);
    expect(power(noiseOnly, 0, RATE)).toBeCloseTo(power(expectedNoise, 0, RATE), 8);
  });

  it("leaves a quiet mix unscaled", () => {
    expect(mixAtSnr(sine(RATE, 0.1), whiteNoise(RATE), 10).scale).toBe(1);
  });

  it("loops a short noise bed from the given offset", () => {
    const noise = whiteNoise(1000);

    const a = mixAtSnr(sine(3000, 0.2), noise, 0, 250);
    const b = mixAtSnr(sine(3000, 0.2), noise, 0, 1250);

    expect(Array.from(a.audio)).toEqual(Array.from(b.audio));
  });

  it("refuses silent speech, because SNR has no meaning there", () => {
    expect(() => mixAtSnr(new Float32Array(RATE), whiteNoise(RATE), 5)).toThrow(/no energy/);
  });
});

describe("speechBounds", () => {
  it("finds the voiced span inside silence to the 20 ms frame", () => {
    const clip = padded(sine(8000, 0.3), 3200, 6400);

    expect(speechBounds(clip)).toEqual({ start: 3200, end: 11_200 });
  });

  it("returns undefined for digital silence", () => {
    expect(speechBounds(new Float32Array(RATE))).toBeUndefined();
  });
});

describe("concatWithGaps", () => {
  it("labels turn boundaries at the exact sample counts of 300 and 900 ms gaps", () => {
    const parts = [
      { audio: sine(8000, 0.3), gapAfterMs: 300 },
      { audio: sine(12_000, 0.3), gapAfterMs: 900 },
      { audio: sine(4000, 0.3) },
    ];

    const { audio, turns } = concatWithGaps(parts, RATE);

    expect(turns.map((t) => t.samples)).toEqual([
      { start: 0, end: 8000 },
      { start: 12_800, end: 24_800 },
      { start: 39_200, end: 43_200 },
    ]);
    expect(turns.map((t) => [t.t0_us, t.t1_us, t.end])).toEqual([
      [0, 500_000, "pause"],
      [800_000, 1_550_000, "pause"],
      [2_450_000, 2_700_000, "complete"],
    ]);
    expect(audio.length).toBe(43_200);
    expect(audio.slice(8000, 12_800).every((v) => v === 0)).toBe(true);
  });

  it("keeps an explicit end kind and appends a trailing gap after the last part", () => {
    const { audio, turns } = concatWithGaps([{ audio: sine(160, 0.3), gapAfterMs: 10, end: "pause" }], RATE);

    expect(turns[0]!.end).toBe("pause");
    expect(audio.length).toBe(320);
  });
});

describe("toInt16 and toFloat", () => {
  it("clamps out-of-range floats to int16 full scale", () => {
    expect(Array.from(toInt16(Float32Array.from([1.5, -1.5, 0, 0.5])))).toEqual([32767, -32767, 0, 16384]);
  });

  it("round-trips within one int16 step", () => {
    const input = sine(1000, 0.8);

    const back = toFloat(toInt16(input));

    for (let i = 0; i < input.length; i++) expect(Math.abs(back[i]! - input[i]!)).toBeLessThanOrEqual(1 / 32767);
  });
});
