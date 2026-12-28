import { describe, expect, it } from "vitest";
import { decodeVideoFrames, FRAME_HEIGHT, FRAME_WIDTH, type FfmpegRun } from "./frame-source.js";

const FRAME_BYTES = FRAME_WIDTH * FRAME_HEIGHT;

// The shape ffmpeg's showinfo filter prints: config lines carry no pts_time and are skipped.
const STDERR = [
  "[Parsed_showinfo_2 @ 0x1] config in time_base: 1/10240, frame_rate: 10/1",
  "[Parsed_showinfo_2 @ 0x1] n:   0 pts:      0 pts_time:0       duration:   1024 fmt:gray s:320x180",
  "[Parsed_showinfo_2 @ 0x1] n:   1 pts:   1536 pts_time:0.15    duration:   1024 fmt:gray s:320x180",
  "",
].join("\n");

function fakeRun(frames: number): FfmpegRun {
  const stdout = Buffer.alloc(FRAME_BYTES * frames);
  stdout.fill(7, FRAME_BYTES);
  return () => Promise.resolve({ stdout, stderr: STDERR });
}

describe("decodeVideoFrames", () => {
  it("takes each frame's t_us from its PTS, not from its index times a frame rate", async () => {
    const frames = await decodeVideoFrames("clip.mp4", fakeRun(2));

    expect(frames.map((f) => [f.t_us, f.width, f.height, f.data.length, f.data[0]])).toEqual([
      [0, FRAME_WIDTH, FRAME_HEIGHT, FRAME_BYTES, 0],
      [150_000, FRAME_WIDTH, FRAME_HEIGHT, FRAME_BYTES, 7],
    ]);
  });

  it("refuses output whose byte count does not match the frames reported", async () => {
    await expect(decodeVideoFrames("clip.mp4", fakeRun(3))).rejects.toThrow(/for 2 frames/);
  });
});
