import type { NoiseSource } from "./spec.js";

/** mulberry32: a small seeded PRNG, so the same seed gives the same noise on every host. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Generated noise of `length` samples, at the source's RMS level in dBFS. */
export function renderNoise(source: NoiseSource, length: number, sampleRate: number, seed: number): Float32Array {
  if (source.kind === "silence") return new Float32Array(length);
  const raw = source.kind === "pink" ? pinkNoise(length, seed) : toneBursts(source, length, sampleRate);
  return scaleToRms(raw, 10 ** (source.levelDbfs / 20));
}

// Paul Kellet's economy filter over white noise: within 0.5 dB of 1/f above about 10 Hz.
function pinkNoise(length: number, seed: number): Float32Array {
  const random = seededRandom(seed);
  const out = new Float32Array(length);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < length; i++) {
    const white = random() * 2 - 1;
    b0 = 0.99765 * b0 + white * 0.099046;
    b1 = 0.963 * b1 + white * 0.2965164;
    b2 = 0.57 * b2 + white * 1.0526913;
    out[i] = b0 + b1 + b2 + white * 0.1848;
  }
  return out;
}

const RAMP_S = 0.005;

/** A machine-like hum: a tone with two harmonics, gated into bursts with short ramps so the edges do not click. */
function toneBursts(source: Extract<NoiseSource, { kind: "tone-burst" }>, length: number, sampleRate: number): Float32Array {
  const out = new Float32Array(length);
  const period = (source.periodMs / 1000) * sampleRate;
  const burst = (Math.min(source.burstMs, source.periodMs) / 1000) * sampleRate;
  const ramp = RAMP_S * sampleRate;
  const continuous = source.burstMs >= source.periodMs;
  for (let i = 0; i < length; i++) {
    const phase = i % period;
    const gate = continuous ? 1 : phase >= burst ? 0 : Math.min(1, phase / ramp, (burst - phase) / ramp);
    const w = (2 * Math.PI * source.toneHz * i) / sampleRate;
    out[i] = gate * (Math.sin(w) + 0.5 * Math.sin(2 * w) + 0.25 * Math.sin(3 * w));
  }
  return out;
}

function scaleToRms(samples: Float32Array, target: number): Float32Array {
  let sum = 0;
  for (const s of samples) sum += s * s;
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  if (rms === 0) return samples;
  const gain = target / rms;
  return samples.map((s) => s * gain);
}
