/** A half-open sample range `[start, end)`. */
export interface SampleBounds {
  start: number;
  end: number;
}

export interface SpeechBoundsOptions {
  /** Analysis frame length in samples; 320 is 20 ms at 16 kHz. */
  frameSamples?: number;
  /** A frame counts as speech when its RMS is within this many dB of the loudest frame. */
  floorDb?: number;
}

/**
 * The span from the first to the last frame whose energy clears the floor, or undefined
 * for a clip with no energy. The floor is relative to the loudest frame so a quiet voice
 * and a loud one trim the same way.
 */
export function speechBounds(samples: Float32Array, options: SpeechBoundsOptions = {}): SampleBounds | undefined {
  const frame = options.frameSamples ?? 320;
  const floorDb = options.floorDb ?? 40;
  const energies: number[] = [];
  for (let start = 0; start < samples.length; start += frame) {
    energies.push(meanSquare(samples, { start, end: Math.min(start + frame, samples.length) }));
  }
  const loudest = Math.max(0, ...energies);
  if (loudest === 0) return undefined;
  const threshold = loudest * 10 ** (-floorDb / 10);
  const first = energies.findIndex((e) => e >= threshold);
  let last = energies.length - 1;
  while (energies[last]! < threshold) last--;
  return { start: first * frame, end: Math.min((last + 1) * frame, samples.length) };
}

/** Mean of squared samples over a range; the power that SNR compares. */
function meanSquare(samples: Float32Array, bounds: SampleBounds): number {
  let sum = 0;
  for (let i = bounds.start; i < bounds.end; i++) sum += samples[i]! * samples[i]!;
  return bounds.end > bounds.start ? sum / (bounds.end - bounds.start) : 0;
}

export interface MixResult {
  audio: Float32Array;
  /** Gain applied to the noise before summing, chosen to hit the requested SNR. */
  noiseGain: number;
  /** Clipping guard: the whole mix was multiplied by this (1 when no sample exceeded full scale). */
  scale: number;
  /** The speech span the SNR was measured over. */
  bounds: SampleBounds;
}

/** Peak a guarded mix is scaled to, a little under full scale so int16 rounding cannot wrap. */
const MIX_PEAK = 0.99;

/**
 * Adds noise under speech at `snrDb`, measuring both powers only over the speech span so
 * leading and trailing silence does not inflate the noise. The noise is read from
 * `offsetSamples` and loops when shorter than the speech. The clipping guard scales speech
 * and noise together, so the SNR is unchanged.
 */
export function mixAtSnr(speech: Float32Array, noise: Float32Array, snrDb: number, offsetSamples = 0): MixResult {
  const bounds = speechBounds(speech);
  if (!bounds) throw new Error("mixAtSnr: speech has no energy, so SNR is undefined");
  if (noise.length === 0) throw new Error("mixAtSnr: noise is empty");
  const bed = loopedSlice(noise, offsetSamples, speech.length);
  const noisePower = meanSquare(bed, bounds);
  if (noisePower === 0) throw new Error("mixAtSnr: noise is silent over the speech span");
  const noiseGain = Math.sqrt(meanSquare(speech, bounds) / (noisePower * 10 ** (snrDb / 10)));
  const audio = new Float32Array(speech.length);
  let peak = 0;
  for (let i = 0; i < audio.length; i++) {
    audio[i] = speech[i]! + noiseGain * bed[i]!;
    peak = Math.max(peak, Math.abs(audio[i]!));
  }
  const scale = peak > 1 ? MIX_PEAK / peak : 1;
  if (scale !== 1) for (let i = 0; i < audio.length; i++) audio[i] = audio[i]! * scale;
  return { audio, noiseGain, scale, bounds };
}

function loopedSlice(source: Float32Array, offset: number, length: number): Float32Array {
  const out = new Float32Array(length);
  const start = ((offset % source.length) + source.length) % source.length;
  for (let i = 0; i < length; i++) out[i] = source[(start + i) % source.length]!;
  return out;
}

export interface GapPart {
  audio: Float32Array;
  /** Silence after this part, in milliseconds; rounded to whole samples. */
  gapAfterMs?: number;
  /** How the turn ends: the last part defaults to `complete`, every other to `pause`. */
  end?: "complete" | "pause";
}

export interface TurnSpan {
  t0_us: number;
  t1_us: number;
  end: "complete" | "pause";
  /** The exact sample range the label was derived from. */
  samples: SampleBounds;
}

/**
 * Joins parts with silent gaps. Labels come from sample counts, not from any engine's word
 * timings, so each turn boundary is exact to the sample. Each part's span is its whole
 * buffer: trim it with `speechBounds` first if it carries silence of its own.
 */
export function concatWithGaps(parts: readonly GapPart[], sampleRate: number): { audio: Float32Array; turns: TurnSpan[] } {
  const turns: TurnSpan[] = [];
  let cursor = 0;
  for (const [index, part] of parts.entries()) {
    const samples = { start: cursor, end: cursor + part.audio.length };
    const end = part.end ?? (index === parts.length - 1 ? "complete" : "pause");
    turns.push({ t0_us: toMicros(samples.start, sampleRate), t1_us: toMicros(samples.end, sampleRate), end, samples });
    cursor = samples.end + msToSamples(part.gapAfterMs ?? 0, sampleRate);
  }
  const audio = new Float32Array(cursor);
  for (const [index, part] of parts.entries()) audio.set(part.audio, turns[index]!.samples.start);
  return { audio, turns };
}

function msToSamples(ms: number, sampleRate: number): number {
  return Math.round((ms * sampleRate) / 1000);
}

function toMicros(sample: number, sampleRate: number): number {
  return Math.round((sample * 1_000_000) / sampleRate);
}

/** Float PCM to int16, clamped to full scale; the int16 LE stream a capture device would deliver. */
export function toInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]!));
    out[i] = Math.round(clamped * 32767);
  }
  return out;
}

/** int16 PCM back to floats in [-1, 1]. */
export function toFloat(samples: Int16Array): Float32Array {
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = Math.max(-1, samples[i]! / 32767);
  return out;
}
