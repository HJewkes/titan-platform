import { readFile } from "node:fs/promises";
import { clipPath, type Clip, type PaceTracks } from "@titan-design/media-replay";
import { decodeWav } from "@titan-design/speech-tts";
import { decodeVideoFrames, type FfmpegRun } from "./frame-source.js";

/** Reads a clip's media into the tracks the pacer takes; tests pass an in-memory one. */
export type LoadTracks = (clip: Clip) => Promise<PaceTracks>;

/** Audio clips are WAV blobs; video clips are decoded through ffmpeg to grey frames. */
export function storeLoader(root: string, ffmpeg?: FfmpegRun): LoadTracks {
  return async (clip) => {
    const path = clipPath(root, clip.sha256, clip.ext);
    if (clip.kind === "video") return { video: await decodeVideoFrames(path, ffmpeg) };
    if (clip.ext !== "wav") throw new Error(`${clip.id}: replay reads audio from WAV blobs, not .${clip.ext}`);
    const audio = decodeWav(await readFile(path));
    return { audio: { samples: audio.samples, sampleRate: audio.sampleRate } };
  };
}
