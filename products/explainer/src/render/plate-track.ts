import type { Timeline } from "../composition/timeline.js";
import { runFfmpeg } from "./ffmpeg.js";

/** A background plate under the composition: one mp4 for the whole video, or one per beat id (a beat without one sits on black). */
export type RenderPlate = { video: string } | { beats: Readonly<Record<string, string>> };

const covers = (plate: RenderPlate, beatId: string): boolean => "video" in plate || plate.beats[beatId] !== undefined;

/**
 * The beats a supplied plate shows behind: marked `plate: true` and covered by it. The plate track fills the whole
 * frame, so the DOM-measured fill gates, which cannot see it, skip these beats rather than read them as empty.
 */
export function platedBeats(plate: RenderPlate | undefined, beats: readonly { id: string; plate?: true }[]): Set<string> {
  if (!plate) return new Set();
  return new Set(beats.filter((beat) => beat.plate === true && covers(plate, beat.id)).map((beat) => beat.id));
}

/** Marks each beat the plate covers `plate: true`, so the page leaves its stage transparent over the plate. */
export function withPlate(timeline: Timeline, plate: RenderPlate): Timeline {
  return { ...timeline, beats: timeline.beats.map((beat) => (covers(plate, beat.id) ? { ...beat, plate: true } : beat)) };
}

interface TrackShape {
  fps: number;
  width: number;
  height: number;
}

interface PlateSegment {
  file: string | undefined;
  frames: number;
}

/** Each beat's frame count, cut on the mix's running total so the plate's joins land on the frames capture takes. */
function beatFrameCounts(durationsS: readonly number[], fps: number): number[] {
  let elapsedS = 0;
  return durationsS.map((durationS) => {
    const from = Math.round(elapsedS * fps);
    elapsedS += durationS;
    return Math.round(elapsedS * fps) - from;
  });
}

function segments(plate: RenderPlate, beats: readonly { id: string; durationS: number }[], fps: number): PlateSegment[] {
  const counts = beatFrameCounts(beats.map((beat) => beat.durationS), fps);
  if ("video" in plate) return [{ file: plate.video, frames: counts.reduce((sum, n) => sum + n, 0) }];
  const unknown = Object.keys(plate.beats).filter((id) => !beats.some((beat) => beat.id === id));
  if (unknown.length > 0) throw new Error(`plate names beats the timeline does not have: ${unknown.join(", ")}`);
  return beats.map((beat, i) => ({ file: plate.beats[beat.id], frames: counts[i] ?? 0 }));
}

/**
 * The TP-5690 hand composite's plate recipe: each plate is resampled to the render's rate and frame, its last frame
 * held past its end, and cut to its span, so the track has exactly the frames capture takes.
 */
function plateTrackArgs(plate: RenderPlate, beats: readonly { id: string; durationS: number }[], shape: TrackShape, out: string): string[] {
  const { fps, width, height } = shape;
  const fit = `scale=${width}:${height},setsar=1,format=yuv420p`;
  const parts = segments(plate, beats, fps);
  const inputs = parts.flatMap((part) => (part.file === undefined ? [] : ["-i", part.file]));
  let input = 0;
  const chains = parts.map(({ file, frames }, i) => {
    const source = file === undefined ? `color=c=black:s=${width}x${height}:r=${fps}` : `[${input++}:v]fps=${fps},tpad=stop=-1:stop_mode=clone`;
    return `${source},${fit},trim=end_frame=${frames},setpts=PTS-STARTPTS[p${i}]`;
  });
  const concat = `${parts.map((_, i) => `[p${i}]`).join("")}concat=n=${parts.length}:v=1:a=0[plate]`;
  return ["-y", ...inputs, "-filter_complex", [...chains, concat].join(";"), "-map", "[plate]", "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "10", out];
}

/** Writes the plate track the encoder lays the captured frames over. */
export async function writePlateTrack(plate: RenderPlate, beats: readonly { id: string; durationS: number }[], shape: TrackShape, out: string): Promise<void> {
  await runFfmpeg(plateTrackArgs(plate, beats, shape, out));
}
