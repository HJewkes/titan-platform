import { readFile } from "node:fs/promises";
import { clipPath, type Clip, type PaceTracks } from "@titan-design/media-replay";
import { decodeWav } from "@titan-design/speech-tts";
import { CORPUS_RATE } from "../corpus/speech.js";
import { decodeVideoFrames, type FfmpegRun } from "./frame-source.js";

/** Reads a clip's media into the tracks the pacer takes; tests pass an in-memory one. */
export type LoadTracks = (clip: Clip) => Promise<PaceTracks>;

/** The pipelines read 16 kHz; a set at its own rate (the rig sets) is for the rig, not replay. */
function refuseOtherRates(clip: Clip): void {
  const rate = "sampleRate" in clip.format ? clip.format.sampleRate : undefined;
  if (rate !== CORPUS_RATE) throw new Error(`${clip.id}: set ${clip.set} is ${rate} Hz audio; replay and bench read ${CORPUS_RATE} Hz clips only`);
}

/** Audio clips are WAV blobs; video clips are decoded through ffmpeg to grey frames. */
export function storeLoader(root: string, ffmpeg?: FfmpegRun): LoadTracks {
  return async (clip) => {
    const path = clipPath(root, clip.sha256, clip.ext);
    if (clip.kind === "video") return { video: await decodeVideoFrames(path, ffmpeg) };
    if (clip.ext !== "wav") throw new Error(`${clip.id}: replay reads audio from WAV blobs, not .${clip.ext}`);
    refuseOtherRates(clip);
    const audio = decodeWav(await readFile(path));
    return { audio: { samples: audio.samples, sampleRate: audio.sampleRate } };
  };
}
