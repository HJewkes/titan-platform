import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { ClipSchema, type Clip } from "@titan-design/media-replay";
import { z } from "zod";
import type { CommandRunner } from "./command.js";
import { audioRow, storeFile, wavArgs, type ImportDeps } from "./import-common.js";
import type { PublicSpec } from "./import-spec.js";

export const YT_DLP_MISSING =
  "yt-dlp is not installed. Installing it is an owner-approved step (the PX-9 plan suggests `uv tool install yt-dlp`); no clip was pulled.";

export interface PullRequest {
  url: string;
  /** Clip id inside the set, lowercase letters, digits and dashes. */
  name: string;
  set: string;
  start: string;
  end: string;
  kind: "audio" | "av";
}

/** Seconds (`90`, `90.5`) or `[hh:]mm:ss[.fff]` to integer microseconds. */
export function parseTime(text: string): number {
  if (!/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(text)) throw new Error(`not a time: ${text} (use seconds or [hh:]mm:ss)`);
  const seconds = text.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  return Math.round(seconds * 1_000_000);
}

const isMissingBinary = (error: unknown): boolean => error instanceof Error && "code" in error && error.code === "ENOENT";

/** Fails with a plain message when yt-dlp is absent, rather than a spawn error. */
export async function requireYtDlp(run: CommandRunner): Promise<string> {
  try {
    return (await run("yt-dlp", ["--version"])).stdout.trim();
  } catch (error) {
    if (isMissingBinary(error)) throw new Error(YT_DLP_MISSING);
    throw error;
  }
}

const ProbeSchema = z.object({
  streams: z.array(z.object({ codec_type: z.string(), width: z.number().optional(), height: z.number().optional(), r_frame_rate: z.string().optional() })),
  format: z.object({ duration: z.string() }),
});

async function videoFormat(run: CommandRunner, path: string): Promise<Clip["format"]> {
  const probe = ProbeSchema.parse(JSON.parse((await run("ffprobe", ["-v", "error", "-of", "json", "-show_streams", "-show_format", path])).stdout));
  const video = probe.streams.find((s) => s.codec_type === "video");
  if (!video?.width || !video.height || !video.r_frame_rate) throw new Error(`${path}: no video stream`);
  const [num, den] = video.r_frame_rate.split("/").map(Number);
  return { width: video.width, height: video.height, fps: num! / (den || 1), durationUs: Math.round(Number(probe.format.duration) * 1_000_000) };
}

/** The ffmpeg arguments that cut `[start, end)` out of the download; output-side seeking cuts on the exact sample. */
export function trimArgs(input: string, output: string, req: PullRequest): string[] {
  const range = ["-ss", req.start, "-to", req.end];
  if (req.kind === "audio") return wavArgs([input], output, range);
  const codecs = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "aac", "-ac", "1", "-ar", "16000", "-map_metadata", "-1"];
  return ["-nostdin", "-y", "-loglevel", "error", "-i", input, ...range, ...codecs, output];
}

async function pull(deps: ImportDeps, req: PullRequest, raw: string): Promise<string> {
  const format = req.kind === "audio" ? "bestaudio/best" : "best[height<=720]/best";
  const args = ["-q", "--no-playlist", "--no-progress", "-f", format, "-o", join(raw, `${req.name}.%(ext)s`), "--print", "after_move:filepath", req.url];
  const path = (await deps.run("yt-dlp", args)).stdout.trim().split("\n").at(-1);
  if (!path) throw new Error(`yt-dlp printed no file path for ${req.url}`);
  return path;
}

/**
 * Pulls one clip for local testing: yt-dlp downloads, ffmpeg trims, the blob is stored with `local: true` so nothing
 * publishes it. Labels start empty; they are written by hand from the cut.
 */
export async function importPulled(spec: PublicSpec["sources"]["pulled"], deps: ImportDeps, req: PullRequest): Promise<Clip> {
  if (!/^[a-z0-9-]+$/.test(req.name)) throw new Error(`clip name ${req.name}: use lowercase letters, digits and dashes`);
  const range = { t0_us: parseTime(req.start), t1_us: parseTime(req.end) };
  if (range.t1_us <= range.t0_us) throw new Error(`end ${req.end} is not after start ${req.start}`);
  await requireYtDlp(deps.run);
  const raw = join(deps.root, "raw", "pulled");
  await mkdir(raw, { recursive: true });
  const download = await pull(deps, req, raw);
  const out = join(raw, `${req.name}.cut.${req.kind === "audio" ? "wav" : "mp4"}`);
  await deps.run("ffmpeg", trimArgs(download, out, req));
  await rm(download);
  const licence = { spdx: spec.licence.spdx, url: spec.licence.url, readOn: spec.licence.readOn };
  const fields = { id: `${req.set}/${req.name}`, set: req.set, source: { type: "pulled" as const, url: req.url, range, retrieved: deps.today, local: true as const }, licence, labels: {} };
  if (req.kind === "audio") return audioRow(deps.root, out, fields);
  const format = await videoFormat(deps.run, out);
  return ClipSchema.parse({ ...fields, kind: "av", ext: "mp4", format, ...(await storeFile(deps.root, out, "mp4")) });
}
