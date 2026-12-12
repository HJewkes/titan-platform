import type { Labels, ReplayEvent } from "@titan-design/media-replay";
import { SpeechSegmenter, VAD_FRAME_SAMPLES, type SegmenterOpts } from "@titan-design/speech-vad";

type TurnLabel = NonNullable<Labels["turns"]>[number];

/** What the pipelines' own segmenter made of a clip's logged probabilities. */
interface SegmentVadScore {
  /** Segments that reached the segmenter's minimum speech and were handed on. */
  kept: number;
  /** Kept segments whose onset chunk lies outside every turn span. */
  falseOnsets: number;
  turns: number;
  /** Turns some chunk of a kept segment falls inside. */
  turnsHit: number;
  speechFrames: number;
  /** Speech chunks inside a kept segment. */
  coveredSpeechFrames: number;
}

interface ChunkSpan {
  first: number;
  last: number;
}

/** A silent 512-sample chunk: the segmenter times frames by byte length and never reads the samples. */
const CHUNK_PCM = Buffer.alloc(VAD_FRAME_SAMPLES * 2);

/**
 * Replays the segmenter the pipelines run over one clip's chunk probabilities and returns the kept segments
 * as chunk index spans. Pre-roll is dropped so a kept buffer starts at its onset chunk; the clip end
 * flushes an open segment, as a stopped listener does.
 */
function keptSegments(probabilities: readonly number[], options: SegmenterOpts): ChunkSpan[] {
  const segmenter = new SpeechSegmenter({ ...options, preRollMs: 0 });
  const chunks = (pcm: Buffer) => pcm.length / CHUNK_PCM.length;
  const kept: ChunkSpan[] = [];
  let onset = 0;
  probabilities.forEach((p, i) => {
    if (!segmenter.speaking) onset = i;
    const closed = segmenter.push(p, CHUNK_PCM);
    if (closed) kept.push({ first: onset, last: onset + chunks(closed) - 1 });
  });
  const open = segmenter.flush();
  if (open) kept.push({ first: onset, last: onset + chunks(open) - 1 });
  return kept;
}

function vadPoints(events: readonly ReplayEvent[]): { t_us: number; p: number }[] {
  return events.flatMap((e) => {
    const p = e.attrs?.p;
    return e.kind === "vad" && typeof p === "number" ? [{ t_us: e.clip_t_us, p }] : [];
  });
}

const inTurn = (t_us: number, turn: TurnLabel): boolean => t_us >= turn.t0_us && t_us < turn.t1_us;

/** Scores kept segments against turn spans in clip time; `undefined` when no `vad` event carries a probability. */
export function segmentVadScore(turns: readonly TurnLabel[], events: readonly ReplayEvent[], options: SegmenterOpts): SegmentVadScore | undefined {
  const points = vadPoints(events);
  if (points.length === 0) return undefined;
  const segments = keptSegments(points.map((point) => point.p), options);
  const covered = new Array<boolean>(points.length).fill(false);
  for (const { first, last } of segments) covered.fill(true, first, last + 1);
  const inSpeech = (t_us: number) => turns.some((turn) => inTurn(t_us, turn));
  const speech = points.flatMap((point, i) => (inSpeech(point.t_us) ? [i] : []));
  return {
    kept: segments.length,
    falseOnsets: segments.filter(({ first }) => !inSpeech(points[first]!.t_us)).length,
    turns: turns.length,
    turnsHit: turns.filter((turn) => points.some((point, i) => covered[i] && inTurn(point.t_us, turn))).length,
    speechFrames: speech.length,
    coveredSpeechFrames: speech.filter((i) => covered[i]).length,
  };
}

export interface PooledSegments extends SegmentVadScore {
  /** Over the per-frame score's non-speech hours, so the two onset rates share a denominator. */
  falseOnsetsPerHour: number | undefined;
  /** Turns hit over turns. */
  recall: number | undefined;
  /** Covered speech chunks over speech chunks. */
  frameCoverage: number | undefined;
}

const ratio = (n: number, d: number): number | undefined => (d === 0 ? undefined : n / d);

export function poolSegments(scores: readonly SegmentVadScore[], nonSpeechHours: number): PooledSegments | undefined {
  if (scores.length === 0) return undefined;
  const total = (pick: (s: SegmentVadScore) => number) => scores.reduce((sum, s) => sum + pick(s), 0);
  const pooled: SegmentVadScore = {
    kept: total((s) => s.kept),
    falseOnsets: total((s) => s.falseOnsets),
    turns: total((s) => s.turns),
    turnsHit: total((s) => s.turnsHit),
    speechFrames: total((s) => s.speechFrames),
    coveredSpeechFrames: total((s) => s.coveredSpeechFrames),
  };
  return {
    ...pooled,
    falseOnsetsPerHour: ratio(pooled.falseOnsets, nonSpeechHours),
    recall: ratio(pooled.turnsHit, pooled.turns),
    frameCoverage: ratio(pooled.coveredSpeechFrames, pooled.speechFrames),
  };
}
