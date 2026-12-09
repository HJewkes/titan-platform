import { addLateFill, classify, DEFAULT_OPTIONS, type Held, type InspectOptions, type Moment, type ProbedMoment, type SampledFrame } from "@titan-design/render-qa";
import { forwardOnly } from "./forward-clock.js";
import type { QaEngine, QaPage } from "./qa-engine.js";
import type { QaGate } from "./gate-profile.js";
import { qaCues, qaSampleMoments, type QaTimeline } from "./qa-timeline.js";

/** One forward walk: each moment is inspected, then probed, before the clock moves on to the next. */
async function sampleFrames(page: QaPage, moments: readonly Moment[], options: InspectOptions, probe: boolean): Promise<{ frames: SampledFrame[]; probed: ProbedMoment[] }> {
  const frames: SampledFrame[] = [];
  const probed: ProbedMoment[] = [];
  for (const moment of moments) {
    const { contentRuns, findings } = await page.inspectAt(moment.t, options);
    frames.push({ beat: moment.beat, local: moment.local, t: moment.t, kind: moment.kind, contentRuns, findings });
    if (probe) probed.push(...(await page.probe([moment])));
  }
  return { frames, probed };
}

export interface CueGateResult {
  held: Held;
  moments: number;
  /** Every moment sampled, in time order. */
  sampled: Moment[];
  /** The DOM probe at each of `sampled`, in the same order; empty unless `probe` was asked for. */
  probed: ProbedMoment[];
}

interface CueGateOptions {
  /** Beats whose stage holds only a lead line, which late-fill must not read as an empty stage. */
  lead?: ReadonlySet<string>;
  /** Beats shown over a supplied plate, which fills the frame where the DOM shows nothing; late-fill skips them. */
  plated?: ReadonlySet<string>;
  /** Where to write an annotated crop of each held error; no crops without it. */
  cropDir?: string;
  /** Adds render-qa's 2 Hz sweep to the cue moments; off by default; the qa stage and render's gates both ask for it. */
  sweep?: boolean;
  /** Probes the DOM at every sampled moment, for the qa stage's page-measured checks. */
  probe?: boolean;
}

/**
 * render-qa's cue-moment gate, shared by the qa stage and render's pre-capture refusal: seeks to every cue moment (and
 * the sweep when asked), holds what persists under the profile's gating kinds, crops each held error and probes the
 * DOM when asked.
 */
export async function cueGate(engine: Pick<QaEngine, "open">, url: string, timeline: QaTimeline, gate: Omit<QaGate, "sha">, opts: CueGateOptions = {}): Promise<CueGateResult> {
  const options: InspectOptions = { ...DEFAULT_OPTIONS, ...gate.inspect };
  const cues = qaCues(timeline);
  const moments = qaSampleMoments(timeline, opts.sweep === true);
  const skipLateFill = new Set([...(opts.lead ?? []), ...(opts.plated ?? [])]);
  const page = forwardOnly(await engine.open(url, options, cues));
  try {
    const { frames, probed } = await sampleFrames(page, moments, options, opts.probe === true);
    addLateFill(frames.filter((frame) => !skipLateFill.has(frame.beat)), cues, new Map(timeline.beats.map((beat) => [beat.id, beat.durationS])));
    const held = classify(frames, { gate: gate.gate });
    if (opts.cropDir !== undefined && held.errors.length > 0) await page.crops(held.errors, opts.cropDir, options);
    return { held, moments: moments.length, sampled: moments, probed };
  } finally {
    await page.close();
  }
}
