import type { KeywordHit } from "@titan-design/speech-keyword";
import { describe, expect, it } from "vitest";
import { memoryLoader, RATE, syntheticClip } from "../fixtures.test-helpers.js";
import { eventsByClip } from "../log.js";
import { replayClips } from "../run.js";
import { scoreSets } from "../score.js";
import { kws } from "./kws.js";

const DURATION_US = 2_000_000;

/** Fires `phrase` on the first chunk that holds a loud sample, as a spotter would at the end of the phrase. */
function fakeSpotter(phrase: string) {
  const calls = { resets: 0 };
  let fired = false;
  const spotter = {
    accept: (samples: Float32Array): KeywordHit[] => {
      if (fired || !samples.some((s) => s > 0.5)) return [];
      fired = true;
      return [{ phrase, startTime: 0, tokens: [] }];
    },
    flush: (): KeywordHit[] => [],
    reset: () => {
      calls.resets++;
      fired = false;
    },
  };
  return { spotter, calls };
}

/** Silence with one loud 20 ms burst starting at `atUs`. */
function burstAt(atUs: number): Float32Array {
  const samples = new Float32Array((DURATION_US * RATE) / 1_000_000);
  samples.fill(0.9, (atUs * RATE) / 1_000_000, ((atUs + 20_000) * RATE) / 1_000_000);
  return samples;
}

describe("kws pipeline", () => {
  it("emits a wake naming the phrase at the frame that fired, and scores it against the phrase label", async () => {
    const clip = syntheticClip({
      id: "gen-keyword/k01/hey-coach",
      set: "gen-keyword",
      durationUs: DURATION_US,
      labels: { addressed: true, events: [{ t_us: 300_000, kind: "keyword", attrs: { phrase: "hey coach", t1_us: 800_000 } }] },
    });
    const { spotter } = fakeSpotter("hey coach");

    const events = await replayClips({
      clips: [clip],
      load: memoryLoader(new Map([[clip.id, { audio: { samples: burstAt(900_000), sampleRate: RATE } }]])),
      pipeline: { create: kws(() => Promise.resolve(spotter)), dispose: () => Promise.resolve() },
      realtime: false,
    });
    const [row] = scoreSets([clip], eventsByClip(events), [], { keywordWindowUs: 2_000_000 });

    const wakes = events.filter((e) => e.kind === "wake");
    expect(wakes).toEqual([expect.objectContaining({ clip_t_us: 900_000, attrs: expect.objectContaining({ phrase: "hey coach" }) })]);
    expect(row?.keyword).toMatchObject({ spoken: 1, hits: 1, falseAccepts: 0 });
  });

  it("resets the shared spotter at the start of every clip", async () => {
    const clips = ["a", "b"].map((id) => syntheticClip({ id: `ls-dev-full/${id}`, set: "ls-dev-full", durationUs: DURATION_US, labels: { addressed: false }, human: true }));
    const { spotter, calls } = fakeSpotter("coach");

    const events = await replayClips({
      clips,
      load: memoryLoader(new Map(clips.map((c) => [c.id, { audio: { samples: burstAt(500_000), sampleRate: RATE } }]))),
      pipeline: { create: kws(() => Promise.resolve(spotter)), dispose: () => Promise.resolve() },
      realtime: false,
    });

    expect(calls.resets).toBe(2);
    expect(events.filter((e) => e.kind === "wake")).toHaveLength(2);
  });
});
