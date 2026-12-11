import { execFile } from "node:child_process";
import type { VideoFrame } from "@titan-design/media-replay";

/**
 * Product-side on purpose and kept small: a low-tier raw-frame iterator does not exist yet, and
 * render-qa's decoder sits in a tier-2 package. Delete this when that iterator ships.
 */
export const FRAME_WIDTH = 320;
export const FRAME_HEIGHT = 180;

/** Runs ffmpeg and returns raw stdout bytes and stderr text; tests inject a fake. */
export type FfmpegRun = (args: readonly string[]) => Promise<{ stdout: Buffer; stderr: string }>;

const execFfmpeg: FfmpegRun = (args) =>
  new Promise((resolve, reject) => {
    execFile("ffmpeg", [...args], { encoding: "buffer", maxBuffer: 1024 * 1024 * 1024 }, (error, stdout, stderr) =>
      error ? reject(error) : resolve({ stdout, stderr: stderr.toString("utf8") }),
    );
  });

/** Grey 320x180 raw frames on stdout; `showinfo` prints each frame's PTS on stderr. */
function frameArgs(path: string): string[] {
  const filter = `scale=${FRAME_WIDTH}:${FRAME_HEIGHT},format=gray,showinfo`;
  return ["-hide_banner", "-nostats", "-loglevel", "info", "-i", path, "-vf", filter, "-fps_mode", "passthrough", "-f", "rawvideo", "-"];
}

/** The `pts_time` of every frame `showinfo` reported, in microseconds and in order. */
function parsePtsUs(stderr: string): number[] {
  const times: number[] = [];
  for (const line of stderr.split("\n")) {
    if (!line.includes("showinfo")) continue;
    const match = /pts_time:\s*(-?[\d.]+)/.exec(line);
    if (match) times.push(Math.max(0, Math.round(Number(match[1]) * 1_000_000)));
  }
  return times;
}

/** Cuts raw grey bytes into frames, pairing each with its PTS; a count mismatch is an error, not a guess. */
function splitFrames(raw: Uint8Array, ptsUs: readonly number[]): VideoFrame[] {
  const size = FRAME_WIDTH * FRAME_HEIGHT;
  if (raw.length !== size * ptsUs.length) {
    throw new Error(`ffmpeg gave ${raw.length} bytes for ${ptsUs.length} frames of ${size} bytes each`);
  }
  return ptsUs.map((t_us, i) => ({ t_us, width: FRAME_WIDTH, height: FRAME_HEIGHT, data: raw.subarray(i * size, (i + 1) * size) }));
}

export async function decodeVideoFrames(path: string, run: FfmpegRun = execFfmpeg): Promise<VideoFrame[]> {
  const { stdout, stderr } = await run(frameArgs(path));
  return splitFrames(stdout, parsePtsUs(stderr));
}
