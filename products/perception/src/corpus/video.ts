import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommandRunner } from "./command.js";
import { GENERATED_LICENCE, type ClipDraft, type SetItem } from "./draft.js";
import type { CorpusSpec, VideoClipSpec } from "./spec.js";
import { packageVersions } from "./versions.js";

type Axis = 0 | 1;

const seconds = (ms: number): string => (ms / 1000).toFixed(3);

/** The box's x or y at time `t`: held, then a straight line through each move's window, then held again. */
export function positionExpr(clip: VideoClipSpec, axis: Axis): string {
  let from = clip.start[axis];
  const steps = clip.moves.map((move) => {
    const step = { t0: seconds(move.t0Ms), t1: seconds(move.t1Ms), from, to: move.to[axis] };
    from = move.to[axis];
    return step;
  });
  return steps.reduceRight(
    (rest, s) => `if(lt(t,${s.t0}),${s.from},if(lt(t,${s.t1}),${s.from}+(${s.to - s.from})*(t-${s.t0})/(${s.t1}-${s.t0}),${rest}))`,
    String(from),
  );
}

/** ffmpeg arguments: two lavfi colour sources, the box overlaid at the computed position, bit-exact H.264. */
function videoArgs(clip: VideoClipSpec, out: string): string[] {
  const size = (w: number, h: number): string => `s=${w}x${h}:r=${clip.fps}:d=${clip.seconds}`;
  const overlay = `[0:v][1:v]overlay=x='${positionExpr(clip, 0)}':y='${positionExpr(clip, 1)}':eval=frame:shortest=1,format=yuv420p`;
  return [
    ["-hide_banner", "-loglevel", "error", "-y"],
    ["-f", "lavfi", "-i", `color=c=0x3c3c3c:${size(clip.width, clip.height)}`],
    ["-f", "lavfi", "-i", `color=c=0xe0e0e0:${size(clip.box, clip.box)}`],
    ["-filter_complex", overlay],
    ["-c:v", "libx264", "-preset", "medium", "-crf", "20", "-threads", "1"],
    ["-fflags", "+bitexact", "-flags:v", "+bitexact", "-map_metadata", "-1", "-movflags", "+faststart", out],
  ].flat();
}

/** One motion_start and one settle event per move, at the move's window edges. */
export function motionEvents(clip: VideoClipSpec): { t_us: number; kind: string; attrs: Record<string, unknown> }[] {
  return clip.moves.flatMap((move) => [
    { t_us: move.t0Ms * 1000, kind: "motion_start", attrs: { to: move.to } },
    { t_us: move.t1Ms * 1000, kind: "settle", attrs: { at: move.to } },
  ]);
}

async function render(run: CommandRunner, clip: VideoClipSpec): Promise<Uint8Array> {
  const dir = await mkdtemp(join(tmpdir(), "perception-video-"));
  try {
    const out = join(dir, `${clip.id}.mp4`);
    await run("ffmpeg", videoArgs(clip, out));
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Box-motion scenes with exact motion labels, so frame-change detectors have ground truth before any real video. */
export async function* videoSet(spec: CorpusSpec, run: CommandRunner): AsyncGenerator<SetItem> {
  const version = (await run("ffmpeg", ["-version"])).stdout.split("\n")[0]?.trim() ?? "unknown";
  const tools = { ffmpeg: version, ...packageVersions(["@titan-design/perception"]) };
  for (const clip of spec.video.clips) {
    const { width, height, fps } = clip;
    const draft: ClipDraft = {
      id: `gen-video/${clip.id}`,
      set: "gen-video",
      kind: "video",
      ext: "mp4",
      data: await render(run, clip),
      format: { width, height, fps, durationUs: Math.round(clip.seconds * 1_000_000) },
      recipe: "box-motion",
      params: { ...clip },
      inputs: [],
      tools,
      licence: GENERATED_LICENCE,
      labels: { events: motionEvents(clip) },
    };
    yield { draft };
  }
}
