import { z } from "zod";
import type { Timeline } from "../composition/timeline.js";

/** One frame at the render's 30 fps: the most a plate's logged cue may sit off its exported second. */
export const PLATE_TOLERANCE_S = 1 / 30;

// A log entry exactly one frame off must pass despite binary rounding in the subtraction.
const FLOAT_SLACK_S = 1e-9;

interface PlateCues {
  schema: "explainer.plate-cues/v1";
  beats: { id: string; startS: number; durationS: number; cues: Record<string, number> }[];
}

export const PlateLogSchema = z.array(z.object({ beat: z.string(), cue: z.string(), atS: z.number() }));
type PlateLog = z.infer<typeof PlateLogSchema>;

/** Each beat's cues as absolute seconds on the video clock: the beat start plus the beat-local second render uses. */
export function plateCues(timeline: Timeline): PlateCues {
  return {
    schema: "explainer.plate-cues/v1",
    beats: timeline.beats.map((beat) => ({
      id: beat.id,
      startS: beat.startS,
      durationS: beat.durationS,
      cues: Object.fromEntries(Object.entries(beat.cues ?? {}).map(([cue, localS]) => [cue, beat.startS + localS])),
    })),
  };
}

/** One message per log entry that names an unknown beat or cue, or sits more than `toleranceS` off its exported cue. */
export function checkPlateLog(cues: PlateCues, log: PlateLog, toleranceS: number): string[] {
  const beats = new Map(cues.beats.map((beat) => [beat.id, beat]));
  const problems: string[] = [];
  for (const { beat, cue, atS } of log) {
    const exported = beats.get(beat);
    const expectedS = exported?.cues[cue];
    if (!exported) problems.push(`${beat}: unknown beat (cue ${cue})`);
    else if (expectedS === undefined) problems.push(`${beat}: unknown cue ${cue}`);
    else if (Math.abs(atS - expectedS) > toleranceS + FLOAT_SLACK_S) problems.push(`${beat}: cue ${cue} logged at ${atS} s, exported at ${expectedS} s`);
  }
  return problems;
}

/** Each plate's length in seconds, shaped as the render's plate: one for the whole video, or one per beat id. */
export type PlateDurations = { video: number } | { beats: Readonly<Record<string, number>> };

type CueBeat = PlateCues["beats"][number];

const seconds = (s: number): number => Number(s.toFixed(3));

/** Where the beat's plate runs out on the video clock; undefined when no plate covers the beat. */
function plateEndS(durations: PlateDurations, beat: CueBeat): number | undefined {
  if ("video" in durations) return durations.video;
  const own = durations.beats[beat.id];
  return own === undefined ? undefined : beat.startS + own;
}

function beatPlateProblems(beat: CueBeat, endS: number, toleranceS: number): string[] {
  const late = (atS: number): boolean => atS > endS + toleranceS + FLOAT_SLACK_S;
  const beatEndS = beat.startS + beat.durationS;
  const short = late(beatEndS) ? [`${beat.id}: plate ends at ${seconds(endS)} s, before the beat ends at ${seconds(beatEndS)} s`] : [];
  const cues = Object.entries(beat.cues).filter(([, atS]) => late(atS)).map(([cue, atS]) => `${beat.id}: cue ${cue} at ${seconds(atS)} s is past the plate's end at ${seconds(endS)} s`);
  return [...short, ...cues];
}

/**
 * One message per beat whose plate runs out before the beat does, and per cue past its plate's end. The plate track
 * holds a short plate's last frame, so the render would show a frozen plate there rather than fail.
 */
export function checkPlateDurations(cues: PlateCues, durations: PlateDurations, toleranceS: number): string[] {
  const unknown = "beats" in durations ? Object.keys(durations.beats).filter((id) => !cues.beats.some((beat) => beat.id === id)) : [];
  return [
    ...unknown.map((id) => `${id}: plate for an unknown beat`),
    ...cues.beats.flatMap((beat) => {
      const endS = plateEndS(durations, beat);
      return endS === undefined ? [] : beatPlateProblems(beat, endS, toleranceS);
    }),
  ];
}
