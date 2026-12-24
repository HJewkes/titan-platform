export interface AlignOptions {
  /** Lags searched run from `-maxLagSamples` to `+maxLagSamples`. */
  maxLagSamples: number;
  /** Recording samples outside `[from, to)` count as silence. */
  from?: number;
  to?: number;
}

export interface Alignment {
  /** `recording[n + lag]` best matches `reference[n]`; fractional by parabolic interpolation. */
  lag: number;
  /** Normalised correlation at the whole-sample peak, in [-1, 1]. */
  peak: number;
  /** Highest correlation outside the main lobe over the main peak; near 1 means the alignment is ambiguous. */
  secondPeakRatio: number;
}

interface Spectrum {
  re: Float64Array;
  im: Float64Array;
}

function nextPow2(n: number): number {
  let size = 1;
  while (size < n) size *= 2;
  return size;
}

function bitReverse({ re, im }: Spectrum): void {
  for (let i = 1, j = 0; i < re.length; i++) {
    let bit = re.length >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
}

/** In-place iterative radix-2 FFT; `inverse` uses the conjugate twiddles and does not scale. */
function fft(spectrum: Spectrum, inverse: boolean): void {
  const { re, im } = spectrum;
  bitReverse(spectrum);
  for (let size = 2; size <= re.length; size *= 2) {
    const angle = ((inverse ? 2 : -2) * Math.PI) / size;
    for (let k = 0; k < size / 2; k++) {
      const wr = Math.cos(angle * k);
      const wi = Math.sin(angle * k);
      for (let start = 0; start < re.length; start += size) {
        const a = start + k;
        const b = a + size / 2;
        const tr = re[b]! * wr - im[b]! * wi;
        const ti = re[b]! * wi + im[b]! * wr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
      }
    }
  }
}

function spectrumOf(samples: Float32Array, size: number, from = 0, to = samples.length): Spectrum {
  const re = new Float64Array(size);
  for (let i = Math.max(0, from); i < Math.min(to, samples.length); i++) re[i] = samples[i]!;
  const spectrum = { re, im: new Float64Array(size) };
  fft(spectrum, false);
  return spectrum;
}

/** Circular cross-correlation: index `k` holds lag `k`, index `size + k` holds lag `-k`. */
function crossCorrelate(reference: Float32Array, recording: Float32Array, from: number, to: number): Float64Array {
  const size = nextPow2(reference.length + recording.length);
  const rec = spectrumOf(recording, size, from, to);
  const ref = spectrumOf(reference, size);
  for (let i = 0; i < size; i++) {
    const re = rec.re[i]! * ref.re[i]! + rec.im[i]! * ref.im[i]!;
    const im = rec.im[i]! * ref.re[i]! - rec.re[i]! * ref.im[i]!;
    rec.re[i] = re;
    rec.im[i] = im;
  }
  fft(rec, true);
  return rec.re.map((value) => value / size);
}

/** Correlation by lag from `minLag` to `maxLag`, so index `i` is lag `minLag + i`. */
function lagWindow(correlation: Float64Array, minLag: number, maxLag: number): Float64Array {
  const size = correlation.length;
  return Float64Array.from({ length: maxLag - minLag + 1 }, (_, i) => correlation[(minLag + i + size) % size]!);
}

function argMax(values: Float64Array): number {
  let best = 0;
  for (let i = 1; i < values.length; i++) if (values[i]! > values[best]!) best = i;
  return best;
}

function parabolicOffset(values: Float64Array, at: number): number {
  const left = values[at - 1];
  const right = values[at + 1];
  if (left === undefined || right === undefined) return 0;
  const curvature = left - 2 * values[at]! + right;
  return curvature < 0 ? (0.5 * (left - right)) / curvature : 0;
}

/** The largest value outside the main lobe, which ends where the correlation first falls to zero on each side. */
function secondPeak(values: Float64Array, at: number): number {
  let lo = at;
  while (lo > 0 && values[lo - 1]! > 0) lo--;
  let hi = at;
  while (hi < values.length - 1 && values[hi + 1]! > 0) hi++;
  let best = 0;
  values.forEach((value, i) => {
    if ((i < lo || i > hi) && value > best) best = value;
  });
  return best;
}

function energy(samples: Float32Array, from: number, to: number): number {
  let sum = 0;
  for (let i = Math.max(0, from); i < Math.min(to, samples.length); i++) sum += samples[i]! * samples[i]!;
  return sum;
}

/**
 * Finds where `reference` sits in `recording` by FFT cross-correlation (radix-2, zero-padded),
 * refined below one sample by a parabola through the peak and its neighbours.
 */
export function alignLag(reference: Float32Array, recording: Float32Array, options: AlignOptions): Alignment {
  const from = options.from ?? 0;
  const to = options.to ?? recording.length;
  const maxLag = Math.floor(options.maxLagSamples);
  if (maxLag < 0) throw new Error("maxLagSamples must not be negative");
  if (reference.length === 0 || to <= from) throw new Error("alignLag needs a non-empty reference and recording window");
  // Lags beyond either signal's length would read the circular wrap-around, not a real overlap.
  const minLag = -Math.min(maxLag, reference.length - 1);
  const values = lagWindow(crossCorrelate(reference, recording, from, to), minLag, Math.min(maxLag, recording.length - 1));
  const at = argMax(values);
  const whole = minLag + at;
  const scale = Math.sqrt(energy(reference, 0, reference.length) * energy(recording, Math.max(from, whole), Math.min(to, whole + reference.length)));
  const top = values[at]!;
  return {
    lag: whole + parabolicOffset(values, at),
    peak: scale > 0 ? top / scale : 0,
    secondPeakRatio: top > 0 ? secondPeak(values, at) / top : 1,
  };
}

export interface ClockPair {
  /** Host monotonic time, in nanoseconds. */
  host_ns: bigint;
  /** The same instant as a sample index on the scoring clock W. */
  w: number;
}

export interface ClockMap {
  toW(host_ns: bigint): number;
  /** How much faster W runs than its nominal `sampleRate` against the host clock, in parts per million. */
  driftPpm: number;
  /** RMS of the fit's residuals, in microseconds of W. */
  residualUs: number;
}

/** Least-squares affine fit of W sample index against host time, centred on the first pair so bigint ns keep their precision. */
export function clockMap(pairs: readonly ClockPair[], options: { sampleRate: number }): ClockMap {
  const origin = pairs[0]?.host_ns;
  if (origin === undefined || pairs.length < 2) throw new Error("clockMap needs at least two pairs");
  const xs = pairs.map((p) => Number(p.host_ns - origin));
  const meanX = xs.reduce((a, b) => a + b, 0) / xs.length;
  const meanW = pairs.reduce((a, p) => a + p.w, 0) / pairs.length;
  const sxx = xs.reduce((a, x) => a + (x - meanX) ** 2, 0);
  if (sxx === 0) throw new Error("clockMap needs pairs at two or more host times");
  const slope = xs.reduce((a, x, i) => a + (x - meanX) * (pairs[i]!.w - meanW), 0) / sxx;
  const toW = (host_ns: bigint) => meanW + slope * (Number(host_ns - origin) - meanX);
  const squares = pairs.reduce((a, p) => a + (p.w - toW(p.host_ns)) ** 2, 0);
  return {
    toW,
    driftPpm: (slope / (options.sampleRate / 1e9) - 1) * 1e6,
    residualUs: (Math.sqrt(squares / pairs.length) / options.sampleRate) * 1e6,
  };
}
